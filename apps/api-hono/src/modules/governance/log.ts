import {
  Database,
  Failure,
  bool,
  changed,
  choice,
  conflict,
  expected,
  found,
  hash,
  id,
  ids,
  only,
  positive,
  shape,
  string,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { GovernanceJobs } from './governance.ts'
import { Origins } from './origins.ts'

function summary(row: Row): Json {
  const body: Json = {
    incidentId: row.text('incident_id'),
    revision: row.number('revision'),
    state: row.text('state'),
    traceId: row.text('trace_id'),
    category: row.text('category'),
    occurredMs: row.number('occurred_ms'),
  }
  if (row.fields.expected_count !== null)
    Object.assign(body, { expected: row.number('expected_count'), observed: row.number('observed_count') })
  return body
}

export class GovernanceLog {
  private readonly db: Database
  private readonly access: Db03Access
  private readonly jobs: GovernanceJobs
  constructor(db: Database, access: Db03Access, jobs: GovernanceJobs) {
    this.db = db
    this.access = access
    this.jobs = jobs
  }
  handle(actor: Db03Actor, op: string, input: Json) {
    if (
      [
        'log.read',
        'governance.list',
        'governance.inspect',
        'notices.list',
        'notices.settings',
        'notices.receipt',
      ].includes(op)
    )
      return this.db.transaction(() => {
        this.access.require(actor, op)
        return this.read(actor, op, input)
      })
    const action = op === 'log.exportReceipt' ? 'log.export' : op
    return this.access.command(
      actor,
      action,
      input,
      () => {
        switch (op) {
          case 'log.exportReceipt':
            this.access.require(actor, 'log.read')
            throw Failure.invisible()
          case 'log.export':
            return { exportId: Database.id(), items: this.systemEvents(actor, input) }
          case 'governance.scan':
            return this.scan(actor, input)
          case 'governance.assign':
          case 'governance.resolve':
          case 'governance.export':
            return this.decide(actor, op, input)
          case 'notices.route':
          case 'notices.consent':
            return this.configure(actor, op, input)
          case 'notices.open':
          case 'notices.send':
            return this.deliver(actor, op, input)
          default:
            throw Failure.invisible()
        }
      },
      action,
      () => {
        if (Object.hasOwn(input, 'noticeId')) this.notice(actor, id(input, 'noticeId'), op === 'notices.send')
        if (op === 'governance.export') this.incident(actor, input)
        if (action === 'log.export') this.systemEvents(actor, input)
      },
    )
  }
  private systemEvents(actor: Db03Actor, input: Json) {
    this.access.require(actor, 'log.read')
    shape(input, 'requestId', 'traceIds')
    const traces = ids(input, 'traceIds', 100)
    if (!traces.length) throw Failure.invalid()
    return traces.map((trace) => found(this.db.one('log.export', actor.tenant, trace)).fields)
  }
  private read(actor: Db03Actor, op: string, input: Json) {
    const { db, access, jobs } = this,
      { tenant } = actor
    switch (op) {
      case 'log.read':
        return {
          items: access.history(op, tenant, input, (row) => row.text('traceId')).map((row) => row.fields),
        }
      case 'governance.list': {
        only(input, 'after')
        const after = Object.hasOwn(input, 'after') ? id(input, 'after') : ''
        return { items: db.all('governance.list', tenant, actor.actor, after).map((row) => row.fields) }
      }
      case 'governance.inspect': {
        shape(input, 'incidentId')
        const row = this.incident(actor, input)
        const result = summary(row)
        const history = db.all('governance.facts', tenant, row.text('incident_id'))
        result.facts = history.map((fact) => ({
          revision: fact.number('revision'),
          decision: fact.text('decision'),
          occurredMs: fact.number('occurredMs'),
        }))
        const source = access.content(actor, 'incident.source', row.text('source_ref'))
        const permissions = access.permissions(actor)
        const review = this.review(actor, history)
        result.independentReviewRequired = review.independent
        result.allowedDecisions =
          row.text('state') !== 'resolved' && permissions.has('governance.resolve') ? review.allowed : []
        const category = row.text('category')
        new Origins(db, tenant).link(category, source)
        if (!Origins.allowed(permissions, category, source)) return result
        const ledger = permissions.has('budget.ledger')
        if (row.text('category').startsWith('budget.') && permissions.has('budget.alerts')) {
          result.alertId = source.source
          result.reference = source.origin
        }
        const metered = typeof source.meterOrigin === 'string'
        if (ledger && metered) this.charge(result, tenant, string(source, 'meterOrigin'))
        if (Object.hasOwn(source, 'jobId')) {
          let job: Row
          try {
            job = jobs.requireJob(actor, id(source, 'jobId'))
          } catch (e) {
            if (!(e instanceof Failure) || e.status >= 500) throw e
            return result
          }
          Object.assign(result, {
            jobId: job.text('job_id'),
            version: job.number('version'),
            jobState: job.text('state'),
          })
          const submission = db.one('trace.basis', tenant, job.text('job_id'))
          if (submission) result.submissionId = submission.text('submission_id')
          if (metered && permissions.has('enterprise.receipt') && db.enabled('enterprise'))
            this.business(result, tenant, source, false)
          // Legacy job alerts kept the attempt in origin. A log gap's origin was only the job.
          const attempt = source.attemptId ?? (row.text('category').startsWith('job.') ? source.origin : null)
          if (typeof attempt !== 'string' || !db.one('job.execution', tenant, job.text('job_id'), attempt))
            return result
          result.attemptId = attempt
          if (ledger && !metered) this.charge(result, tenant, 'job-' + attempt)
          if (!metered && permissions.has('enterprise.receipt') && db.enabled('enterprise'))
            this.business(result, tenant, source, ledger)
        }
        return result
      }
      case 'notices.list': {
        access.require(actor, 'governance.inspect')
        only(input, 'before', 'after')
        const next = Object.hasOwn(input, 'before')
        if (next !== Object.hasOwn(input, 'after')) throw Failure.invalid()
        const before = next ? positive(input, 'before') : null
        const after = next ? id(input, 'after') : ''
        return {
          items: db
            .all('notices.list', before, after, tenant, actor.actor, Date.now())
            .map((row) => row.fields),
        }
      }
      case 'notices.settings':
        shape(input)
        return (
          db.one('notices.settings', actor.actor, tenant)?.fields ?? {
            enabled: 0,
            revision: 0,
            consent: 0,
            consentRevision: 0,
          }
        )
      case 'notices.receipt': {
        shape(input, 'noticeId')
        const notice = id(input, 'noticeId')
        this.notice(actor, notice, false)
        return found(db.one('notices.receipt', tenant, notice)).fields
      }
      default:
        throw Failure.invisible()
    }
  }
  private pinJob(context: Json, tenant: string, job: string, attempt?: string) {
    context.jobId = job
    const current = this.db.one('job.get', tenant, job)
    if (!current) return
    context.attemptId = attempt ?? current.text('attempt_id')
    if (!this.db.enabled('enterprise') || context.attemptId !== current.fields.attempt_id) return
    const step = this.db.one('job.purchase', tenant, job) ?? this.db.one('job.stepInfo', tenant, job, 'tool')
    if (!step || step.fields.call_id == null) return
    const call = step.text('call_id')
    context.stepId = step.text('step_id')
    context.callId = call
    if (step.fields.operation_id != null) context.operationId = step.fields.operation_id
    const sent = this.db.one('enterprise.consumed', tenant, call)
    if (sent) context.outboxId = sent.text('outbox_id')
  }
  private business(result: Json, tenant: string, context: Json, ledger: boolean) {
    const call = context.callId
    if (typeof call !== 'string') return
    const original = this.db.one('enterprise.call', tenant, call)
    if (!original || original.fields.job_id !== context.jobId) return
    result.callId = call
    result.stepId = context.stepId
    if (context.operationId != null) result.operationId = context.operationId
    const outbox = context.outboxId
    if (ledger && typeof outbox === 'string' && this.db.one('enterprise.lookup', tenant, outbox, call))
      this.charge(result, tenant, 'enterprise/' + outbox)
  }
  private charge(result: Json, tenant: string, origin: string) {
    const row = this.db.one('budget.call', tenant, origin)
    if (!row) return
    const item: Json = {
      reference: hash(tenant, origin),
      purpose: row.text('purpose'),
      priceRevision: row.number('price_rev'),
      state: row.text('state'),
      maximumE8: row.number('max_e8'),
    }
    if (row.fields.revision != null) item.actualE8 = row.number('amount_e8')
    result.charges = Array.isArray(result.charges) ? [...result.charges, item] : [item]
  }
  private incident(actor: Db03Actor, input: Json) {
    this.access.require(actor, 'governance.inspect')
    return found(this.db.one('governance.incident', actor.tenant, id(input, 'incidentId'), actor.actor))
  }
  private notify(tenant: string, incident: string, revision: number, recipient: string, now: number) {
    changed(
      this.db.update(
        'notices.intent',
        tenant,
        Database.id(),
        recipient,
        incident,
        revision,
        now,
        now + 2592000000,
      ),
    )
  }
  private scan(actor: Db03Actor, input: Json) {
    shape(input, 'requestId')
    const { db, access } = this,
      { tenant } = actor
    access.require(actor, 'governance.inspect')
    const batchId = Database.id(),
      now = Date.now()
    let created = 0
    db.update('governance.policy', tenant)
    changed(db.update('governance.batch', tenant, batchId, now, actor.actor))
    const origins = new Origins(db, tenant)
    for (const row of db.all('governance.scan', tenant, now - 60000)) {
      const category = row.text('category'),
        source = row.text('source'),
        origin = row.text('origin')
      const trace = hash('incident', tenant, category, source, origin)
      if (!db.update('governance.event', tenant, batchId, trace, category, row.number('occurred'))) continue
      const incident = Database.id(),
        impact = Database.id()
      const context: Json = { source, origin, occurredMs: row.number('occurred') }
      origins.link(category, context)
      if (category.startsWith('job.') || category === 'log.gap')
        this.pinJob(context, tenant, source, category === 'log.gap' ? undefined : origin)
      if (category === 'log.gap')
        changed(db.update('governance.gap', tenant, trace, row.number('expected'), row.number('observed')))
      const ref = access.putContent(actor, 'incident.source', context)
      changed(db.update('governance.impact', tenant, impact, trace, ref))
      changed(db.update('governance.open', tenant, incident, impact, actor.actor, now))
      changed(db.update('governance.fact', tenant, incident, 1, actor.actor, 'detected', now))
      this.notify(tenant, incident, 1, actor.actor, now)
      created++
    }
    changed(db.update('governance.cursor', tenant, now, batchId))
    return { created, batchId, scannedAt: now }
  }
  // Ownership changes leave the last substantive decision and the independent review requirement intact.
  private review(actor: Db03Actor, history: Row[]) {
    const { access } = this
    const { tenant } = actor
    let stage = 'detected',
      repaired = false,
      pendingRepair: string | undefined
    for (const fact of history) {
      const decision = fact.text('decision')
      if (decision === 'assigned') continue
      stage = decision
      if (decision === 'reviewed') pendingRepair = undefined
      if (decision === 'remediated') {
        repaired = true
        pendingRepair = fact.text('actor')
      }
    }
    const ownRepair =
      pendingRepair !== undefined &&
      (pendingRepair === actor.actor ||
        (access.knownHuman(tenant, pendingRepair) &&
          access.person(tenant, pendingRepair) === access.person(tenant, actor.actor)))
    const allowed: string[] = []
    const reviewed = stage === 'reviewed' || stage === 'restored'
    if (!reviewed && !ownRepair) allowed.push('reviewed')
    if (stage !== 'follow_up') allowed.push('follow_up')
    if (!pendingRepair) allowed.push('remediated')
    if (stage === 'reviewed') allowed.push('restored')
    if (reviewed) allowed.push('closed')
    if (!repaired && stage !== 'restored') allowed.push('false_positive')
    return { allowed, independent: ownRepair }
  }
  private decide(actor: Db03Actor, op: string, input: Json) {
    const { db, access } = this,
      { tenant } = actor
    const row = this.incident(actor, input)
    const incidentId = row.text('incident_id'),
      now = Date.now()
    if (op === 'governance.export') {
      shape(input, 'requestId', 'incidentId')
      const exportId = Database.id(),
        body = summary(row)
      const content = access.putContent(actor, 'governance.export', body)
      changed(
        db.update('governance.export', tenant, exportId, actor.actor, incidentId, content, now, now + 900000),
      )
      return { exportId, summary: body }
    }
    const revision = positive(input, 'expectedRevision')
    if (revision !== row.number('revision') || row.text('state') === 'resolved') throw conflict()
    let recipient = actor.actor,
      state: string,
      decision: string
    if (op === 'governance.assign') {
      shape(input, 'requestId', 'incidentId', 'expectedRevision', 'toMember')
      recipient = id(input, 'toMember')
      if (
        !access.eligible(tenant, recipient, 'governance.inspect') ||
        !access.eligible(tenant, recipient, 'governance.resolve')
      )
        throw Failure.forbidden()
      access.handover(
        actor,
        'incident',
        incidentId,
        actor.actor,
        recipient,
        revision + 1,
        id(input, 'requestId'),
      )
      state = decision = 'assigned'
    } else {
      shape(input, 'requestId', 'incidentId', 'expectedRevision', 'decision')
      decision = choice(
        input,
        'decision',
        'reviewed',
        'false_positive',
        'remediated',
        'follow_up',
        'restored',
        'closed',
      )
      const review = this.review(actor, db.all('governance.facts', tenant, incidentId))
      if (review.independent && decision === 'reviewed') throw Failure.forbidden()
      if (!review.allowed.includes(decision)) throw conflict()
      state = decision === 'closed' || decision === 'false_positive' ? 'resolved' : 'open'
    }
    changed(db.update('governance.advance', recipient, state, now, tenant, incidentId, actor.actor, revision))
    if (state !== 'resolved') this.notify(tenant, incidentId, revision + 1, recipient, now)
    changed(db.update('governance.fact', tenant, incidentId, revision + 1, actor.actor, decision, now))
    changed(
      db.update('governance.review', tenant, row.text('impact_id'), revision + 1, actor.actor, decision, now),
    )
    return { incidentId, state, revision: revision + 1 }
  }
  private configure(actor: Db03Actor, op: string, input: Json) {
    const { db } = this,
      { tenant } = actor
    shape(input, 'requestId', 'expectedRevision', 'enabled')
    const revision = expected(input),
      enabled = bool(input, 'enabled')
    const route = op === 'notices.route'
    const installed = db.one('notices.routeGet', tenant)
    if (!route && !installed) throw conflict()
    const current = route ? installed : db.one('notices.consentGet', tenant, actor.actor)
    if ((current?.number('revision') ?? 0) !== revision) throw conflict()
    if (route) changed(db.update('notices.route', tenant, Number(enabled), revision))
    else changed(db.update('notices.consent', tenant, actor.actor, Number(enabled), revision))
    return { channel: 'inbox', enabled, revision: revision + 1 }
  }
  private notice(actor: Db03Actor, key: string, sending: boolean) {
    this.access.require(actor, 'governance.inspect')
    const row = found(this.db.one('notices.current', actor.tenant, key, actor.actor, Date.now()))
    if (sending && !this.db.one('notices.allowed', actor.tenant, actor.actor)) throw Failure.forbidden()
    return row
  }
  private deliver(actor: Db03Actor, op: string, input: Json) {
    shape(input, 'requestId', 'noticeId')
    const key = id(input, 'noticeId'),
      send = op === 'notices.send'
    const current = this.notice(actor, key, send)
    const now = Date.now(),
      { db } = this,
      { tenant } = actor
    if (!send) {
      db.update('notices.seen', tenant, key, actor.actor, now)
      return { incidentId: current.text('incident_id'), revision: current.number('incident_rev') }
    }
    const previous = db.one('notices.receipt', tenant, key)
    if (previous) return previous.fields
    changed(db.update('notices.delivery', tenant, key, Database.id(), now))
    return found(db.one('notices.receipt', tenant, key)).fields
  }
}
