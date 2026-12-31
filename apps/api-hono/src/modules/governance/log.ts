import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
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
  requiredColumn,
  shape,
  string,
  type Actor,
  type Json,
} from '../core/public.ts'
import { Origins } from './origins.ts'
import type { GovernanceJobs } from './services.ts'
import { type TraceSources } from './services.ts'
import { GovernanceStore } from './store.generated.ts'

function summary(row: Views['GovernanceIncidentView']): Json {
  const body: Json = {
    incidentId: row.incident_id,
    revision: row.revision,
    state: row.state,
    traceId: row.trace_id,
    category: row.category,
    occurredMs: row.occurred_ms,
  }
  if (row.expected_count !== null)
    Object.assign(body, { expected: row.expected_count, observed: row.observed_count })
  return body
}

export class GovernanceLog {
  private readonly audit: TraceSources
  readonly #governanceStore: GovernanceStore
  private readonly db: Database
  private readonly access: Access
  private readonly jobs: GovernanceJobs
  constructor(db: Database, access: Access, jobs: GovernanceJobs, audit: TraceSources) {
    this.audit = audit
    this.#governanceStore = new GovernanceStore(db)
    this.db = db
    this.access = access
    this.jobs = jobs
  }
  handle(actor: Actor, op: string, input: Json) {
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
  private systemEvents(actor: Actor, input: Json) {
    this.access.require(actor, 'log.read')
    shape(input, 'requestId', 'traceIds')
    const traces = ids(input, 'traceIds', 100)
    if (!traces.length) throw Failure.invalid()
    return traces.map((trace) =>
      found(this.#governanceStore.logExport({ tenantId: actor.tenant, traceId: trace })),
    )
  }
  private read(actor: Actor, op: string, input: Json) {
    const { db, access, jobs } = this,
      { tenant } = actor
    switch (op) {
      case 'log.read':
        return {
          items: access.history(
            input,
            (occurredMs) => this.#governanceStore.logRead({ tenantId: tenant, occurredMs }),
            (occurredMs) => this.#governanceStore.logReadAt({ tenantId: tenant, occurredMs }),
            (row) => row.traceId,
          ),
        }
      case 'governance.list': {
        only(input, 'after')
        const after = Object.hasOwn(input, 'after') ? id(input, 'after') : ''
        return {
          items: this.#governanceStore.governanceList({
            tenantId: tenant,
            owner: actor.actor,
            incidentId: after,
          }),
        }
      }
      case 'governance.inspect': {
        shape(input, 'incidentId')
        const row = this.incident(actor, input)
        const result = summary(row)
        const history = this.#governanceStore.governanceFacts({
          tenantId: tenant,
          incidentId: row.incident_id,
        })
        result.facts = history.map((fact) => ({
          revision: fact.revision,
          decision: fact.decision,
          occurredMs: fact.occurredMs,
        }))
        const source = access.content(actor, 'incident.source', row.source_ref)
        const permissions = access.permissions(actor)
        const review = this.review(actor, history)
        result.independentReviewRequired = review.independent
        result.allowedDecisions =
          row.state !== 'resolved' && permissions.has('governance.resolve') ? review.allowed : []
        const category = row.category
        new Origins(db, tenant, this.audit).link(category, source)
        if (!Origins.allowed(permissions, category, source)) return result
        const ledger = permissions.has('budget.ledger')
        if (row.category.startsWith('budget.') && permissions.has('budget.alerts')) {
          result.alertId = source.source
          result.reference = source.origin
        }
        const metered = typeof source.meterOrigin === 'string'
        if (ledger && metered) this.charge(result, tenant, string(source, 'meterOrigin'))
        if (Object.hasOwn(source, 'jobId')) {
          let job: Views['JobGetView']
          try {
            job = jobs.requireJob(actor, id(source, 'jobId'))
          } catch (e) {
            if (!(e instanceof Failure) || e.status >= 500) throw e
            return result
          }
          Object.assign(result, {
            jobId: job.job_id,
            version: job.version,
            jobState: job.state,
          })
          const submission = this.#governanceStore.traceBasis({ tenantId: tenant, jobId: job.job_id })
          if (submission) result.submissionId = submission.submission_id
          if (metered && permissions.has('enterprise.receipt') && db.enabled('enterprise'))
            this.business(result, tenant, source, false)
          // Legacy job alerts kept the attempt in origin. A log gap's origin was only the job.
          const attempt = source.attemptId ?? (row.category.startsWith('job.') ? source.origin : null)
          if (
            typeof attempt !== 'string' ||
            !this.audit.jobs.hasExecution({ tenantId: tenant, jobId: job.job_id, attemptId: attempt })
          )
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
          items: this.#governanceStore.noticesList({
            beforeMs: before,
            afterId: after,
            tenantId: tenant,
            recipient: actor.actor,
            expiresMs: Date.now(),
          }),
        }
      }
      case 'notices.settings':
        shape(input)
        return (
          this.#governanceStore.noticesSettings({ actor: actor.actor, tenantId: tenant }) ?? {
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
        return found(this.#governanceStore.noticesReceipt({ tenantId: tenant, noticeId: notice }))
      }
      default:
        throw Failure.invisible()
    }
  }
  private pinJob(context: Json, tenant: string, job: string, attempt?: string) {
    context.jobId = job
    const current = this.audit.jobs.job({ tenantId: tenant, jobId: job })
    if (!current) return
    context.attemptId = attempt ?? current.attempt_id
    if (!this.db.enabled('enterprise') || context.attemptId !== current.attempt_id) return
    const step = this.audit.jobs.toolStep(tenant, job)
    if (!step || step.call_id == null) return
    const call = step.call_id
    context.stepId = step.step_id
    context.callId = call
    if (step.operation_id != null) context.operationId = step.operation_id
    const sent = this.audit.enterprise.delivered({ tenantId: tenant, callId: call })
    if (sent) context.outboxId = sent.outbox_id
  }
  private business(result: Json, tenant: string, context: Json, ledger: boolean) {
    const call = context.callId
    if (typeof call !== 'string') return
    const original = this.audit.enterprise.order({ tenantId: tenant, callId: call })
    if (!original || original.job_id !== context.jobId) return
    result.callId = call
    result.stepId = context.stepId
    if (context.operationId != null) result.operationId = context.operationId
    const outbox = context.outboxId
    if (
      ledger &&
      typeof outbox === 'string' &&
      this.audit.enterprise.receipt({ tenantId: tenant, outboxId: outbox, callId: call })
    )
      this.charge(result, tenant, 'enterprise/' + outbox)
  }
  private charge(result: Json, tenant: string, origin: string) {
    const row = this.audit.budget.charge({ tenantId: tenant, originKey: origin })
    if (!row) return
    const item: Json = {
      reference: hash(tenant, origin),
      purpose: row.purpose,
      priceRevision: row.price_rev,
      state: row.state,
      maximumE8: row.max_e8,
    }
    if (row.revision != null) item.actualE8 = row.amount_e8
    result.charges = Array.isArray(result.charges) ? [...result.charges, item] : [item]
  }
  private incident(actor: Actor, input: Json) {
    this.access.require(actor, 'governance.inspect')
    return found(
      this.#governanceStore.governanceIncident({
        tenantId: actor.tenant,
        incidentId: id(input, 'incidentId'),
        owner: actor.actor,
      }),
    )
  }
  private notify(tenant: string, incident: string, revision: number, recipient: string, now: number) {
    changed(
      this.#governanceStore.noticesIntent({
        tenantId: tenant,
        noticeId: Database.id(),
        recipient,
        incidentId: incident,
        incidentRev: revision,
        createdMs: now,
        expiresMs: now + 2592000000,
      }),
    )
  }
  private scan(actor: Actor, input: Json) {
    shape(input, 'requestId')
    const { db, access } = this,
      { tenant } = actor
    access.require(actor, 'governance.inspect')
    const batchId = Database.id(),
      now = Date.now()
    let created = 0
    this.#governanceStore.governancePolicy({ tenantId: tenant })
    changed(
      this.#governanceStore.governanceBatch({
        tenantId: tenant,
        batchId,
        scannedMs: now,
        operator: actor.actor,
      }),
    )
    const origins = new Origins(db, tenant, this.audit)
    for (const row of this.#governanceStore.governanceScan({ tenantId: tenant, sentMs: now - 60000 })) {
      const category = row.category,
        source = row.source,
        origin = row.origin
      const trace = hash('incident', tenant, category, source, origin)
      if (
        !this.#governanceStore.governanceEvent({
          tenantId: tenant,
          batchId,
          traceId: trace,
          category,
          occurredMs: row.occurred,
        })
      )
        continue
      const incident = Database.id(),
        impact = Database.id()
      const context: Json = { source, origin, occurredMs: row.occurred }
      origins.link(category, context)
      if (category.startsWith('job.') || category === 'log.gap')
        this.pinJob(context, tenant, source, category === 'log.gap' ? undefined : origin)
      if (category === 'log.gap')
        changed(
          this.#governanceStore.governanceGap({
            tenantId: tenant,
            traceId: trace,
            expectedCount: requiredColumn(row.expected),
            observedCount: requiredColumn(row.observed),
          }),
        )
      const ref = access.putContent(actor, 'incident.source', context)
      changed(
        this.#governanceStore.governanceImpact({
          tenantId: tenant,
          impactId: impact,
          traceId: trace,
          sourceRef: ref,
        }),
      )
      changed(
        this.#governanceStore.governanceOpen({
          tenantId: tenant,
          incidentId: incident,
          impactId: impact,
          owner: actor.actor,
          updatedMs: now,
        }),
      )
      changed(
        this.#governanceStore.governanceFact({
          tenantId: tenant,
          incidentId: incident,
          revision: 1,
          actor: actor.actor,
          decision: 'detected',
          occurredMs: now,
        }),
      )
      this.notify(tenant, incident, 1, actor.actor, now)
      created++
    }
    changed(this.#governanceStore.governanceCursor({ tenantId: tenant, scannedMs: now, batchId }))
    return { created, batchId, scannedAt: now }
  }
  // Ownership changes leave the last substantive decision and the independent review requirement intact.
  private review(actor: Actor, history: Views['GovernanceFactsView'][]) {
    const { access } = this
    const { tenant } = actor
    let stage = 'detected',
      repaired = false,
      pendingRepair: string | undefined
    for (const fact of history) {
      const decision = fact.decision
      if (decision === 'assigned') continue
      stage = decision
      if (decision === 'reviewed') pendingRepair = undefined
      if (decision === 'remediated') {
        repaired = true
        pendingRepair = fact.actor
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
  private decide(actor: Actor, op: string, input: Json) {
    const { access } = this,
      { tenant } = actor
    const row = this.incident(actor, input)
    const incidentId = row.incident_id,
      now = Date.now()
    if (op === 'governance.export') {
      shape(input, 'requestId', 'incidentId')
      const exportId = Database.id(),
        body = summary(row)
      const content = access.putContent(actor, 'governance.export', body)
      changed(
        this.#governanceStore.governanceExport({
          tenantId: tenant,
          exportId,
          actor: actor.actor,
          incidentId,
          contentId: content,
          createdMs: now,
          expiresMs: now + 900000,
        }),
      )
      return { exportId, summary: body }
    }
    const revision = positive(input, 'expectedRevision')
    if (revision !== row.revision || row.state === 'resolved') throw conflict()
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
      const review = this.review(
        actor,
        this.#governanceStore.governanceFacts({ tenantId: tenant, incidentId }),
      )
      if (review.independent && decision === 'reviewed') throw Failure.forbidden()
      if (!review.allowed.includes(decision)) throw conflict()
      state = decision === 'closed' || decision === 'false_positive' ? 'resolved' : 'open'
    }
    changed(
      this.#governanceStore.governanceAdvance({
        owner: recipient,
        state,
        updatedMs: now,
        tenantId: tenant,
        incidentId,
        previousOwner: actor.actor,
        revision,
      }),
    )
    if (state !== 'resolved') this.notify(tenant, incidentId, revision + 1, recipient, now)
    changed(
      this.#governanceStore.governanceFact({
        tenantId: tenant,
        incidentId,
        revision: revision + 1,
        actor: actor.actor,
        decision,
        occurredMs: now,
      }),
    )
    changed(
      this.#governanceStore.governanceReview({
        tenantId: tenant,
        impactId: row.impact_id,
        revision: revision + 1,
        reviewer: actor.actor,
        decision,
        occurredMs: now,
      }),
    )
    return { incidentId, state, revision: revision + 1 }
  }
  private configure(actor: Actor, op: string, input: Json) {
    const { tenant } = actor
    shape(input, 'requestId', 'expectedRevision', 'enabled')
    const revision = expected(input),
      enabled = bool(input, 'enabled')
    const route = op === 'notices.route'
    const installed = this.#governanceStore.noticesRouteGet({ tenantId: tenant })
    if (!route && !installed) throw conflict()
    const current = route
      ? installed
      : this.#governanceStore.noticesConsentGet({ tenantId: tenant, actor: actor.actor })
    if ((current?.revision ?? 0) !== revision) throw conflict()
    if (route)
      changed(this.#governanceStore.noticesRoute({ tenantId: tenant, enabled: Number(enabled), revision }))
    else
      changed(
        this.#governanceStore.noticesConsent({
          tenantId: tenant,
          actor: actor.actor,
          enabled: Number(enabled),
          revision,
        }),
      )
    return { channel: 'inbox', enabled, revision: revision + 1 }
  }
  private notice(actor: Actor, key: string, sending: boolean) {
    this.access.require(actor, 'governance.inspect')
    const row = found(
      this.#governanceStore.noticesCurrent({
        tenantId: actor.tenant,
        noticeId: key,
        recipient: actor.actor,
        expiresMs: Date.now(),
      }),
    )
    if (sending && !this.#governanceStore.noticesAllowed({ tenantId: actor.tenant, actor: actor.actor }))
      throw Failure.forbidden()
    return row
  }
  private deliver(actor: Actor, op: string, input: Json) {
    shape(input, 'requestId', 'noticeId')
    const key = id(input, 'noticeId'),
      send = op === 'notices.send'
    const current = this.notice(actor, key, send)
    const now = Date.now(),
      { tenant } = actor
    if (!send) {
      this.#governanceStore.noticesSeen({
        tenantId: tenant,
        noticeId: key,
        recipient: actor.actor,
        seenMs: now,
      })
      return { incidentId: current.incident_id, revision: current.incident_rev }
    }
    const previous = this.#governanceStore.noticesReceipt({ tenantId: tenant, noticeId: key })
    if (previous) return previous
    changed(
      this.#governanceStore.noticesDelivery({
        tenantId: tenant,
        noticeId: key,
        deliveryId: Database.id(),
        deliveredMs: now,
      }),
    )
    return found(this.#governanceStore.noticesReceipt({ tenantId: tenant, noticeId: key }))
  }
}
