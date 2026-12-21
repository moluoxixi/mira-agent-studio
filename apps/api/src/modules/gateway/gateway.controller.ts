import { manageAccess } from './server-access.ts'
import { gatewayApi } from './gateway.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class GatewayController {
  @Inject(Store) private readonly store!: Store
  @ApiPost('mcpAccess')
  service(@Call() { user, input }: MemberCall) {
    return manageAccess(this.store, user, input)
  }
  @ApiPost('gateway')
  gateway(@Call() { user, input }: MemberCall) {
    return gatewayApi(this.store, user, input)
  }
}
