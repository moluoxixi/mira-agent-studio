import { Store } from '../../infrastructure/storage/store.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { performAction } from './perform.ts'
import { DISCOVER_SERVICE } from '../mcp/mcp.module.ts'
import type { DiscoverService } from '../mcp/public.ts'

@Controller('api')
export class ActionsController {
  @Inject(Store) private readonly store!: Store
  @Inject(DISCOVER_SERVICE) private readonly discover!: DiscoverService
  @ApiPost('action', { impact: true })
  async action(@Call() { user, input, login }: MemberCall) {
    const { store } = this
    return { result: await performAction(store, user, input, login, this.discover) }
  }
}
