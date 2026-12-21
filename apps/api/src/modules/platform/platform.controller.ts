import { Store } from '../../infrastructure/storage/store.ts'
import { runtimeReview } from '../execution/public.ts'
import { allow, check } from '@mira/runner/guards'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import { HTTP, type HttpConfig, type MemberCall } from '../../http/types.ts'

@Controller('api')
export class PlatformController {
  @Inject(Store) private readonly store!: Store
  @Inject(HTTP) private readonly config!: HttpConfig
  @ApiPost('platform', { impact: true })
  async platform(@Call() { user, input, ticket }: MemberCall) {
    const { store } = this
    const { restore, options: opts } = this.config
    if (input.op === 'selfcheck') {
      allow(store.registry.operator(user), '仅部署管理员可检查执行环境')
      check(opts.sandbox, '本机文字模式未启用隔离服务。需要启用后重启平台。', 409)
      await restore()
      const { remote: _, ...evidence } = await opts.sandbox.probe()
      allow(store.session(ticket) === user && store.registry.operator(user))
      return evidence
    }
    const result = store.platform(user, input)
    if (input.op === 'list') {
      if (opts.sandbox) {
        await restore()
        await opts.sandbox.health().catch(() => {})
      }
      if (opts.dispatcher) await opts.dispatcher.ping()
      allow(store.session(ticket) === user && store.registry.operator(user))
      return {
        ...result,
        review: runtimeReview(store.db),
        storage: store.control?.info(),
        queue: opts.dispatcher?.info(),
        telemetry: store.telemetry?.info(),
        bao: !!opts.bao,
        sandbox: opts.sandbox?.info() || { mode: 'text', limit: 0, active: 0, online: true },
      }
    }
    return result
  }
}
