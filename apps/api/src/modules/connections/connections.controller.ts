import { Runtime } from '../runtime/public.ts'
import { Store } from '../../infrastructure/storage/store.ts'
import { connections } from './connection-service.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import { HTTP, type HttpConfig, type MemberCall } from '../../http/types.ts'
import { MODEL_PROBE } from '../models/models.module.ts'
import type { ModelProbe } from '../models/public.ts'
import { DISCOVER_SERVICE } from '../mcp/mcp.module.ts'
import type { DiscoverService } from '../mcp/public.ts'
import { egressApi } from './egress.ts'

@Controller('api')
export class ConnectionsController {
  @Inject(Store) private readonly store!: Store
  @Inject(Runtime) private readonly runtime!: Runtime
  @Inject(HTTP) private readonly config!: HttpConfig
  @Inject(MODEL_PROBE) private readonly probeModel!: ModelProbe
  @Inject(DISCOVER_SERVICE) private readonly discover!: DiscoverService
  @ApiPost('connections')
  connections(@Call() { user, input, login, ticket, signal: connection }: MemberCall) {
    const { store, runtime } = this
    const { options: opts } = this.config
    const signal = AbortSignal.any([connection, AbortSignal.timeout(20000)])
    return connections(
      store,
      runtime,
      opts.sandbox,
      user,
      input,
      login,
      signal,
      () => store.session(ticket) === user,
      this.probeModel,
      this.discover,
    )
  }

  @ApiPost('egress', { impact: true })
  egress(@Call() { user, input }: MemberCall) {
    return egressApi(this.store, user, input)
  }
}
