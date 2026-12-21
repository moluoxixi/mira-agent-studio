import { verificationApi } from './verification.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class VerificationController {
  @Inject(Store) private readonly store!: Store
  @ApiPost('verification')
  verification(@Call() { user, input }: MemberCall) {
    return verificationApi(this.store, user, input)
  }
}
