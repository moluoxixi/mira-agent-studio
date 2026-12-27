import { Database, hash, type Json } from '../core/public.ts'

// The index lives only for this tenant and scan. A rejected reservation has no metered origin.
export class Origins {
  private readonly db: Database
  private readonly tenant: string
  private origins?: Map<string, string>
  constructor(db: Database, tenant: string) {
    this.db = db
    this.tenant = tenant
  }

  static allowed(rights: ReadonlySet<string>, category: string, source: Json) {
    if (category.startsWith('budget.') && !rights.has('budget.alerts')) return false
    if (category === 'meter.pending' && !rights.has('budget.ledger')) return false
    return !source.required || rights.has(String(source.required))
  }

  private find(reference: string) {
    if (!this.origins) {
      this.origins = new Map()
      for (const row of this.db.all('trace.origins', this.tenant)) {
        const key = row.text('origin_key')
        this.origins.set(hash(this.tenant, key), key)
      }
    }
    return this.origins.get(reference)
  }
  link(category: string, source: Json) {
    if (source.meterOrigin || source.jobId || source.unreserved) return
    if (!category.startsWith('budget.') && category !== 'meter.pending') return
    const key = category.startsWith('budget.') ? this.find(String(source.origin)) : String(source.origin)
    if (!key) {
      source.unreserved = true
      return
    }
    const bill = this.db.one('budget.call', this.tenant, key)
    // A later retry under the same origin must not retroactively fund a rejected request.
    const rejected = category === 'budget.limit' || category === 'budget.unpriced'
    if (!bill || (rejected && bill.number('reserved_ms') > Number(source.occurredMs ?? 0))) {
      source.unreserved = true
      return
    }
    source.meterOrigin = key
    const purpose = bill.text('purpose')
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
      const owners = this.db.all('trace.executionOwner', this.tenant, key)
      if (owners.length === 1)
        Object.assign(source, { jobId: owners[0].text('job_id'), attemptId: owners[0].text('attempt_id') })
    }
  }

  private enterprise(source: Json, outboxId: string) {
    const { db, tenant } = this
    if (!db.enabled('enterprise')) return
    for (const step of db.all('trace.toolOwners', tenant)) {
      const callId = step.text('call_id')
      const out = db.one('enterprise.lookup', tenant, outboxId, callId)
      if (!out || out.fields.consumed_ms == null) continue
      const jobId = step.text('job_id')
      if (db.one('enterprise.call', tenant, callId)?.fields.job_id !== jobId) continue
      Object.assign(source, { jobId, outboxId, stepId: step.text('step_id'), callId })
      const operation = out.fields.operation_id ?? step.fields.operation_id
      if (operation != null) source.operationId = operation
      const attempts = db.all('trace.sentAttempt', tenant, jobId, out.number('consumed_ms'))
      if (attempts.length === 1) source.attemptId = attempts[0].text('attempt_id')
      return
    }
  }

  private delegation(source: Json, key: string) {
    const { db, tenant } = this
    if (!db.enabled('collaboration')) return
    for (const job of db.all('trace.candidateJobs', tenant)) {
      const jobId = job.text('job_id')
      for (const child of db.all('collab.items', tenant, jobId)) {
        if (key !== 'delegate-' + child.text('delegation_id') && key !== child.fields.child_run) continue
        source.jobId = jobId
        const root = db
          .all('trace.attempts', tenant, jobId)
          .find((a) => a.fields.run_id === child.fields.root_run)
        if (root) source.attemptId = root.text('attempt_id')
        return
      }
    }
  }
  private citation(source: Json, key: string) {
    const { db, tenant } = this
    if (!db.enabled('knowledge')) return
    let owner: string | undefined
    for (const job of db.all('trace.candidateJobs', tenant)) {
      const jobId = job.text('job_id')
      for (const citation of db.all('kb.chatSources', tenant, JSON.stringify([jobId]))) {
        const use = db.one(
          'kb.cite',
          tenant,
          citation.text('citation_id'),
          job.text('actor'),
          job.fields.space_id,
        )
        if (!use || use.fields.use_id !== key) continue
        if (owner && owner !== jobId) return
        owner = jobId
      }
    }
    if (owner) source.jobId = owner
  }
}
