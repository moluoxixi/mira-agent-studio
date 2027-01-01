import type { BoundStatements } from '../core/public.ts'
import { KnowledgeStore } from './store.generated.ts'

export class KnowledgeUsage {
  readonly #knowledgeStore: KnowledgeStore

  constructor(db: BoundStatements) {
    this.#knowledgeStore = new KnowledgeStore(db)
  }

  unresolved(tenantId: string, useId: string, actor: string, spaceId: string, purpose: string) {
    const use = this.#knowledgeStore.kbRead({ tenantId, useId, actor, spaceId })
    return !!use && use.action === purpose && ['unknown', 'mismatch'].includes(use.state)
  }

  interruptPending(q: Readonly<{ tenantId: string }>) {
    this.#knowledgeStore.kbInterrupted(q)
  }

  bindings(q: Readonly<{ tenantId: string; after: number }>) {
    return this.#knowledgeStore.indexKnowledge(q)
  }
}
