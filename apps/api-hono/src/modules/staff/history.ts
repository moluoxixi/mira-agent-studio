import type { BoundStatements } from '../core/public.ts'
import { found } from '../core/public.ts'
import { StaffStore } from './store.generated.ts'

export class StaffHistory {
  readonly #staffStore: StaffStore

  constructor(db: BoundStatements) {
    this.#staffStore = new StaffStore(db)
  }

  selectedStaff(tenantId: string, jobId: string, spaceId: string) {
    return found(this.#staffStore.staffSelected({ tenantId, jobId, spaceId })).staff_id
  }

  modelImpact(q: Readonly<{ tenantId: string; modelId: string; modelVer: number; expiresMs: number }>) {
    return this.#staffStore.modelPlanImpact(q)
  }

  memory(q: Readonly<{ tenantId: string; category: string; cutoff: number }>) {
    return this.#staffStore.recoveryMemory(q)
  }
}
