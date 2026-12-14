import { Hono } from 'hono'
import { existsSync } from 'node:fs'
import { allow, check } from '../core.ts'
import { configureEnvironment } from '../environments.ts'
import { connections, performAction } from '../connection-service.ts'
import { releaseReport } from './assets.ts'
import { impact, reply } from './common.ts'
import type { Services, Web } from './types.ts'

export function platformRoutes({ store, options: opts, restore, runtime }: Services) {
  const app = new Hono<Web>()
  app.post('/environments', impact, async (c) => {
    const { user, input, ticket } = c.var
    check(opts.sandbox, '未启用隔离服务，不能配置运行环境', 409)
    const result = await configureEnvironment(store, opts.sandbox, user, input, () =>
      allow(store.session(ticket) === user),
    )

    return reply({ result })
  })
  app.post('/platform', impact, async (c) => {
    const { user, input, ticket } = c.var
    if (input.op === 'selfcheck') {
      allow(store.registry.operator(user), '仅部署管理员可检查执行环境')
      check(opts.sandbox, '本机文字模式未启用隔离服务。需要启用后重启平台。', 409)
      await restore()
      const evidence = await opts.sandbox.probe()
      allow(store.session(ticket) === user && store.registry.operator(user))
      return reply(evidence)
    }
    const result = store.platform(user, input)
    if (input.op === 'list') {
      if (opts.sandbox) {
        await restore()
        await opts.sandbox.health().catch(() => {})
      }
      if (opts.dispatcher) await opts.dispatcher.ping()
      allow(store.session(ticket) === user && store.registry.operator(user))
      return reply({
        ...result,
        report: existsSync(releaseReport),
        storage: store.control?.info(),
        queue: opts.dispatcher?.info(),
        telemetry: store.telemetry?.info(),
        bao: !!opts.bao,
        sandbox: opts.sandbox?.info() || { mode: 'text', limit: 0, active: 0, online: true },
      })
    }
    return reply(result)
  })
  app.post('/connections', async (c) => {
    const { user, input, login, ticket } = c.var
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(20000)])
    return reply(
      await connections(
        store,
        runtime,
        opts.sandbox,
        user,
        input,
        login,
        signal,
        () => store.session(ticket) === user,
      ),
    )
  })
  app.post('/action', impact, async (c) => {
    const { user, input, login } = c.var
    return reply({ result: await performAction(store, user, input, login) })
  })
  return app
}
