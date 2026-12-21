import { qualityApi } from './quality.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'
import { Runtime } from '../runtime/public.ts'

@Controller('api')
export class QualityController {
  @Inject(Store) private readonly store!: Store
  @Inject(Runtime) private readonly runtime!: Runtime
  @ApiPost('quality')
  quality(@Call() { user, input }: MemberCall) {
    return qualityApi(this.store, user, input, this.runtime.generate)
  }
}
