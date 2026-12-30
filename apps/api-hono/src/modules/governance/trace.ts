import type { Views } from '../core/public.ts'
import {
  space,
  Database,
  Failure,
  changed,
  choice,
  conflict,
  digest,
  found,
  hash,
  id,
  only,
  shape,
  type Db03Actor,
  type Json,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { GovernanceJobs } from './services.ts'
import { Origins } from './origins.ts'

type Segment = { kind: string; status: string; items: Json[] }

export class Trace {
  private readonly db: Database
  private readonly access: Db03Access
  private readonly jobs: GovernanceJobs
  constructor(db: Database, access: Db03Access, jobs: GovernanceJobs) {
    this.db = db
    this.access = access
    this.jobs = jobs
  }

  handle(actor: Db03Actor, op: string, input: Json) {
    if (op === 'governance.traceExport') {
      shape(input, 'jobId', 'requestId')
      const job = id(input, 'jobId')
      return this.access.command(
        actor,
        op,
        input,
        () => {
          const summary = this.trace(actor, job),
            exportId = Database.id()
          changed(
            this.db.governance.traceExport({
              tenantId: actor.tenant,
              exportId,
              actor: actor.actor,
              jobId: job,
              digest: digest(summary),
              createdMs: Date.now(),
            }),
          )
          return { exportId, summary }
        },
        'governance.export',
        (receipt) => {
          if (digest(this.trace(actor, job)) !== digest(receipt.summary)) throw conflict()
        },
      )
    }
    return this.db.transaction(() => {
      this.access.require(actor, 'jobs.read')
      if (op === 'governance.trace') {
        shape(input, 'jobId')
        return this.trace(actor, id(input, 'jobId'))
      }
      return this.search(actor, input, op === 'notices.tasks')
    })
  }

  private pendingJobs(actor: Db03Actor, after: string) {
    return this.db.governance.tracePending({
      tenantId: actor.tenant,
      actor: actor.actor,
      spaceId: actor.space,
      jobId: after,
    })
  }

  private search(actor: Db03Actor, input: Json, pending: boolean) {
    const { tenant, actor: user, space } = actor
    const after = Object.hasOwn(input, 'after') ? id(input, 'after') : ''
    const items: Json[] = []
    let candidates: Views['TraceSearchView'][]
    if (pending) {
      only(input, 'after')
      candidates = this.pendingJobs(actor, after)
    } else {
      only(input, 'kind', 'value', 'after')
      let kind = choice(
        input,
        'kind',
        'job',
        'submission',
        'basis',
        'grant',
        'attempt',
        'call',
        'operation',
        'trace',
      )
      let value = id(input, 'value')
      if (kind === 'call' || kind === 'operation') this.access.require(actor, 'enterprise.receipt')
      if (kind === 'trace') {
        this.access.require(actor, 'governance.inspect')
        const job = this.incidentJob(
          actor,
          value,
          this.access.permissions(actor),
          new Origins(this.db, tenant),
        )
        if (typeof job !== 'string') return { items, more: false }
        kind = 'job'
        value = job
      }
      candidates = this.db.governance.traceSearch({
        tenantId: tenant,
        actor: user,
        space,
        kind,
        value,
        after,
      })
    }
    for (;;) {
      for (const row of candidates) {
        try {
          const job = this.jobs.requireJob(actor, row.job_id)
          if (items.length === 50) return { items, more: true }
          items.push({
            jobId: job.job_id,
            agentId: job.agent_id,
            version: job.version,
            state: job.state,
            updatedMs: job.updated_ms,
          })
        } catch (e) {
          if (!(e instanceof Failure) || e.status >= 500) throw e
        }
      }
      if (!pending || candidates.length < 51) return { items, more: false }
      // Advance past hidden candidates too. Only a visible extra job sets more.
      candidates = this.pendingJobs(actor, candidates[candidates.length - 1].job_id)
    }
  }

  private incidentJob(actor: Db03Actor, trace: string, rights: ReadonlySet<string>, origins: Origins) {
    const row = this.db.governance.traceSource({ tenantId: actor.tenant, owner: actor.actor, traceId: trace })
    if (!row) return
    const context = this.access.content(actor, 'incident.source', row.source_ref)
    const category = row.category
    origins.link(category, context)
    return Origins.allowed(rights, category, context) ? context.jobId : undefined
  }

  private trace(actor: Db03Actor, job: string) {
    const { db, access } = this,
      { tenant } = actor
    const row = this.jobs.requireJob(actor, job)
    const basis = found(db.governance.traceBasis({ tenantId: tenant, jobId: job }))
    const segments: Segment[] = []
    const section = (kind: string, allowed = true) => {
      const items: Json[] = []
      segments.push({ kind, status: allowed ? 'unused' : 'restricted', items })
      return items
    }
    const perms = access.permissions(actor)
    const origins = new Set<string>()
    const traces = new Set([hash('incident', tenant, 'log.gap', job, job)])
    const attempts = section('attempt'),
      runs = section('runtime'),
      models = section('model', perms.has('models.use')),
      deliveries = section('delivery')
    for (const item of db.governance.traceAttempts({ tenantId: tenant, jobId: job })) {
      const attempt = item.attempt_id
      attempts.push({ id: attempt, state: item.state, ordinal: item.attempt_no })
      for (const category of ['job.unknown', 'job.enterprise_pending'])
        traces.add(hash('incident', tenant, category, job, attempt))
      if (item.run_id != null) {
        runs.push({
          id: item.run_id,
          state: item.run_state,
          related: attempt,
          atMs: item.started_ms,
        })
        if (item.resource_key != null) origins.add(item.resource_key)
      }
      if (perms.has('models.use') && item.origin != null) {
        const origin = item.origin
        models.push({
          id: hash(tenant, origin),
          state: item.model_state,
          related: attempt,
          atMs: item.created_ms,
          ...(perms.has('models.list') ? { kind: item.model_id, version: item.model_ver } : {}),
        })
        origins.add(origin)
      }
      if (item.phase != null) deliveries.push({ id: attempt, state: item.phase, atMs: item.updated_ms })
    }
    const kb = db.enabled('knowledge'),
      citations = perms.has('knowledge.citation')
    const sources = section('knowledge', !kb || citations)
    if (kb && citations)
      for (const citation of db.knowledge.kbChatSources({
        tenantId: tenant,
        jobIds: JSON.stringify([job]),
      })) {
        const id = citation.citation_id,
          use = db.knowledge.kbCite({
            tenantId: tenant,
            citationId: id,
            actor: actor.actor,
            spaceId: space(actor),
          })
        if (!use) {
          sources.push({ id, state: 'unknown' })
          continue
        }
        const key = use.use_id
        sources.push({
          id,
          state: use.state,
          version: use.revision,
          related: hash(tenant, key),
          atMs: use.created_ms,
        })
        origins.add(key)
      }
    const enterprise = db.enabled('enterprise'),
      receipts = perms.has('enterprise.receipt')
    const calls = section('mcp', !enterprise || receipts)
    if (enterprise && receipts)
      for (const step of db.governance.traceSteps({ tenantId: tenant, jobId: job })) {
        if (step.call_id == null) continue
        const id = step.call_id
        if (db.enterprise.enterpriseCall({ tenantId: tenant, callId: id })?.job_id !== job) {
          calls.push({ id, state: 'unknown' })
          continue
        }
        const line: Json = { id, state: step.state, kind: step.step_id }
        if (step.operation_id != null) line.related = step.operation_id
        const sent = db.enterprise.enterpriseConsumed({ tenantId: tenant, callId: id })
        if (sent) {
          line.atMs = sent.consumed_ms
          origins.add('enterprise/' + sent.outbox_id)
        }
        calls.push(line)
      }
    const collab = db.enabled('collaboration'),
      readChildren = perms.has('agents.collab.read')
    const children = section('collaboration', !collab || readChildren)
    if (collab && readChildren)
      for (const child of db.collaboration.collabItems({ tenantId: tenant, jobId: job })) {
        const id = child.delegation_id
        children.push({
          id,
          state: child.state,
          kind: child.step_id,
          version: child.version,
          atMs: child.created_ms,
        })
        origins.add('delegate-' + id)
        if (child.child_run != null) origins.add(child.child_run)
      }
    const ledger = perms.has('budget.ledger')
    const charges = section('billing', ledger)
    const references: string[] = []
    for (const origin of origins) {
      const reference = hash(tenant, origin)
      references.push(reference)
      if (!ledger) continue
      traces.add(hash('incident', tenant, 'meter.pending', origin, origin))
      const bill = db.budget.budgetCall({ tenantId: tenant, originKey: origin })
      if (!bill) continue
      charges.push({
        id: reference,
        state: bill.state,
        kind: bill.purpose,
        maximumE8: bill.max_e8,
        atMs: bill.reserved_ms,
        ...(bill.amount_e8 == null ? {} : { actualE8: bill.amount_e8 }),
      })
    }
    if (perms.has('budget.alerts') && references.length)
      for (const alert of db.governance.traceAlerts({
        tenantId: tenant,
        originRefs: JSON.stringify(references),
      }))
        traces.add(hash('incident', tenant, 'budget.' + alert.kind, alert.alert_id, alert.origin_ref))
    const inspect = perms.has('governance.inspect'),
      list = inspect && perms.has('notices.list')
    const incidents = section('incident', inspect),
      notices = section('notice', list)
    const links = new Origins(db, tenant)
    if (inspect)
      for (const item of db.governance.traceIncidents({
        tenantId: tenant,
        owner: actor.actor,
        traceIds: JSON.stringify([...traces]),
      })) {
        const category = item.category
        if (
          (category.startsWith('budget.') || category === 'meter.pending') &&
          this.incidentJob(actor, item.trace_id, perms, links) !== job
        )
          continue
        const id = item.incident_id
        incidents.push({
          id,
          state: item.state,
          kind: item.category,
          related: item.trace_id,
          atMs: item.occurred_ms,
        })
        if (!list) continue
        for (const notice of db.governance.traceNotices({
          tenantId: tenant,
          incidentId: id,
          recipient: actor.actor,
        })) {
          const key = notice.notice_id
          notices.push({
            id: key,
            related: id,
            kind: 'inbox',
            state: notice.seen_ms == null ? 'unread' : 'read',
            atMs: notice.created_ms,
          })
          if (perms.has('notices.receipt')) {
            if (notice.inbox_state != null)
              notices.push({ id: key, related: id, kind: 'reminder', state: notice.inbox_state })
            if (notice.external_state != null)
              notices.push({ id: key, related: id, kind: 'enterprise', state: notice.external_state })
          }
        }
      }
    for (const group of segments) if (group.items.length) group.status = 'included'
    return {
      jobId: job,
      state: row.state,
      agentId: row.agent_id,
      version: row.version,
      basisId: row.basis_id,
      submissionId: basis.submission_id,
      grantId: basis.grant_id,
      grantRevision: basis.grant_rev,
      attemptId: row.attempt_id,
      segments,
    }
  }
}
