import { businessApi } from './operations.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class OperationsController {
  @Inject(Store) private readonly store!: Store
  @ApiPost('business', { impact: true })
  business(@Call() { user, input, login }: MemberCall) {
    return businessApi(this.store, user, input, login)
  }
}
