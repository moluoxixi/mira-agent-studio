import { Controller, Inject } from '@nestjs/common'
import { Store } from '../../infrastructure/storage/store.ts'
import { Runtime } from '../runtime/public.ts'
import { HTTP, type HttpConfig, type MemberCall } from '../../http/types.ts'
import { Call, ApiPost } from '../../http/routes.ts'
import { previewTool } from './test-arguments.ts'
import { propose } from './authoring.ts'

@Controller('api')
export class AuthoringController {
  @Inject(Store) private readonly store!: Store
  @Inject(Runtime) private readonly runtime!: Runtime
  @Inject(HTTP) private readonly config!: HttpConfig
  @ApiPost('authoring')
  create(@Call() { user, input, ticket, signal }: MemberCall) {
    if (input.op === 'validate')
      return previewTool(this.store, user, input, signal, () => this.store.session(ticket) === user)
    return propose(
      this.store,
      user,
      input,
      this.runtime.generate,
      this.config.options.sandbox,
      AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      () => this.store.session(ticket) === user,
    )
  }
}
