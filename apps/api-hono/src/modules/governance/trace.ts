import {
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
  type Row,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { GovernanceJobs } from './governance.ts'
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
            this.db.update(
              'trace.export',
              actor.tenant,
              exportId,
              actor.actor,
              job,
              digest(summary),
              Date.now(),
            ),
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

  private search(actor: Db03Actor, input: Json, pending: boolean) {
    const { tenant, actor: user, space } = actor
    const after = Object.hasOwn(input, 'after') ? id(input, 'after') : ''
    const items: Json[] = []
    let candidates: Row[]
    if (pending) {
      only(input, 'after')
      candidates = this.db.all('trace.pending', tenant, user, space, after)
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
      candidates = this.db.all('trace.search', tenant, user, space, kind, value, after)
    }
    for (const row of candidates) {
      try {
        const job = this.jobs.requireJob(actor, row.text('job_id'))
        if (items.length === 50) return { items, more: true }
        items.push({
          jobId: job.text('job_id'),
          agentId: job.text('agent_id'),
          version: job.number('version'),
          state: job.text('state'),
          updatedMs: job.number('updated_ms'),
        })
      } catch (e) {
        if (!(e instanceof Failure) || e.status >= 500) throw e
      }
    }
    return { items, more: false }
  }

  private incidentJob(actor: Db03Actor, trace: string, rights: ReadonlySet<string>, origins: Origins) {
    const row = this.db.one('trace.source', actor.tenant, actor.actor, trace)
    if (!row) return
    const context = this.access.content(actor, 'incident.source', row.text('source_ref'))
    const category = row.text('category')
    origins.link(category, context)
    if (Origins.allowed(rights, category, context)) return context.jobId
  }

  private trace(actor: Db03Actor, job: string) {
    const { db, access } = this,
      { tenant } = actor
    const row = this.jobs.requireJob(actor, job)
    const basis = found(db.one('trace.basis', tenant, job))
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
    for (const item of db.all('trace.attempts', tenant, job)) {
      const attempt = item.text('attempt_id')
      attempts.push({ id: attempt, state: item.text('state'), ordinal: item.number('attempt_no') })
      for (const category of ['job.unknown', 'job.enterprise_pending'])
        traces.add(hash('incident', tenant, category, job, attempt))
      if (item.fields.run_id != null) {
        runs.push({
          id: item.text('run_id'),
          state: item.text('run_state'),
          related: attempt,
          atMs: item.number('started_ms'),
        })
        if (item.fields.resource_key != null) origins.add(item.text('resource_key'))
      }
      if (perms.has('models.use') && item.fields.origin != null) {
        const origin = item.text('origin')
        models.push({
          id: hash(tenant, origin),
          state: item.text('model_state'),
          related: attempt,
          atMs: item.number('created_ms'),
          ...(perms.has('models.list')
            ? { kind: item.text('model_id'), version: item.number('model_ver') }
            : {}),
        })
        origins.add(origin)
      }
      if (item.fields.phase != null)
        deliveries.push({ id: attempt, state: item.text('phase'), atMs: item.number('updated_ms') })
    }
    const kb = db.enabled('knowledge'),
      citations = perms.has('knowledge.citation')
    const sources = section('knowledge', !kb || citations)
    if (kb && citations)
      for (const citation of db.all('kb.chatSources', tenant, JSON.stringify([job]))) {
        const id = citation.text('citation_id'),
          use = db.one('kb.cite', tenant, id, actor.actor, actor.space)
        if (!use) {
          sources.push({ id, state: 'unknown' })
          continue
        }
        const key = use.text('use_id')
        sources.push({
          id,
          state: use.text('state'),
          version: use.number('revision'),
          related: hash(tenant, key),
          atMs: use.number('created_ms'),
        })
        origins.add(key)
      }
    const enterprise = db.enabled('enterprise'),
      receipts = perms.has('enterprise.receipt')
    const calls = section('mcp', !enterprise || receipts)
    if (enterprise && receipts)
      for (const step of db.all('trace.steps', tenant, job)) {
        if (step.fields.call_id == null) continue
        const id = step.text('call_id')
        if (db.one('enterprise.call', tenant, id)?.fields.job_id !== job) {
          calls.push({ id, state: 'unknown' })
          continue
        }
        const line: Json = { id, state: step.text('state'), kind: step.text('step_id') }
        if (step.fields.operation_id != null) line.related = step.text('operation_id')
        const sent = db.one('enterprise.consumed', tenant, id)
        if (sent) {
          line.atMs = sent.number('consumed_ms')
          origins.add('enterprise/' + sent.text('outbox_id'))
        }
        calls.push(line)
      }
    const collab = db.enabled('collaboration'),
      readChildren = perms.has('agents.collab.read')
    const children = section('collaboration', !collab || readChildren)
    if (collab && readChildren)
      for (const child of db.all('collab.items', tenant, job)) {
        const id = child.text('delegation_id')
        children.push({
          id,
          state: child.text('state'),
          kind: child.text('step_id'),
          version: child.number('version'),
          atMs: child.number('created_ms'),
        })
        origins.add('delegate-' + id)
        if (child.fields.child_run != null) origins.add(child.text('child_run'))
      }
    const ledger = perms.has('budget.ledger')
    const charges = section('billing', ledger)
    const references: string[] = []
    for (const origin of origins) {
      const reference = hash(tenant, origin)
      references.push(reference)
      if (!ledger) continue
      traces.add(hash('incident', tenant, 'meter.pending', origin, origin))
      const bill = db.one('budget.call', tenant, origin)
      if (!bill) continue
      charges.push({
        id: reference,
        state: bill.text('state'),
        kind: bill.text('purpose'),
        maximumE8: bill.number('max_e8'),
        atMs: bill.number('reserved_ms'),
        ...(bill.fields.amount_e8 == null ? {} : { actualE8: bill.number('amount_e8') }),
      })
    }
    if (perms.has('budget.alerts') && references.length)
      for (const alert of db.all('trace.alerts', tenant, JSON.stringify(references)))
        traces.add(
          hash(
            'incident',
            tenant,
            'budget.' + alert.text('kind'),
            alert.text('alert_id'),
            alert.text('origin_ref'),
          ),
        )
    const inspect = perms.has('governance.inspect'),
      list = inspect && perms.has('notices.list')
    const incidents = section('incident', inspect),
      notices = section('notice', list)
    const links = new Origins(db, tenant)
    if (inspect)
      for (const item of db.all('trace.incidents', tenant, actor.actor, JSON.stringify([...traces]))) {
        const category = item.text('category')
        if (
          (category.startsWith('budget.') || category === 'meter.pending') &&
          this.incidentJob(actor, item.text('trace_id'), perms, links) !== job
        )
          continue
        const id = item.text('incident_id')
        incidents.push({
          id,
          state: item.text('state'),
          kind: item.text('category'),
          related: item.text('trace_id'),
          atMs: item.number('occurred_ms'),
        })
        if (!list) continue
        for (const notice of db.all('trace.notices', tenant, id, actor.actor)) {
          const key = notice.text('notice_id')
          notices.push({
            id: key,
            related: id,
            kind: 'inbox',
            state: notice.fields.seen_ms == null ? 'unread' : 'read',
            atMs: notice.number('created_ms'),
          })
          if (perms.has('notices.receipt')) {
            if (notice.fields.inbox_state != null)
              notices.push({ id: key, related: id, kind: 'reminder', state: notice.text('inbox_state') })
            if (notice.fields.external_state != null)
              notices.push({ id: key, related: id, kind: 'enterprise', state: notice.text('external_state') })
          }
        }
      }
    for (const group of segments) if (group.items.length) group.status = 'included'
    return {
      jobId: job,
      state: row.text('state'),
      agentId: row.text('agent_id'),
      version: row.number('version'),
      basisId: row.text('basis_id'),
      submissionId: basis.text('submission_id'),
      grantId: basis.text('grant_id'),
      grantRevision: basis.number('grant_rev'),
      attemptId: row.text('attempt_id'),
      segments,
    }
  }
}
