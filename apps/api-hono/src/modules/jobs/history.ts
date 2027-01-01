import type { BoundStatements } from '../core/public.ts'
import { found } from '../core/public.ts'
import { JobsStore } from './store.generated.ts'

export class JobHistory {
  readonly #jobsStore: JobsStore

  constructor(db: BoundStatements) {
    this.#jobsStore = new JobsStore(db)
  }

  attribution(tenantId: string, jobId: string) {
    const row = found(this.#jobsStore.jobGet({ tenantId, jobId }))
    return { agent: row.agent_id, space: row.space_id, staffed: row.channel === 'staff' }
  }

  modelImpact(q: Readonly<{ tenantId: string; modelId: string; modelVer: number }>) {
    return this.#jobsStore.modelJobImpact(q)
  }

  basisImpact(q: Readonly<{ tenantId: string; basisId: string }>) {
    return this.#jobsStore.jobBasisImpact(q)
  }

  inbox(q: Readonly<{ tenantId: string; spaceId: string; actor: string; dueMs: number }>) {
    return this.#jobsStore.enterpriseTodo(q)
  }
  readyCalls(q: Readonly<{ tenantId: string; spaceId: string; actor: string; jobIds: string }>) {
    return this.#jobsStore.jobReadyCalls(q)
  }

  basis(tenantId: string, jobId: string) {
    return found(this.#jobsStore.jobGet({ tenantId, jobId })).basis_id
  }

  job(q: Readonly<{ tenantId: string; jobId: string }>) {
    return this.#jobsStore.jobGet(q)
  }
  hasExecution(q: Readonly<{ tenantId: string; jobId: string; attemptId: string }>) {
    return this.#jobsStore.jobExecution(q) !== null
  }

  toolStep(tenantId: string, jobId: string) {
    return (
      this.#jobsStore.jobPurchase({ tenantId, jobId }) ??
      this.#jobsStore.jobStepInfo({ tenantId, jobId, stepId: 'tool' })
    )
  }
}
