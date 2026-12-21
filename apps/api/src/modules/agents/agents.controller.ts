import type { Action } from '@mira/domain/types'
import type { ChatRequest, RunEvent } from '@mira/contracts/sessions'
import { allow, check } from '@mira/runner/guards'
import type { FastifyReply } from 'fastify'
import { Controller, Inject, Res } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'
import { Runtime } from '../runtime/public.ts'

function validateChat(input: Action): asserts input is Action & ChatRequest {
  check(
    typeof input.team === 'string' &&
      typeof input.id === 'string' &&
      ['live', 'draft'].includes(input.mode) &&
      Number.isInteger(input.rev) &&
      (typeof input.text === 'string' || input.checkId),
  )
}

@Controller('api')
export class AgentsController {
  @Inject(Store) private readonly store!: Store
  @Inject(Runtime) private readonly runtime!: Runtime
  @ApiPost('run')
  async run(@Call() { user, input, login, ticket, signal }: MemberCall, @Res() reply: FastifyReply) {
    const res = reply.raw
    const accept = reply.request.headers.accept?.split(',')[0].split(';')[0].trim()
    const sse = accept === 'text/event-stream'
    const json = accept === 'application/json'
    let context: Extract<RunEvent, { type: 'context' }> | undefined
    let final: RunEvent | undefined
    let runId: string | undefined
    const consume = (event: RunEvent) => {
      if (json) {
        if (event.type === 'start') runId = event.id
        if (event.type === 'context') context = event
        if (event.type === 'done' || event.type === 'hold' || event.type === 'error') final = event
        return
      }
      if (res.destroyed || res.writableEnded) return
      if (!res.headersSent) {
        reply.hijack()
        res.writeHead(200, {
          'Content-Type': sse ? 'text/event-stream; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-store, no-transform',
          Vary: 'Accept',
          'X-Accel-Buffering': 'no',
        })
      }
      const line = JSON.stringify(event)
      res.write(sse ? 'event: ' + event.type + '\ndata: ' + line + '\n\n' : line + '\n')
    }
    check(!input.operation || input.confirmed === true, '请核对并确认 MCP 操作及参数')
    validateChat(input)
    await this.runtime.run(
      user,
      input,
      signal,
      consume,
      () => allow(this.store.session(ticket) === user, '登录已失效，请重新登录'),
      { login, liveProgress: sse },
    )
    if (json) {
      if (signal.aborted || res.destroyed) return
      check(final, '运行中断，请重试', 503)
      allow(this.store.session(ticket) === user, '登录已失效，请重新登录')
      reply.header('Cache-Control', 'no-store').header('Vary', 'Accept')
      if (final.type === 'error') reply.code(503)
      reply.send({ ...final, runId, ...(final.type === 'done' ? { context } : {}) })
      return
    }
    if (!res.headersSent) reply.hijack()
    if (!res.destroyed && !res.writableEnded) res.end()
  }
}
