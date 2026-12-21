import { recoveryApi } from './recovery.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class RecoveryController {
  @Inject(Store) private readonly store!: Store
  @ApiPost('recovery')
  recovery(@Call() { user, input, login }: MemberCall) {
    return recoveryApi(this.store, user, input, login)
  }
}
