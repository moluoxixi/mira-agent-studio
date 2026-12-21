import { records } from './records.ts'
import { logsApi } from './logs.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class LogsController {
  @Inject(Store) private readonly store!: Store
  @ApiPost('logs')
  logs(@Call() { user, input }: MemberCall) {
    return logsApi(this.store, user, input)
  }

  @ApiPost('records')
  records(@Call() { user, input }: MemberCall) {
    return records(this.store, user, input)
  }
}
