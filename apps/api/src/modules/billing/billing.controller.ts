import { billingApi } from './billing-api.ts'
import { metrics } from './usage.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class BillingController {
  @Inject(Store) private readonly store!: Store

  @ApiPost('billing')
  billing(@Call() { user, input }: MemberCall) {
    return billingApi(this.store, user, input)
  }

  @ApiPost('metrics')
  metrics(@Call() { user, input }: MemberCall) {
    const { team, me } = this.store.space(user, input.team)
    return metrics(this.store, team, me, input)
  }
}
