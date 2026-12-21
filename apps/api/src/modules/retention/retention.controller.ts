import { retentionApi } from './retention.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class RetentionController {
  @Inject(Store) private readonly store!: Store
  @ApiPost('retention')
  retention(@Call() { user, input }: MemberCall) {
    return retentionApi(this.store, user, input)
  }
}
