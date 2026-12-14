import { overload } from './pressure.ts'
import { Hono } from 'hono'
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response'
import { once } from 'node:events'
import { allow, canUse, required } from '../core.ts'
import { serving } from '../../shared/types.ts'
import { card, rpc } from '../a2a.ts'
import { mcp } from './mcp.ts'
import { traceContext } from '../telemetry.ts'
import { json, reply } from './common.ts'
import type { Middleware, Services, Web } from './types.ts'

const target = '/a2a/:team{[\\w-]+}/:agent{[\\w-]+}'

// Register independent system credentials before the same-origin cookie routes.
export function protocolEntry({ store, jobs, sso, cookieName, inviteOnly, admission }: Services) {
  const app = new Hono<Web>()
  app.all('/mcp/*', mcp(store, admission))
  app.all('/events/:team{[\\w-]+}/:staff{[\\w-]+}/:event{[\\w-]+}', async (c) => {
    allow(
      c.req.method === 'POST' &&
        !c.req.header('origin') &&
        !c.req.header('cookie') &&
        !c.req.header('sec-fetch-site') &&
        !c.var.url.search,
      '仅接受受信任系统的事件请求',
    )
    if (admission.busy()) return overload(c)
    const payload = await json(c)
    const { team, staff, event } = c.req.param()
    return reply(jobs.staff.event(team, staff, event, c.req.header('authorization') || '', payload))
  })
  const credentials: Middleware = async (c, next) => {
    const authorization = c.req.header('authorization')
    if (authorization) {
      allow(!c.var.ticket && !c.req.header('origin'), '协作服务请只使用短期凭据')
      c.set('peer', await sso.peer(store, authorization, c.req.param('team')!, c.req.param('agent')!))
    }
    return next()
  }
  app.get(target + '/.well-known/agent-card.json', credentials, (c) => {
    const actor = c.var.peer?.user || store.session(c.var.ticket)
    allow(actor && (!inviteOnly || store.account(actor).login))
    const { team, me } = store.space(actor, c.req.param('team')!)
    return reply(card(team, me, c.req.param('agent')!, c.var.url.origin, cookieName))
  })
  app.post(target, credentials)
  return app
}

export function agentRoutes({ store, jobs, cookieName }: Services) {
  const app = new Hono<Web>()
  app.post('/cards', (c) => {
    const { user, input } = c.var,
      base = c.var.url.origin
    const { team, me } = store.space(user, input.team)
    return reply(
      team.agents
        .filter((a) => canUse(a, me))
        .map((a) => ({
          id: a.id,
          icon: serving(a, me.id)!.config.icon,
          card: card(team, me, a.id, base, cookieName),
        })),
    )
  })
  app.post(target, async (c) => {
    const { user, peer, ticket, input, login } = c.var
    const { incoming: req, outgoing: res } = c.env
    const agentId = c.req.param('agent')!
    const { team, me } = store.space(user, c.req.param('team')!)
    const signal = c.req.raw.signal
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
        if (!res.headersSent)
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'X-Accel-Buffering': 'no',
          })
        if (!res.write('data: ' + JSON.stringify(data) + '\n\n')) await once(res, 'drain', { signal })
      },
    })
    if (!res.headersSent && out) return reply(out)
    if (!res.writableEnded && !res.destroyed) {
      if (out) res.write('data: ' + JSON.stringify(out) + '\n\n')
      res.end()
    }

    return RESPONSE_ALREADY_SENT
  })
  return app
}
