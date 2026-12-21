import { catalogRows } from './catalog.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'

@Controller('api')
export class CatalogController {
  @Inject(Store) private readonly store!: Store
  @ApiPost('catalog')
  catalog(@Call() { user, input }: MemberCall) {
    const { team, me } = this.store.space(user, input.team)
    return catalogRows(this.store, team, me)
  }
}
