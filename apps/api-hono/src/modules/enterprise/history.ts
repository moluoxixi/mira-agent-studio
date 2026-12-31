import type { BoundStatements } from '../core/public.ts'
import { EnterpriseStore } from './store.generated.ts'

export class OrderHistory {
  readonly #enterpriseStore: EnterpriseStore

  constructor(db: BoundStatements) {
    this.#enterpriseStore = new EnterpriseStore(db)
  }

  order(q: Readonly<{ tenantId: string; callId: string }>) {
    return this.#enterpriseStore.enterpriseCall(q)
  }
  delivered(q: Readonly<{ tenantId: string; callId: string }>) {
    return this.#enterpriseStore.enterpriseConsumed(q)
  }
  receipt(q: Readonly<{ tenantId: string; outboxId: string; callId: string }>) {
    return this.#enterpriseStore.enterpriseLookup(q)
  }
  billed(q: Readonly<{ tenantId: string; outboxId: string }>) {
    return this.#enterpriseStore.enterpriseBilledCall(q)
  }
  costOrigins(q: Readonly<{ tenantId: string; jobId: string | null }>) {
    return this.#enterpriseStore.enterpriseCostOrigins(q)
  }
  documents(q: Readonly<{ tenantId: string; category: string; cutoff: number }>) {
    return this.#enterpriseStore.recoveryDocuments(q)
  }
}
