import type { Views } from '../core/public.ts'
import {
  requiredColumn,
  Database,
  Failure,
  asObject,
  amount,
  choice,
  bool,
  found,
  hash,
  id,
  list,
  only,
  positive,
  shape,
  string,
  text,
  type Db03Actor,
  type Json,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import { Rates, type Subjects } from './rates.ts'
import { payer } from './funding.ts'

function conflict() {
  return new Failure(409, 'BUDGET_CONFLICT')
}
function changed(count: number) {
  if (count !== 1) throw conflict()
}
function binding(
  tenant: string,
  payer: string,
  space: string | null,
  origin: string,
  purpose: string,
  max: number,
  version: number,
  rule: number,
) {
  return hash(JSON.stringify([tenant, payer, space, origin, purpose, max, version, rule]))
}

type Usage = { basisId?: string; jobId?: string; agent?: string; model?: string }
function pinned(row: Views['BudgetCallView']): Subjects {
  return {
    agent: row.scoped_agent,
    root: row.scoped_root,
    model: row.scoped_model,
    job: row.scoped_job,
    staff: row.scoped_staff,
  }
}
function bindSubjects(digest: string, subjects: Subjects) {
  const { agent, root, model, job, staff } = subjects
  return agent || root || model || job || staff
    ? hash(JSON.stringify([digest, agent, root, model, job, staff]))
    : digest
}

export class Db03Budget {
  static readonly ROUTES = {
    budget: [
      'balance',
      'mine',
      'quotaInfo',
      'quota',
      'quotaReceipt',
      'correct',
      'exception',
      'exceptionRule',
      'decide',
      'baseline',
      'baselines',
      'alerts',
      'ledger',
      'requests',
    ],
  }
  private readonly db: Database
  private readonly access: Db03Access
  private readonly rates: Rates
  private readonly now: () => number
  constructor(db: Database, access: Db03Access, now: () => number = Date.now) {
    this.now = now
    this.db = db
    this.access = access
    this.rates = new Rates(db, access)
    if (!db.enabled('budget')) return
    db.transaction(() => {
      for (const config of db.config.tenants) {
        if (!Object.hasOwn(config, 'budgetE8')) continue
        const tenant = id(config, 'tenant'),
          limit = amount(config, 'budgetE8')
        db.budget.budgetRule({ tenantId: tenant, limitE8: limit })
        db.budget.budgetInit({ tenantId: tenant })
        this.rates.install(tenant, config)
        // The deployment value pins only the installation rule.
        if (found(db.budget.budgetRuleGet({ tenantId: tenant, revision: 1 })).limit_e8 !== limit)
          throw Failure.invalid()
      }
    })
  }
  private check() {
    if (!this.db.enabled('budget') || !this.db.inTransaction()) throw Failure.unavailable()
  }
  private ledger(tenant: string) {
    const row = this.db.budget.budgetBalance({ tenantId: tenant })
    if (!row) throw new Failure(503, 'BUDGET_UNAVAILABLE')
    return row
  }
  handle(actor: Db03Actor, op: string, input: Json) {
    if (op === 'budget.correct') return this.correct(actor, input)
    if (op === 'budget.quotaReceipt')
      return this.access.command(actor, 'budget.quota', input, () => {
        throw Failure.invisible()
      })
    if (op === 'budget.quotaInfo' || op === 'budget.exceptionRule')
      return this.db.transaction(() => {
        const applicant = op === 'budget.exceptionRule'
        this.access.require(actor, applicant ? 'budget.exception' : 'budget.quota')
        shape(input)
        const row = this.ledger(actor.tenant)
        if (applicant) return { ruleRevision: row.rule_rev }
        return {
          limitE8: row.limit_e8,
          revision: row.revision,
          ruleRevision: row.rule_rev,
        }
      })
    if (['budget.exception', 'budget.decide', 'budget.baseline', 'budget.quota'].includes(op))
      return this.access.command(actor, op, input, () => this.manage(actor, op, input))
    if (
      ![
        'budget.balance',
        'budget.mine',
        'budget.alerts',
        'budget.ledger',
        'budget.baselines',
        'budget.requests',
      ].includes(op)
    )
      throw Failure.invisible()
    return this.db.transaction(() => this.read(actor, op, input))
  }
  private read(actor: Db03Actor, op: string, input: Json) {
    const { access } = this,
      { tenant } = actor
    if (op === 'budget.baselines') {
      access.require(actor, 'budget.baseline')
      return {
        items: access.history(
          input,
          (recordedMs) => this.db.budget.budgetBaselines({ tenantId: tenant, recordedMs }),
          (recordedMs) => this.db.budget.budgetBaselinesAt({ tenantId: tenant, recordedMs }),
          (row) => row.baselineId,
        ),
      }
    }
    access.require(actor, op)
    if (op === 'budget.balance') {
      shape(input)
      return this.balance(actor)
    }
    if (op === 'budget.requests') {
      const key = Object.hasOwn(input, 'exceptionId') ? id(input, 'exceptionId') : ''
      const review = Number(access.permissions(actor).has('budget.decide'))
      const pending = Object.hasOwn(input, 'pendingOnly') && bool(input, 'pendingOnly')
      if (pending && !review) throw Failure.forbidden()
      if (key) shape(input, 'exceptionId')
      const cursor = { ...input }
      delete cursor.exceptionId
      delete cursor.pendingOnly
      const filter = {
        tenantId: tenant,
        allApplicants: review,
        applicant: actor.actor,
        exceptionId: key,
        pendingOnly: Number(pending),
        expiresMs: this.now(),
      }
      return {
        items: access.history(
          cursor,
          (requestedMs) => this.db.budget.budgetRequests({ ...filter, requestedMs }),
          (requestedMs) => this.db.budget.budgetRequestsAt({ ...filter, requestedMs }),
          (row) => row.exceptionId,
        ),
      }
    }
    if (op === 'budget.alerts')
      return {
        items: access.history(
          input,
          (createdMs) => this.db.budget.budgetAlerts({ tenantId: tenant, createdMs }),
          (createdMs) => this.db.budget.budgetAlertsAt({ tenantId: tenant, createdMs }),
          (row) => row.alertId,
        ),
      }
    const mine = op === 'budget.mine'
    const correct = !mine && access.permissions(actor).has('budget.correct')
    const personal = { tenantId: tenant, producer: actor.actor }
    const key = (row: Views['BudgetLedgerView'] | Views['BudgetMineView']) => hash(tenant, row.origin_key)
    const rows = mine
      ? access.history(
          input,
          (reservedMs) => this.db.budget.budgetMine({ ...personal, reservedMs }),
          (reservedMs) => this.db.budget.budgetMineAt({ ...personal, reservedMs }),
          key,
        )
      : access.history(
          input,
          (reservedMs) => this.db.budget.budgetLedger({ tenantId: tenant, reservedMs }),
          (reservedMs) => this.db.budget.budgetLedgerAt({ tenantId: tenant, reservedMs }),
          key,
        )
    return {
      ...(mine ? { totals: found(this.db.budget.budgetMineTotals(personal)) } : {}),
      items: rows.map((row) => {
        const origin = row.origin_key
        const item: Json = {
          reference: hash(tenant, origin),
          purpose: row.purpose,
          state: row.state,
          reservedMs: row.reserved_ms,
        }
        if ('covered' in row) {
          item.covered = row.covered === 1
          if (item.covered) return item
          item.ruleRevision = row.rule_rev
        }
        item.maximumE8 = row.max_e8
        item.priceRevision = row.price_rev
        if (row.revision !== null) Object.assign(item, { revision: row.revision, actualE8: row.amount_e8 })
        if (correct && 'source' in row) {
          item.origin = origin
          if (row.source !== null && row.source !== 'original') item.receipt = row.source
          if (row.state === 'sent') {
            const missing = this.missingBill(this.call(actor, origin))
            if (missing) Object.assign(item, { revision: 0, ...missing })
          }
        }
        return item
      }),
    }
  }
  private manage(actor: Db03Actor, op: string, input: Json) {
    const { db, access } = this,
      { tenant } = actor
    const now = this.now(),
      key = Database.id()
    if (op === 'budget.baseline') {
      shape(input, 'requestId', 'purpose', 'amountE8', 'startMs', 'endMs', 'samples')
      const start = positive(input, 'startMs'),
        end = positive(input, 'endMs')
      if (end <= start || end > now) throw Failure.invalid()
      changed(
        db.budget.budgetBaseline({
          tenantId: tenant,
          baselineId: key,
          purpose: text(input, 'purpose', 128),
          amountE8: amount(input, 'amountE8'),
          startMs: start,
          endMs: end,
          samples: positive(input, 'samples'),
          operator: actor.actor,
          recordedMs: now,
        }),
      )
      return { baselineId: key }
    }
    const ledger = this.ledger(tenant)
    if (op === 'budget.quota') {
      shape(input, 'requestId', 'expectedRevision', 'limitE8')
      const revision = positive(input, 'expectedRevision')
      const limitE8 = amount(input, 'limitE8')
      if (revision !== ledger.revision || limitE8 === ledger.limit_e8) throw conflict()
      const ruleRevision = requiredColumn(found(db.budget.budgetNextRule({ tenantId: tenant })).last) + 1
      if (!Number.isSafeInteger(ruleRevision)) throw conflict()
      const threshold = found(
        db.budget.budgetThresholdGet({ tenantId: tenant, ruleRev: ledger.rule_rev }),
      ).threshold
      changed(db.budget.budgetNewQuota({ tenantId: tenant, revision: ruleRevision, limitE8 }))
      changed(db.budget.budgetThreshold({ tenantId: tenant, ruleRev: ruleRevision, threshold }))
      changed(
        db.budget.budgetSetQuota({ ruleRev: ruleRevision, tenantId: tenant, revision, spentE8: limitE8 }),
      )
      return { revision: revision + 1, ruleRevision, limitE8 }
    }
    if (op === 'budget.exception') {
      shape(input, 'requestId', 'purpose', 'amountE8', 'expiresMs', 'ruleRevision')
      const expires = positive(input, 'expiresMs')
      if (expires <= now || expires - now > 31 * 86400000) throw Failure.invalid()
      const rule = positive(input, 'ruleRevision')
      if (rule !== ledger.rule_rev) throw conflict()
      changed(
        db.budget.budgetException({
          tenantId: tenant,
          exceptionId: key,
          ruleRev: rule,
          applicant: actor.actor,
          purpose: text(input, 'purpose', 128),
          amountE8: positive(input, 'amountE8'),
          expiresMs: expires,
          requestedMs: now,
        }),
      )
      return { exceptionId: key, revision: 1, state: 'pending' }
    }
    shape(input, 'requestId', 'exceptionId', 'expectedRevision', 'decision')
    const request = id(input, 'exceptionId')
    const row = found(db.budget.budgetRequest({ tenantId: tenant, exceptionId: request }))
    const applicant = row.applicant
    if (
      access.person(tenant, actor.actor) === access.person(tenant, applicant) ||
      !access.eligible(tenant, applicant, 'budget.exception')
    )
      throw Failure.forbidden()
    if (row.rule_rev !== ledger.rule_rev) throw conflict()
    const revision = positive(input, 'expectedRevision'),
      decision = choice(input, 'decision', 'approved', 'rejected')
    changed(
      db.budget.budgetDecide({
        reviewer: actor.actor,
        state: decision,
        tenantId: tenant,
        exceptionId: request,
        revision,
        expiresMs: now,
      }),
    )
    return { exceptionId: request, revision: revision + 1, state: decision }
  }
  available(actor: Db03Actor) {
    this.check()
    const row = this.ledger(actor.tenant)
    return Math.max(0, row.limit_e8 - row.held_e8 - row.spent_e8)
  }
  balance(actor: Db03Actor): Json {
    if (!this.db.enabled('budget')) throw Failure.unavailable()
    const row = this.ledger(actor.tenant)
    return {
      limitE8: row.limit_e8,
      heldE8: row.held_e8,
      spentE8: row.spent_e8,
      currency: row.currency,
      revision: row.revision,
      ruleRevision: row.rule_rev,
    }
  }
  private subjects(tenant: string, usage: Usage, basis?: Views['GrantGetView']): Subjects {
    const agent = basis?.agent_id ?? usage.agent ?? null
    let root = null,
      staff = null
    if (usage.jobId) {
      const job = found(this.db.jobs.jobGet({ tenantId: tenant, jobId: usage.jobId }))
      root = job.agent_id
      if (job.channel === 'staff') {
        const selected = found(
          this.db.staff.staffSelected({
            tenantId: tenant,
            jobId: usage.jobId,
            spaceId: requiredColumn(job.space_id),
          }),
        )
        staff = selected.staff_id
      }
    }
    return { agent, root, model: usage.model ?? null, job: usage.jobId ?? null, staff }
  }
  reserveModel(
    actor: Db03Actor,
    origin: string,
    purpose: string,
    tokens: number,
    rateE8: number,
    usage: Usage = {},
  ) {
    if (!Number.isSafeInteger(tokens) || tokens < 1 || !Number.isSafeInteger(rateE8) || rateE8 < 0)
      throw Failure.invalid()
    this.reserve(actor, origin, 'model.' + purpose, tokens * rateE8, usage, rateE8)
  }
  reserve(
    producer: Db03Actor,
    origin: string,
    purpose: string,
    maxE8: number,
    usage: Usage = {},
    tokenRate?: number,
  ) {
    this.check()
    const { db, rates } = this,
      { tenant } = producer
    db.requireRecovery()
    const { basisId } = usage
    const basis =
      basisId === undefined ? undefined : found(db.release.grantGet({ tenantId: tenant, basisId }))
    const subjects = this.subjects(tenant, usage, basis)
    const actor = payer(db, this.access, producer, basis, this.now())
    text({ origin }, 'origin', 256)
    text({ purpose }, 'purpose', 128)
    amount({ maxE8 }, 'maxE8')
    const previous = db.budget.budgetCall({ tenantId: tenant, originKey: origin })
    if (previous) {
      this.owned(producer, origin)
      if (
        JSON.stringify(subjects) !== JSON.stringify(pinned(previous)) ||
        basisId !== this.funding(previous)?.basis_id ||
        actor.actor !== previous.payer ||
        actor.space !== previous.space_id ||
        purpose !== previous.purpose ||
        maxE8 !== previous.max_e8 ||
        previous.state !== 'held'
      )
        throw conflict()
      if (
        tokenRate !== undefined &&
        rates.quote(actor, origin, purpose, maxE8, this.now(), tokenRate) !== previous.price_rev
      )
        throw conflict()
      return
    }
    const ledger = this.ledger(tenant),
      now = this.now()
    const version = rates.quote(actor, origin, purpose, maxE8, now, tokenRate)
    const cap = rates.cap(actor, purpose, origin, maxE8, ledger, now, false, subjects)
    if (
      db.budget.budgetReserve({
        heldE8: maxE8,
        tenantId: tenant,
        revision: ledger.revision,
        spentE8: cap,
        maxE8,
      }) !== 1
    )
      throw new Failure(429, 'BUDGET_EXCEEDED')
    const revision = ledger.rule_rev
    let digest = binding(tenant, actor.actor, actor.space, origin, purpose, maxE8, version, revision)
    if (basis)
      digest = hash(JSON.stringify([digest, producer.actor, producer.space, basisId, basis.revision]))
    digest = bindSubjects(digest, subjects)
    const group =
      purpose.includes('trial') || purpose.includes('probe') || purpose === 'model.quality' ? 'test' : 'run'
    const deadline = purpose.startsWith('model.') ? now + 60000 : Number.MAX_SAFE_INTEGER
    changed(
      db.budget.budgetHoldCall({
        tenantId: tenant,
        originKey: origin,
        originRef: hash(tenant, origin),
        purpose,
        producer: producer.actor,
        payer: actor.actor,
        spaceId: actor.space,
        priceRev: version,
        ruleRev: revision,
        maxE8,
        reservedMs: now,
        requestDigest: digest,
        sendDeadline: deadline,
        purposeGroup: group,
        scopedAgent: subjects.agent,
        scopedRoot: subjects.root,
        scopedModel: subjects.model,
        scopedJob: subjects.job,
        scopedStaff: subjects.staff,
      }),
    )
    if (basis)
      changed(
        db.release.grantFund({
          tenantId: tenant,
          originKey: origin,
          basisId: basis.basis_id,
          basisRevision: basis.revision,
          producerSpace: producer.space,
        }),
      )
    changed(db.budget.budgetHold({ tenantId: tenant, originKey: origin, amountE8: maxE8 }))
  }
  sent(producer: Db03Actor, origin: string) {
    this.check()
    this.db.requireRecovery()
    const row = this.owned(producer, origin),
      now = this.now()
    const pin = this.funding(row)
    const basis = pin
      ? found(this.db.release.grantGet({ tenantId: producer.tenant, basisId: pin.basis_id }))
      : undefined
    if (pin && basis?.revision !== pin.basis_revision) throw conflict()
    const actor = payer(this.db, this.access, producer, basis, now)
    if (actor.actor !== row.payer || actor.space !== row.space_id) throw conflict()
    if (
      requiredColumn(row.send_deadline) <= now ||
      row.state !== 'held' ||
      this.rates.quote(actor, origin, row.purpose, row.max_e8, now) !== row.price_rev
    )
      throw conflict()
    this.rates.cap(actor, row.purpose, origin, row.max_e8, this.ledger(actor.tenant), now, true, pinned(row))
    changed(this.db.budget.budgetSent({ sentMs: now, tenantId: actor.tenant, originKey: origin }))
  }
  private funding(row: Views['BudgetCallView']) {
    return this.db.enabled('release')
      ? this.db.release.grantFunding({ tenantId: row.tenant_id, originKey: row.origin_key })
      : undefined
  }
  private producerSpace(row: Views['BudgetCallView']) {
    const pin = this.funding(row)
    return pin ? pin.producer_space : row.space_id
  }
  private call(actor: Db03Actor, origin: string) {
    this.check()
    const row = found(this.db.budget.budgetCall({ tenantId: actor.tenant, originKey: origin }))
    let digest = binding(
      actor.tenant,
      row.payer,
      row.space_id === null ? null : row.space_id,
      origin,
      row.purpose,
      row.max_e8,
      row.price_rev,
      row.rule_rev,
    )
    const pin = this.funding(row)
    if (pin)
      digest = hash(
        JSON.stringify([digest, row.producer, pin.producer_space, pin.basis_id, pin.basis_revision]),
      )
    else if (row.producer !== row.payer) throw Failure.forbidden()
    if (bindSubjects(digest, pinned(row)) !== row.request_digest) throw Failure.forbidden()
    return row
  }
  private owned(actor: Db03Actor, origin: string) {
    const row = this.call(actor, origin)
    if (actor.actor !== row.producer || actor.space !== this.producerSpace(row)) throw Failure.forbidden()
    return row
  }
  releaseUnsent(actor: Db03Actor, origin: string) {
    const row = this.owned(actor, origin)
    if (row.state === 'released') return
    changed(
      this.db.budget.budgetFinish({
        state: 'released',
        tenantId: actor.tenant,
        originKey: origin,
        previousState: 'held',
      }),
    )
    this.close(actor.tenant, origin, row.max_e8, 0)
  }
  private close(tenant: string, origin: string, held: number, spent: number) {
    changed(this.db.budget.budgetClear({ tenantId: tenant, originKey: origin, amountE8: held }))
    changed(
      this.db.budget.budgetPost({
        heldE8: held,
        spentE8: spent,
        tenantId: tenant,
        previousHeldE8: held,
        previousSpentE8: spent,
      }),
    )
  }
  settle(actor: Db03Actor, origin: string, actualE8: number) {
    const { db } = this,
      { tenant } = actor
    const row = this.owned(actor, origin)
    amount({ actualE8 }, 'actualE8')
    if (row.state === 'settled') {
      const previous = db.budget.budgetPrevious({ tenantId: tenant, originKey: origin, source: 'original' })
      if (!previous || actualE8 !== previous.amount_e8) throw conflict()
      return
    }
    this.recordCharge(actor, row, origin, 'original', actualE8)
  }
  private recordCharge(
    actor: Db03Actor,
    row: Views['BudgetCallView'],
    origin: string,
    receipt: string,
    actualE8: number,
  ) {
    const { db } = this,
      { tenant } = actor
    changed(
      db.budget.budgetFinish({
        state: 'settled',
        tenantId: tenant,
        originKey: origin,
        previousState: 'sent',
      }),
    )
    changed(
      db.budget.budgetReport({
        tenantId: tenant,
        originKey: origin,
        revision: 1,
        source: receipt,
        amountE8: actualE8,
        receivedMs: this.now(),
      }),
    )
    changed(db.budget.budgetSettle({ tenantId: tenant, originKey: origin }))
    this.append(row, 1, actualE8, actualE8)
    if (actualE8 > row.max_e8) this.rates.alert(actor, origin, row.rule_rev, 'overrun')
    changed(
      db.budget.budgetInvoice({
        tenantId: tenant,
        originKey: origin,
        reportRev: 1,
        operator: actor.actor,
        deltaE8: actualE8,
      }),
    )
    this.close(tenant, origin, row.max_e8, actualE8)
    if (!Number.isSafeInteger(this.ledger(tenant).spent_e8)) throw Failure.invalid()
  }
  private append(row: Views['BudgetCallView'], revision: number, amount: number, delta: number) {
    const tenant = row.tenant_id,
      origin = row.origin_key
    changed(
      this.db.budget.budgetMetric({
        tenantId: tenant,
        originKey: origin,
        reportRev: revision,
        quantity: amount,
      }),
    )
    changed(
      this.db.budget.budgetItem({
        tenantId: tenant,
        originKey: origin,
        reportRev: revision,
        payer: row.payer,
        priceRev: row.price_rev,
        ruleRev: row.rule_rev,
        deltaE8: delta,
      }),
    )
  }
  correct(actor: Db03Actor, input: Json) {
    return this.access.command(actor, 'budget.correct', input, () => {
      if (!Object.hasOwn(input, 'items')) {
        const line = { ...input }
        delete line.requestId
        return { revision: amount(line, 'expectedRevision') + 1, deltaE8: this.amend(actor, line) }
      }
      shape(input, 'requestId', 'items')
      const items = list(input, 'items', 500)
      if (!items.length) throw Failure.invalid()
      const origins = new Set<string>()
      let delta = 0n
      for (const value of items) {
        const line = asObject(value)
        const origin = string(line, 'origin')
        if (origins.has(origin)) throw conflict()
        origins.add(origin)
        delta += BigInt(this.amend(actor, line))
      }
      if (!Number.isSafeInteger(Number(delta))) throw Failure.invalid()
      return { count: items.length, deltaE8: Number(delta) }
    })
  }
  private missingBill(row: Views['BudgetCallView']) {
    if (row.state !== 'sent') return
    const { db } = this
    const tenant = row.tenant_id,
      origin = row.origin_key,
      purpose = row.purpose,
      producer = row.producer,
      max = row.max_e8
    let bill
    if (purpose.startsWith('model.') && db.enabled('model')) {
      const d = db.model.modelDelivery({ tenantId: tenant, origin })
      if (
        !d ||
        d.actor !== producer ||
        purpose !== 'model.' + d.purpose ||
        d.state !== 'unknown' ||
        d.tokens !== null
      )
        return
      const model = found(
        db.model.modelVersion({ tenantId: tenant, modelId: d.model_id, modelVer: d.model_ver }),
      )
      const limit = model.context_limit
      if (limit <= 0 || max % limit !== 0) return
      bill = { unit: 'token', unitE8: max / limit }
    } else if (purpose.startsWith('knowledge.') && db.enabled('knowledge')) {
      const d = db.knowledge.kbRead({
        tenantId: tenant,
        useId: origin,
        actor: producer,
        spaceId: requiredColumn(this.producerSpace(row)),
      })
      if (!d || purpose !== d.action || !['unknown', 'mismatch'].includes(d.state)) return
      bill = { unit: 'request', unitE8: max }
    } else return
    const price = found(db.budget.budgetRateGet({ tenantId: tenant, purpose, revision: row.price_rev }))
    if (price.source_ref === null) return this.access.rehearsal() ? bill : undefined
    return bill.unit === price.unit && bill.unitE8 === price.rate_e8 ? bill : undefined
  }
  private amend(actor: Db03Actor, input: Json) {
    const { db } = this
    const { tenant } = actor
    const origin = string(input, 'origin'),
      receipt = id(input, 'receipt')
    const revision = amount(input, 'expectedRevision'),
      actual = amount(input, 'actualE8')
    const row = this.call(actor, origin)
    if (revision === 0) {
      shape(input, 'origin', 'expectedRevision', 'receipt', 'priceRevision', 'quantity', 'actualE8')
      const bill = this.missingBill(row),
        quantity = amount(input, 'quantity')
      if (
        !bill ||
        receipt === 'original' ||
        positive(input, 'priceRevision') !== row.price_rev ||
        (bill.unit === 'request' && quantity > 1) ||
        bill.unitE8 * quantity !== actual
      )
        throw conflict()
      this.recordCharge(actor, row, origin, receipt, actual)
      changed(db.budget.budgetQuantity({ tenantId: tenant, originKey: origin, quantity, unit: bill.unit }))
      return actual
    }
    only(input, 'origin', 'expectedRevision', 'receipt', 'previousReceipt', 'actualE8')
    const previous = Object.hasOwn(input, 'previousReceipt') ? id(input, 'previousReceipt') : 'original'
    const prior = db.budget.budgetPrevious({ tenantId: tenant, originKey: origin, source: previous })
    if (
      receipt === 'original' ||
      row.state !== 'settled' ||
      revision !== row.revision ||
      !prior ||
      prior.revision !== revision ||
      db.budget.budgetPrevious({ tenantId: tenant, originKey: origin, source: receipt })
    )
      throw conflict()
    const delta = actual - requiredColumn(row.amount_e8)
    changed(
      db.budget.budgetReport({
        tenantId: tenant,
        originKey: origin,
        revision: revision + 1,
        source: receipt,
        amountE8: actual,
        receivedMs: this.now(),
      }),
    )
    changed(
      db.budget.budgetInvoice({
        tenantId: tenant,
        originKey: origin,
        reportRev: revision + 1,
        operator: actor.actor,
        deltaE8: delta,
      }),
    )
    changed(
      db.budget.budgetCorrect({
        reportRev: revision + 1,
        tenantId: tenant,
        originKey: origin,
        previousReportRev: revision,
      }),
    )
    this.append(row, revision + 1, actual, delta)
    if (actual > row.max_e8) this.rates.alert(actor, origin, row.rule_rev, 'overrun')
    changed(
      db.budget.budgetPost({
        heldE8: 0,
        spentE8: delta,
        tenantId: tenant,
        previousHeldE8: 0,
        previousSpentE8: delta,
      }),
    )
    if (!Number.isSafeInteger(this.ledger(tenant).spent_e8)) throw Failure.invalid()
    return delta
  }
}
