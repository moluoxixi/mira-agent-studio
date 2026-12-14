import type { Action, ChatRequest } from '../../shared/types.ts'
import { Hono } from 'hono'
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response'
import { allow, check } from '../core.ts'
import { inboxApi } from '../inbox.ts'
import { notifyApi } from '../notify.ts'
import { impact, reply } from './common.ts'
import type { Services, Web } from './types.ts'

function validateChat(input: Action): asserts input is Action & ChatRequest {
  check(
    typeof input.team === 'string' &&
      typeof input.id === 'string' &&
      ['live', 'draft'].includes(input.mode) &&
      Number.isInteger(input.rev) &&
      (typeof input.text === 'string' || input.checkId),
  )
}

export function jobRoutes({ store, jobs, runtime }: Services) {
  const app = new Hono<Web>()
  app.post('/jobs', (c) => {
    const { user, input, login } = c.var
    if (input.op === 'list') return reply(jobs.list(user, input))
    if (input.op === 'inspect') return reply(jobs.inspect(user, input))
    if (input.op === 'task') return reply(jobs.task(user, input))
    if (input.op === 'export') return reply(jobs.exportContent(user, input))
    if (input.op === 'artifact') return reply(jobs.artifact(user, input))
    if (input.op === 'send') return reply(jobs.start(user, input, undefined, login))
    jobs.update(user, input, login)
    return reply({ ok: true })
  })
  app.post('/staff', impact, (c) => reply(jobs.staff.handle(c.var.user, c.var.input, c.var.login)))
  app.post('/inbox', (c) => reply(inboxApi(store, c.var.user, c.var.input)))
  app.post('/notify', async (c) => reply(await notifyApi(store, c.var.user, c.var.input)))
  app.post('/run', async (c) => {
    const { user, input, ticket, login } = c.var
    const { outgoing: res } = c.env
    check(!input.operation || input.confirmed === true, '请核对并确认 MCP 操作及参数')
    validateChat(input)
    await runtime.run(
      user,
      input,
      c.req.raw.signal,
      (event) => {
        if (!res.headersSent)
          res.writeHead(200, {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'X-Accel-Buffering': 'no',
          })
        res.write(JSON.stringify(event) + '\n')
      },
      () => allow(store.session(ticket) === user, '登录已失效，请重新登录'),
      { login },
    )
    res.end()

    return RESPONSE_ALREADY_SENT
  })
  return app
}
