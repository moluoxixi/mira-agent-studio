import { Store } from '../../infrastructure/storage/store.ts'
import { allow, check } from '@mira/runner/guards'
import { Runtime } from '../runtime/public.ts'
import { verifyPath, environmentReports } from './verify-path.ts'
import { configureEnvironment } from './environments.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import { HTTP, type HttpConfig, type MemberCall } from '../../http/types.ts'

@Controller('api')
export class ExecutionController {
  @Inject(Runtime) private readonly runtime!: Runtime
  @Inject(Store) private readonly store!: Store
  @Inject(HTTP) private readonly config!: HttpConfig
  @ApiPost('environments', { impact: true })
  async environments(@Call() { user, input, ticket, signal }: MemberCall) {
    const { store } = this
    const { options: opts } = this.config
    if (input.op === 'reports') return environmentReports(store, user, input.team)
    check(opts.sandbox, '未启用隔离服务，不能配置运行环境', 409)
    if (input.op === 'check')
      return verifyPath(
        store,
        opts.sandbox,
        user,
        input,
        this.runtime.generate,
        AbortSignal.any([signal, AbortSignal.timeout(120000)]),
        () => store.session(ticket) === user,
      )
    const result = await configureEnvironment(store, opts.sandbox, user, input, () =>
      allow(store.session(ticket) === user),
    )

    return { result }
  }
}
