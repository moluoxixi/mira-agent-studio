import { exportPolicyApi, trialExportApi } from './export-policy.ts'
import { impactApi } from './impact.ts'
import { incidentApi } from './incident.ts'
import { Controller, Inject } from '@nestjs/common'
import { Call, ApiPost } from '../../http/routes.ts'
import type { MemberCall } from '../../http/types.ts'
import { Store } from '../../infrastructure/storage/store.ts'
import { Runtime } from '../runtime/public.ts'

@Controller('api')
export class GovernanceController {
  @Inject(Store) private readonly store!: Store
  @Inject(Runtime) private readonly runtime!: Runtime
  @ApiPost('exportPolicy')
  exportPolicy(@Call() { user, input, login }: MemberCall) {
    if (input.op === 'trialStatus' || input.op === 'copyTrial')
      return trialExportApi(this.runtime, user, login, input)
    return exportPolicyApi(this.store, user, input)
  }

  @ApiPost('incident', { impact: true })
  incident(@Call() { user, input }: MemberCall) {
    return incidentApi(this.store, user, input)
  }

  @ApiPost('impact', { impact: true })
  impact(@Call() { user, input }: MemberCall) {
    return impactApi(this.store, user, input)
  }
}
