import { Jobs } from '../modules/jobs/public.ts'
import { Store } from '../infrastructure/storage/store.ts'
import { Controller, All, Get, Inject, Req, Res } from '@nestjs/common'
import type { FastifyReply } from 'fastify'
import { once } from 'node:events'
import { allow, canUse, required, check } from '../domain/core.ts'
import { serving } from '@mira/domain/types'
import { card, rpc } from './a2a.ts'
import { mcp } from './mcp.ts'
import { traceContext } from '../infrastructure/telemetry/telemetry.ts'
import { current, json } from '../http/common.ts'
import { AccessMode, ApiPost, Call } from '../http/routes.ts'
import { HTTP, type HttpConfig, type ApiRequest, type MemberCall } from '../http/types.ts'

@Controller('api')
export class ProtocolsController {
  @Inject(Store) private readonly store!: Store
  @Inject(Jobs) private readonly jobs!: Jobs
  @Inject(HTTP) private readonly config!: HttpConfig

  @All('mcp/*')
  @AccessMode('machine')
  gateway(@Req() req: ApiRequest, @Res() reply: FastifyReply) {
    return mcp(this.store, this.config.admission, req, reply)
  }

  @All('events/:team/:staff/:event')
  @AccessMode('machine')
  async trigger(@Req() req: ApiRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const {
      jobs,
      config: { admission },
    } = this
    const { team, staff, event } = req.params
    check(
      [team, staff, event].every((v) => /^[\w-]+$/.test(v)),
      '未找到接口',
      404,
    )
    allow(
      req.method === 'POST' &&
        !req.headers.origin &&
        !req.headers.cookie &&
        !req.headers['sec-fetch-site'] &&
        !req.mira.url.search,
      '仅接受受信任系统的事件请求',
    )
    if (admission.busy()) {
      reply.header('Retry-After', '5').code(503)
      return { message: '服务繁忙，请稍后重试' }
    }
    const payload = await json(req)
    return jobs.staff.event(team, staff, event, req.headers.authorization || '', payload)
  }

  @Get('a2a/:team/:agent/.well-known/agent-card.json')
  @AccessMode('card')
  card(@Req() req: ApiRequest) {
    const actor = current(req, this.store, this.config.inviteOnly)
    allow(actor)
    const {
      store,
      config: { cookieName },
    } = this
    const { team, me } = store.space(actor, req.params.team)
    return card(team, me, req.params.agent, req.mira.url.origin, cookieName)
  }

  @ApiPost('cards')
  cards(@Call() { user, input, url }: MemberCall) {
    const {
      store,
      config: { cookieName },
    } = this
    const { team, me } = store.space(user, input.team)
    return team.agents
      .filter((a) => canUse(a, me))
      .map((a) => ({
        id: a.id,
        icon: serving(a, me.id)!.config.icon,
        card: card(team, me, a.id, url.origin, cookieName),
      }))
  }

  @ApiPost('a2a/:team/:agent', { access: 'agent' })
  async agent(
    @Req() req: ApiRequest,
    @Res() reply: FastifyReply,
    @Call() { user, peer, ticket, input, login, signal }: MemberCall,
  ) {
    const { store, jobs } = this
    const agentId = req.params.agent
    const { team, me } = store.space(user, req.params.team)
    const res = reply.raw
    if (peer && ['SendMessage', 'SendStreamingMessage'].includes(input.method)) {
      const agent = required(team.agents.find((a) => a.id === agentId))
      allow(
        canUse(agent, me) && !serving(agent, me.id)?.config.links?.length,
        '对外协作入口需绑定可用的独立 Agent',
      )
    }
    const out = await rpc(jobs, team, me, agentId, input, signal, peer ? undefined : login, {
      caller: peer?.caller,
      context:
        peer && typeof req.headers.traceparent === 'string'
          ? traceContext(req.headers.traceparent)
          : undefined,
      valid: peer?.valid || (() => allow(store.session(ticket) === me.id, '本次登录已失效')),
      send: async (data) => {
        if (store.control) await store.control.flush()
        if (peer) peer.valid()
        else allow(store.session(ticket) === me.id)
        if (!res.headersSent) {
          reply.hijack()
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'X-Accel-Buffering': 'no',
          })
        }
        if (!res.write('data: ' + JSON.stringify(data) + '\n\n')) await once(res, 'drain', { signal })
      },
    })
    if (!res.headersSent) {
      reply.send(out)
      return
    }
    if (!res.writableEnded && !res.destroyed) {
      if (out) res.write('data: ' + JSON.stringify(out) + '\n\n')
      res.end()
    }
  }
}
