import { inboxApi } from './inbox.ts'
import { notifyApi } from './notify.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class InboxController {
  @Inject(Store) private readonly store!: Store
  @ApiPost('inbox')
  inbox(@Call() { user, input }: MemberCall) {
    return inboxApi(this.store, user, input)
  }

  @ApiPost('notify')
  notify(@Call() { user, input }: MemberCall) {
    return notifyApi(this.store, user, input)
  }
}
