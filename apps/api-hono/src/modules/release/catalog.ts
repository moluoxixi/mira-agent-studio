import type { BoundStatements } from '../core/public.ts'
import { ReleaseStore } from './store.generated.ts'

export class ReleaseCatalog {
  readonly #releaseStore: ReleaseStore

  constructor(db: BoundStatements) {
    this.#releaseStore = new ReleaseStore(db)
  }

  references(q: Readonly<{ tenantId: string; modelId: string; modelVer: number; expiresMs: number }>) {
    return this.#releaseStore.modelReleaseImpact(q)
  }
  candidates(q: Readonly<{ tenantId: string }>) {
    return this.#releaseStore.modelCandidateImpact(q)
  }

  releases(q: Readonly<{ tenantId: string; after: number }>) {
    return this.#releaseStore.indexAgents(q)
  }
  deployments(q: Readonly<{ tenantId: string; after: number }>) {
    return this.#releaseStore.indexDeployments(q)
  }
}
