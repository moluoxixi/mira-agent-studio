import { Database, hash, type Json } from '../core/public.ts'
import { type TraceSources } from './services.ts'
import { GovernanceStore } from './store.generated.ts'

export class Origins {
  private readonly audit: TraceSources
  readonly #governanceStore: GovernanceStore
  private readonly db: Database
  private readonly tenant: string
  constructor(db: Database, tenant: string, audit: TraceSources) {
    this.audit = audit
    this.#governanceStore = new GovernanceStore(db)
    this.db = db
    this.tenant = tenant
  }

  static allowed(rights: ReadonlySet<string>, category: string, source: Json) {
    if (category.startsWith('budget.') && !rights.has('budget.alerts')) return false
    if (category === 'meter.pending' && !rights.has('budget.ledger')) return false
    return !source.required || rights.has(String(source.required))
  }

  link(category: string, source: Json) {
    if (source.meterOrigin || source.jobId || source.unreserved) return
    const alert = category.startsWith('budget.')
    if (!alert && category !== 'meter.pending') return
    const reference = String(source.origin)
    const bill = this.#governanceStore.traceCharge({
      tenantId: this.tenant,
      origin: alert ? null : reference,
      reference: alert ? reference : null,
    })
    // A later retry under the same origin must not retroactively fund a rejected request.
    const rejected = category === 'budget.limit' || category === 'budget.unpriced'
    if (
      !bill ||
      (alert && hash(this.tenant, bill.origin_key) !== reference) ||
      (rejected && bill.reserved_ms > Number(source.occurredMs ?? 0))
    ) {
      source.unreserved = true
      return
    }
    const key = bill.origin_key
    source.meterOrigin = key
    const purpose = bill.purpose
    if (purpose.startsWith('enterprise.') && key.startsWith('enterprise/')) {
      source.required = 'enterprise.receipt'
      this.enterprise(source, key.slice('enterprise/'.length))
    } else if (key.startsWith('delegate-') || purpose === 'runtime.delegate') {
      source.required = 'agents.collab.read'
      this.delegation(source, key)
    } else if (purpose.startsWith('knowledge.')) {
      source.required = 'knowledge.citation'
      this.citation(source, key)
    } else {
      if (purpose.startsWith('model.')) source.required = 'models.use'
      const owners = this.#governanceStore.traceExecutionOwner({ tenantId: this.tenant, origin: key })
      if (owners.length === 1)
        Object.assign(source, { jobId: owners[0].job_id, attemptId: owners[0].attempt_id })
    }
  }

  private enterprise(source: Json, outboxId: string) {
    const { db, tenant } = this
    if (!db.enabled('enterprise')) return
    const out = this.audit.enterprise.billed({ tenantId: tenant, outboxId })
    if (!out) return
    const jobId = out.job_id
    const callId = out.call_id
    const step = this.#governanceStore.traceToolOwner({ tenantId: tenant, callId, jobId })
    if (!step) return
    Object.assign(source, { jobId, outboxId, stepId: step.step_id, callId })
    const operation = out.operation_id ?? step.operation_id
    if (operation != null) source.operationId = operation
    const attempts = this.#governanceStore.traceSentAttempt({
      tenantId: tenant,
      job: jobId,
      sent: out.consumed_ms,
    })
    if (attempts.length === 1) source.attemptId = attempts[0].attempt_id
  }

  private delegation(source: Json, key: string) {
    const { db, tenant } = this
    if (!db.enabled('collaboration')) return
    const owners = this.audit.collaboration.originOwners({
      tenantId: tenant,
      delegationId: key.startsWith('delegate-') ? key.slice('delegate-'.length) : null,
      origin: key,
    })
    if (owners.length !== 1) return
    const child = owners[0]
    source.jobId = child.job_id
    const root = this.#governanceStore
      .traceAttempts({ tenantId: tenant, jobId: child.job_id })
      .find((a) => a.run_id === child.root_run)
    if (root) source.attemptId = root.attempt_id
  }

  private citation(source: Json, key: string) {
    const { db, tenant } = this
    if (!db.enabled('knowledge')) return
    // Knowledge can be installed without jobs. Resolve only this use's candidates in batches.
    const take = 50
    let after = ''
    let owner: string | undefined
    for (;;) {
      const rows = this.audit.knowledge.traceJobs({ tenantId: tenant, useId: key, after, take })
      if (!rows.length) break
      const jobs = this.#governanceStore.traceCitationOwners({
        tenantId: tenant,
        actor: rows[0].actor,
        spaceId: rows[0].space_id,
        jobIds: JSON.stringify(rows.map((r) => r.job_id)),
      })
      if (jobs.length > 1 || (owner && jobs.length)) return
      if (jobs.length) owner = jobs[0].job_id
      if (rows.length < take) break
      after = rows[rows.length - 1].job_id
    }
    if (owner) source.jobId = owner
  }
}
