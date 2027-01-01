import type { BoundStatements } from '../core/public.ts'
import { ContentStore } from './store.generated.ts'

export class ContentCatalog {
  readonly #contentStore: ContentStore

  constructor(db: BoundStatements) {
    this.#contentStore = new ContentStore(db)
  }

  skills(q: Readonly<{ tenantId: string; after: number }>) {
    return this.#contentStore.indexSkills(q)
  }
  souls(q: Readonly<{ tenantId: string; after: number }>) {
    return this.#contentStore.indexSouls(q)
  }
  offers(q: Readonly<{ tenantId: string; after: number }>) {
    return this.#contentStore.indexOffers(q)
  }
}
