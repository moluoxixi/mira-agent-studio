import type { BoundStatements } from '../core/public.ts'
import { KnowledgeStore } from './store.generated.ts'

export class KnowledgeHistory {
  readonly #knowledgeStore: KnowledgeStore

  constructor(db: BoundStatements) {
    this.#knowledgeStore = new KnowledgeStore(db)
  }

  citations(q: Readonly<{ tenantId: string; jobIds: string }>) {
    return this.#knowledgeStore.kbChatSources(q)
  }
  citation(q: Readonly<{ tenantId: string; citationId: string; actor: string; spaceId: string }>) {
    return this.#knowledgeStore.kbCite(q)
  }
  traceJobs(q: Readonly<{ tenantId: string; useId: string; after: string; take: number }>) {
    return this.#knowledgeStore.kbTraceJobs(q)
  }
  documents(q: Readonly<{ tenantId: string; category: string; cutoff: number }>) {
    return this.#knowledgeStore.recoveryKnowledge(q)
  }
}
