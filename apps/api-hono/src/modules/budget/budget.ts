import {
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
  type Row,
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
function pinned(row: Row): Subjects {
  const field = (key: string) => (row.fields[key] === null ? null : row.text(key))
  return {
    agent: field('scoped_agent'),
    root: field('scoped_root'),
    model: field('scoped_model'),
    job: field('scoped_job'),
    staff: field('scoped_staff'),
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
        db.update('budget.rule', tenant, limit)
        db.update('budget.init', tenant)
        this.rates.install(tenant, config)
        // The deployment value pins only the installation rule.
        if (found(db.one('budget.ruleGet', tenant, 1)).number('limit_e8') !== limit) throw Failure.invalid()
      }
    })
  }
  private check() {
    if (!this.db.enabled('budget') || !this.db.inTransaction()) throw Failure.unavailable()
  }
  private ledger(tenant: string) {
    const row = this.db.one('budget.balance', tenant)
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
        if (applicant) return { ruleRevision: row.number('rule_rev') }
        return {
          limitE8: row.number('limit_e8'),
          revision: row.number('revision'),
          ruleRevision: row.number('rule_rev'),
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
      return { items: access.history(op, tenant, input, (r) => r.text('baselineId')).map((r) => r.fields) }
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
      return {
        items: access
          .history(
            op,
            tenant,
            cursor,
            (r) => r.text('exceptionId'),
            review,
            actor.actor,
            key,
            key,
            Number(pending),
            this.now(),
            actor.actor,
          )
          .map((r) => r.fields),
      }
    }
    if (op === 'budget.alerts')
      return {
        items: access
          .history('budget.alerts', tenant, input, (row) => row.text('alertId'))
          .map((row) => row.fields),
      }
    const mine = op === 'budget.mine'
    const correct = !mine && access.permissions(actor).has('budget.correct')
    return {
      ...(mine ? { totals: found(this.db.one('budget.mineTotals', tenant, actor.actor)).fields } : {}),
      items: access
        .history(
          mine ? 'budget.mine' : 'budget.ledger',
          tenant,
          input,
          (row) => hash(tenant, row.text('origin_key')),
          ...(mine ? [actor.actor] : []),
        )
        .map((row) => {
          const origin = row.text('origin_key')
          const item: Json = {
            reference: hash(tenant, origin),
            purpose: row.text('purpose'),
            state: row.text('state'),
            reservedMs: row.number('reserved_ms'),
          }
          if (mine) {
            item.covered = row.number('covered') === 1
            if (item.covered) return item
            item.ruleRevision = row.number('rule_rev')
          }
          item.maximumE8 = row.number('max_e8')
          item.priceRevision = row.number('price_rev')
          if (row.fields.revision !== null)
            Object.assign(item, { revision: row.number('revision'), actualE8: row.number('amount_e8') })
          if (correct) {
            item.origin = origin
            if (row.fields.source !== null && row.fields.source !== 'original')
              item.receipt = row.text('source')
            if (row.text('state') === 'sent') {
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
        db.update(
          'budget.baseline',
          tenant,
          key,
          text(input, 'purpose', 128),
          amount(input, 'amountE8'),
          start,
          end,
          positive(input, 'samples'),
          actor.actor,
          now,
        ),
      )
      return { baselineId: key }
    }
    const ledger = this.ledger(tenant)
    if (op === 'budget.quota') {
      shape(input, 'requestId', 'expectedRevision', 'limitE8')
      const revision = positive(input, 'expectedRevision')
      const limitE8 = amount(input, 'limitE8')
      if (revision !== ledger.number('revision') || limitE8 === ledger.number('limit_e8')) throw conflict()
      const ruleRevision = found(db.one('budget.nextRule', tenant)).number('last') + 1
      if (!Number.isSafeInteger(ruleRevision)) throw conflict()
      const threshold = found(db.one('budget.thresholdGet', tenant, ledger.number('rule_rev'))).number(
        'threshold',
      )
      changed(db.update('budget.newQuota', tenant, ruleRevision, limitE8))
      changed(db.update('budget.threshold', tenant, ruleRevision, threshold))
      changed(db.update('budget.setQuota', ruleRevision, tenant, revision, limitE8))
      return { revision: revision + 1, ruleRevision, limitE8 }
    }
    if (op === 'budget.exception') {
      shape(input, 'requestId', 'purpose', 'amountE8', 'expiresMs', 'ruleRevision')
      const expires = positive(input, 'expiresMs')
      if (expires <= now || expires - now > 31 * 86400000) throw Failure.invalid()
      const rule = positive(input, 'ruleRevision')
      if (rule !== ledger.number('rule_rev')) throw conflict()
      changed(
        db.update(
          'budget.exception',
          tenant,
          key,
          rule,
          actor.actor,
          text(input, 'purpose', 128),
          positive(input, 'amountE8'),
          expires,
          now,
        ),
      )
      return { exceptionId: key, revision: 1, state: 'pending' }
    }
    shape(input, 'requestId', 'exceptionId', 'expectedRevision', 'decision')
    const request = id(input, 'exceptionId')
    const row = found(db.one('budget.request', tenant, request))
    const applicant = row.text('applicant')
    if (
      access.person(tenant, actor.actor) === access.person(tenant, applicant) ||
      !access.eligible(tenant, applicant, 'budget.exception')
    )
      throw Failure.forbidden()
    if (row.number('rule_rev') !== ledger.number('rule_rev')) throw conflict()
    const revision = positive(input, 'expectedRevision'),
      decision = choice(input, 'decision', 'approved', 'rejected')
    changed(db.update('budget.decide', actor.actor, decision, tenant, request, revision, now))
    return { exceptionId: request, revision: revision + 1, state: decision }
  }
  balance(actor: Db03Actor): Json {
    if (!this.db.enabled('budget')) throw Failure.unavailable()
    const row = this.ledger(actor.tenant)
    return {
      limitE8: row.number('limit_e8'),
      heldE8: row.number('held_e8'),
      spentE8: row.number('spent_e8'),
      currency: row.text('currency'),
      revision: row.number('revision'),
      ruleRevision: row.number('rule_rev'),
    }
  }
  private subjects(tenant: string, usage: Usage, basis?: Row): Subjects {
    const agent = basis?.text('agent_id') ?? usage.agent ?? null
    let root = null,
      staff = null
    if (usage.jobId) {
      const job = found(this.db.one('job.get', tenant, usage.jobId))
      root = job.text('agent_id')
      if (job.text('channel') === 'staff') {
        const selected = found(this.db.one('staff.selected', tenant, usage.jobId, job.text('space_id')))
        staff = selected.text('staff_id')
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
    const basis = basisId === undefined ? undefined : found(db.one('grant.get', tenant, basisId))
    const subjects = this.subjects(tenant, usage, basis)
    const actor = payer(db, this.access, producer, basis, this.now())
    text({ origin }, 'origin', 256)
    text({ purpose }, 'purpose', 128)
    amount({ maxE8 }, 'maxE8')
    const previous = db.one('budget.call', tenant, origin)
    if (previous) {
      this.owned(producer, origin)
      if (
        JSON.stringify(subjects) !== JSON.stringify(pinned(previous)) ||
        basisId !== this.funding(previous)?.text('basis_id') ||
        actor.actor !== previous.text('payer') ||
        actor.space !== previous.fields.space_id ||
        purpose !== previous.text('purpose') ||
        maxE8 !== previous.number('max_e8') ||
        previous.text('state') !== 'held'
      )
        throw conflict()
      if (
        tokenRate !== undefined &&
        rates.quote(actor, origin, purpose, maxE8, this.now(), tokenRate) !== previous.number('price_rev')
      )
        throw conflict()
      return
    }
    const ledger = this.ledger(tenant),
      now = this.now()
    const version = rates.quote(actor, origin, purpose, maxE8, now, tokenRate)
    const cap = rates.cap(actor, purpose, origin, maxE8, ledger, now, false, subjects)
    if (db.update('budget.reserve', maxE8, tenant, ledger.number('revision'), cap, maxE8) !== 1)
      throw new Failure(429, 'BUDGET_EXCEEDED')
    const revision = ledger.number('rule_rev')
    let digest = binding(tenant, actor.actor, actor.space, origin, purpose, maxE8, version, revision)
    if (basis)
      digest = hash(
        JSON.stringify([digest, producer.actor, producer.space, basisId, basis.number('revision')]),
      )
    digest = bindSubjects(digest, subjects)
    const group =
      purpose.includes('trial') || purpose.includes('probe') || purpose === 'model.quality' ? 'test' : 'run'
    const deadline = purpose.startsWith('model.') ? now + 60000 : Number.MAX_SAFE_INTEGER
    changed(
      db.update(
        'budget.holdCall',
        tenant,
        origin,
        purpose,
        producer.actor,
        actor.actor,
        actor.space,
        version,
        revision,
        maxE8,
        now,
        digest,
        deadline,
        group,
        subjects.agent,
        subjects.root,
        subjects.model,
        subjects.job,
        subjects.staff,
      ),
    )
    if (basis)
      changed(
        db.update(
          'grant.fund',
          tenant,
          origin,
          basis.text('basis_id'),
          basis.number('revision'),
          producer.space,
        ),
      )
    changed(db.update('budget.hold', tenant, origin, maxE8))
  }
  sent(producer: Db03Actor, origin: string) {
    this.check()
    this.db.requireRecovery()
    const row = this.owned(producer, origin),
      now = this.now()
    const pin = this.funding(row)
    const basis = pin ? found(this.db.one('grant.get', producer.tenant, pin.text('basis_id'))) : undefined
    if (pin && basis?.number('revision') !== pin.number('basis_revision')) throw conflict()
    const actor = payer(this.db, this.access, producer, basis, now)
    if (actor.actor !== row.text('payer') || actor.space !== row.fields.space_id) throw conflict()
    if (
      row.number('send_deadline') <= now ||
      row.text('state') !== 'held' ||
      this.rates.quote(actor, origin, row.text('purpose'), row.number('max_e8'), now) !==
        row.number('price_rev')
    )
      throw conflict()
    this.rates.cap(
      actor,
      row.text('purpose'),
      origin,
      row.number('max_e8'),
      this.ledger(actor.tenant),
      now,
      true,
      pinned(row),
    )
    changed(this.db.update('budget.sent', now, actor.tenant, origin))
  }
  private funding(row: Row) {
    return this.db.enabled('release')
      ? this.db.one('grant.funding', row.text('tenant_id'), row.text('origin_key'))
      : undefined
  }
  private producerSpace(row: Row) {
    const pin = this.funding(row)
    return pin ? pin.fields.producer_space : row.fields.space_id
  }
  private call(actor: Db03Actor, origin: string) {
    this.check()
    const row = found(this.db.one('budget.call', actor.tenant, origin))
    let digest = binding(
      actor.tenant,
      row.text('payer'),
      row.fields.space_id === null ? null : row.text('space_id'),
      origin,
      row.text('purpose'),
      row.number('max_e8'),
      row.number('price_rev'),
      row.number('rule_rev'),
    )
    const pin = this.funding(row)
    if (pin)
      digest = hash(
        JSON.stringify([
          digest,
          row.text('producer'),
          pin.fields.producer_space,
          pin.text('basis_id'),
          pin.number('basis_revision'),
        ]),
      )
    else if (row.text('producer') !== row.text('payer')) throw Failure.forbidden()
    if (bindSubjects(digest, pinned(row)) !== row.text('request_digest')) throw Failure.forbidden()
    return row
  }
  private owned(actor: Db03Actor, origin: string) {
    const row = this.call(actor, origin)
    if (actor.actor !== row.text('producer') || actor.space !== this.producerSpace(row))
      throw Failure.forbidden()
    return row
  }
  releaseUnsent(actor: Db03Actor, origin: string) {
    const row = this.owned(actor, origin)
    if (row.text('state') === 'released') return
    changed(this.db.update('budget.finish', 'released', actor.tenant, origin, 'held'))
    this.close(actor.tenant, origin, row.number('max_e8'), 0)
  }
  private close(tenant: string, origin: string, held: number, spent: number) {
    changed(this.db.update('budget.clear', tenant, origin, held))
    changed(this.db.update('budget.post', held, spent, tenant, held, spent))
  }
  settle(actor: Db03Actor, origin: string, actualE8: number) {
    const { db } = this,
      { tenant } = actor
    const row = this.owned(actor, origin)
    amount({ actualE8 }, 'actualE8')
    if (row.text('state') === 'settled') {
      const previous = db.one('budget.previous', tenant, origin, 'original')
      if (!previous || actualE8 !== previous.number('amount_e8')) throw conflict()
      return
    }
    this.recordCharge(actor, row, origin, 'original', actualE8)
  }
  private recordCharge(actor: Db03Actor, row: Row, origin: string, receipt: string, actualE8: number) {
    const { db } = this,
      { tenant } = actor
    changed(db.update('budget.finish', 'settled', tenant, origin, 'sent'))
    changed(db.update('budget.report', tenant, origin, 1, receipt, actualE8, this.now()))
    changed(db.update('budget.settle', tenant, origin))
    this.append(row, 1, actualE8, actualE8)
    if (actualE8 > row.number('max_e8')) this.rates.alert(actor, origin, row.number('rule_rev'), 'overrun')
    changed(db.update('budget.invoice', tenant, origin, 1, actor.actor, actualE8))
    this.close(tenant, origin, row.number('max_e8'), actualE8)
    if (!Number.isSafeInteger(this.ledger(tenant).number('spent_e8'))) throw Failure.invalid()
  }
  private append(row: Row, revision: number, amount: number, delta: number) {
    const tenant = row.text('tenant_id'),
      origin = row.text('origin_key')
    changed(this.db.update('budget.metric', tenant, origin, revision, amount))
    changed(
      this.db.update(
        'budget.item',
        tenant,
        origin,
        revision,
        row.text('payer'),
        row.number('price_rev'),
        row.number('rule_rev'),
        delta,
      ),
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
  private missingBill(row: Row) {
    if (row.text('state') !== 'sent') return
    const { db } = this
    const tenant = row.text('tenant_id'),
      origin = row.text('origin_key'),
      purpose = row.text('purpose'),
      producer = row.text('producer'),
      max = row.number('max_e8')
    let bill
    if (purpose.startsWith('model.') && db.enabled('model')) {
      const d = db.one('model.delivery', tenant, origin)
      if (
        !d ||
        d.text('actor') !== producer ||
        purpose !== 'model.' + d.text('purpose') ||
        d.text('state') !== 'unknown' ||
        d.fields.tokens !== null
      )
        return
      const model = found(db.one('model.version', tenant, d.text('model_id'), d.number('model_ver')))
      const limit = model.number('context_limit')
      if (limit <= 0 || max % limit !== 0) return
      bill = { unit: 'token', unitE8: max / limit }
    } else if (purpose.startsWith('knowledge.') && db.enabled('knowledge')) {
      const d = db.one('kb.read', tenant, origin, producer, this.producerSpace(row))
      if (!d || purpose !== d.text('action') || !['unknown', 'mismatch'].includes(d.text('state'))) return
      bill = { unit: 'request', unitE8: max }
    } else return
    const price = found(db.one('budget.rateGet', tenant, purpose, row.number('price_rev')))
    if (price.fields.source_ref === null) return this.access.rehearsal() ? bill : undefined
    if (bill.unit === price.text('unit') && bill.unitE8 === price.number('rate_e8')) return bill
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
        positive(input, 'priceRevision') !== row.number('price_rev') ||
        (bill.unit === 'request' && quantity > 1) ||
        bill.unitE8 * quantity !== actual
      )
        throw conflict()
      this.recordCharge(actor, row, origin, receipt, actual)
      changed(db.update('budget.quantity', tenant, origin, quantity, bill.unit))
      return actual
    }
    only(input, 'origin', 'expectedRevision', 'receipt', 'previousReceipt', 'actualE8')
    const previous = Object.hasOwn(input, 'previousReceipt') ? id(input, 'previousReceipt') : 'original'
    const prior = db.one('budget.previous', tenant, origin, previous)
    if (
      receipt === 'original' ||
      row.text('state') !== 'settled' ||
      revision !== row.number('revision') ||
      !prior ||
      prior.number('revision') !== revision ||
      db.one('budget.previous', tenant, origin, receipt)
    )
      throw conflict()
    const delta = actual - row.number('amount_e8')
    changed(db.update('budget.report', tenant, origin, revision + 1, receipt, actual, this.now()))
    changed(db.update('budget.invoice', tenant, origin, revision + 1, actor.actor, delta))
    changed(db.update('budget.correct', revision + 1, tenant, origin, revision))
    this.append(row, revision + 1, actual, delta)
    if (actual > row.number('max_e8')) this.rates.alert(actor, origin, row.number('rule_rev'), 'overrun')
    changed(db.update('budget.post', 0, delta, tenant, 0, delta))
    if (!Number.isSafeInteger(this.ledger(tenant).number('spent_e8'))) throw Failure.invalid()
    return delta
  }
}
