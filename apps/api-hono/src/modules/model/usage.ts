import type { BoundStatements } from '../core/public.ts'
import { found } from '../core/public.ts'
import { ModelStore } from './store.generated.ts'

export class ModelUsage {
  readonly #modelStore: ModelStore

  constructor(db: BoundStatements) {
    this.#modelStore = new ModelStore(db)
  }

  unbilledLimit(tenantId: string, origin: string, producer: string, purpose: string) {
    const delivery = this.#modelStore.modelDelivery({ tenantId, origin })
    if (
      !delivery ||
      delivery.actor !== producer ||
      purpose !== 'model.' + delivery.purpose ||
      delivery.state !== 'unknown' ||
      delivery.tokens !== null
    )
      return null
    return found(
      this.#modelStore.modelVersion({
        tenantId,
        modelId: delivery.model_id,
        modelVer: delivery.model_ver,
      }),
    ).context_limit
  }

  interruptPending(q: Readonly<{ finishedMs: number | null; tenantId: string }>) {
    this.#modelStore.modelInterrupted(q)
  }
}
