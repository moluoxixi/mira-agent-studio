import type { BoundStatements } from '../core/public.ts'
import { CollaborationStore } from './store.generated.ts'

export class DelegationHistory {
  readonly #collaborationStore: CollaborationStore

  constructor(db: BoundStatements) {
    this.#collaborationStore = new CollaborationStore(db)
  }

  children(q: Readonly<{ tenantId: string; jobId: string | null }>) {
    return this.#collaborationStore.collabItems(q)
  }
  costOrigins(q: Readonly<{ tenantId: string; jobId: string | null }>) {
    return this.#collaborationStore.collabCostOrigins(q)
  }
  originOwners(q: Readonly<{ tenantId: string; delegationId: string | null; origin: string }>) {
    return this.#collaborationStore.collabTraceOwners(q)
  }
}
