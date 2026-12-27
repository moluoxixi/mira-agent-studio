import {
  Database,
  Failure,
  amount,
  changed,
  digest,
  hash,
  found,
  id,
  positive,
  string,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import { wireDigest } from './gateway.ts'
import {
  ENVELOPE,
  INPUT,
  OUTPUT,
  READ,
  RECEIPT,
  SESSION,
  expect,
  optional,
  stateFor,
  writing,
  type Ledger,
  type Outcome,
} from './ledger.ts'

export type Plan = { call: string; permit: string; revision: number; probe: boolean; payload: string }

export function price(ledger: Ledger, a: Db03Actor, item: Row) {
  const tenant = ledger.access.config.tenants.find((t) => t.tenant === a.tenant)
  const prices = tenant?.enterprisePricesE8
  const value = prices && typeof prices === 'object' ? (prices as Json)[item.text('tool')] : undefined
  if (value === undefined && ledger.access.rehearsal()) return 1
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Failure(503, 'PRICE_UNAVAILABLE')
  return value
}

export function reserve(
  ledger: Ledger,
  a: Db03Actor,
  item: Row,
  probe: boolean,
  command: string,
  request: string,
): Plan {
  const { db, access, budget, endpoint } = ledger
  const call = item.text('call_id'),
    permit = Database.id()
  const revision = item.number('revision') + 1,
    now = Date.now(),
    expires = Math.floor((now + 45_000) / 1000)
  const interaction = probe ? null : optional(item, 'interaction_id')
  const args = access.content(a, INPUT, item.text('input_ref'))
  const tool = item.text('tool'),
    action = item.text('action')
  expect(hash(tool, digest(args)) === item.text('input_digest'))
  const site = optional(item, 'site_request_id')
  const data: Json = {
    ...endpoint.context(a),
    mode: 'user',
    tool,
    action,
    chain: site ? 'site' : item.text('job_id'),
    execution: site ?? item.text('job_id'),
    step: item.text('step_id'),
    attempt: 1,
    occurrence: item.number('ordinal'),
    callId: call,
    permitId: permit,
    expiresAt: expires,
    intentRef: writing(action) ? item.text('intent_ref') : call,
    intentRevision: item.number('intent_revision'),
    intentExpires: Math.floor(item.number('intent_expires_ms') / 1000),
  }
  if (a.sessionId.startsWith('staff:')) {
    const assignment = ledger.duty(a, item)
    Object.assign(data, {
      mode: assignment.mode,
      chain: assignment.id,
      execution: assignment.id,
      session: assignment.basis,
    })
  }
  data.args = args
  if (interaction)
    data.ref = {
      interactionId: interaction,
      interactionRevision: item.number('interaction_round'),
      stateRevision: item.number('interaction_revision') + 1,
      command: permit,
    }
  else if (!probe && item.number('intent_revision') > 0) data.renew = true
  const payload = JSON.stringify(data)
  changed(db.update('enterprise.send', now, a.tenant, call, item.number('revision'), item.text('state')))
  const cost = probe ? 0 : price(ledger, a, item)
  changed(
    db.update(
      'enterprise.permit',
      a.tenant,
      permit,
      call,
      revision,
      wireDigest(payload),
      access.putContent(a, SESSION, { session: a.sessionId }),
      interaction ?? '',
      probe ? 1 : 0,
      expires * 1000,
      cost,
      access.putContent(a, ENVELOPE, { payload }),
      request,
      command,
      now,
    ),
  )
  if (!probe) {
    const basis =
      site || !db.enabled('jobs')
        ? undefined
        : found(db.one('job.get', a.tenant, item.text('job_id'))).text('basis_id')
    budget.reserve(
      a,
      'enterprise/' + permit,
      'enterprise.' + tool,
      cost,
      basis ? { basisId: basis, jobId: item.text('job_id') } : undefined,
    )
    budget.sent(a, 'enterprise/' + permit)
  }
  return { call, permit, revision, probe, payload }
}

export function envelope(ledger: Ledger, a: Db03Actor, item: Row, ticket: Row): Plan {
  expect(item.number('revision') === ticket.number('call_revision'))
  const payload = string(ledger.access.content(a, ENVELOPE, ticket.text('envelope_ref')), 'payload')
  if (wireDigest(payload) !== ticket.text('request_hash')) throw Failure.unavailable()
  return {
    call: item.text('call_id'),
    permit: ticket.text('outbox_id'),
    revision: item.number('revision'),
    probe: false,
    payload,
  }
}

function projection(input: Json, fields: string[]) {
  return Object.fromEntries(fields.filter((key) => Object.hasOwn(input, key)).map((key) => [key, input[key]]))
}

function stock(ledger: Ledger, a: Db03Actor, item: Row, answer: Json) {
  const args = ledger.access.content(a, INPUT, item.text('input_ref'))
  if (args.sku !== answer.sku || !Number.isSafeInteger(answer.available) || typeof answer.unit !== 'string')
    throw Failure.malformed()
  const fields =
    item.text('tool') === 'stock_availability'
      ? ['sku', 'available', 'unit']
      : ['sku', 'name', 'warehouse', 'bin', 'available', 'unit', 'updated']
  return ledger.access.putContent(a, OUTPUT, projection(answer, fields))
}

function outcomeOf(
  ledger: Ledger,
  a: Db03Actor,
  item: Row,
  plan: Plan,
  answer: Json,
  consumed: Row | null,
  permit: Row | null,
  value: Outcome,
) {
  const action = item.text('action')
  let status = id(answer, 'status')
  if (status === 'unsent') {
    expect(plan.probe)
    value.intent = 'intentRevision' in answer ? amount(answer, 'intentRevision') : 0
  } else {
    if (!value.operation || (writing(action) && !consumed)) throw Failure.malformed()
    const next = positive(answer, 'revision')
    if ('receiptId' in answer)
      ledger.rememberTicket(item, value.operation, next, status, id(answer, 'receiptId'))
    if (next === value.revision && value.business != null) expect(value.business === status)
    if (next >= value.revision) {
      value.revision = next
      value.business = status
    } else if (value.business != null) status = value.business
    if (!writing(action)) {
      const args = ledger.access.content(a, INPUT, item.text('input_ref'))
      if (value.operation !== id(args, 'operationId')) throw Failure.malformed()
      value.receipt = ledger.access.putContent(
        a,
        OUTPUT,
        projection(answer, [
          'operationId',
          'status',
          'revision',
          'application',
          'sku',
          'quantity',
          'before',
          'after',
          'receipt',
          'original',
        ]),
      )
      ledger.settle(a, permit, !!consumed)
    }
  }
  value.state = stateFor(action, status)
}

function finish(ledger: Ledger, a: Db03Actor, item: Row, plan: Plan, answer: Json | null) {
  const { db } = ledger
  const permit = db.one('enterprise.lookup', a.tenant, plan.permit, plan.call)
  changed(db.update('enterprise.delivered', answer ? 'observed' : 'uncertain', a.tenant, plan.permit))
  const consumed = db.one('enterprise.consumed', a.tenant, plan.call),
    action = item.text('action')
  const value: Outcome = {
    state: 'unknown',
    operation: optional(consumed ?? item, 'operation_id'),
    revision: item.number('operation_revision'),
    business: optional(item, 'operation_status'),
  }
  if (answer && 'operationId' in answer) {
    const actual = id(answer, 'operationId')
    if (value.operation != null && actual !== value.operation) throw Failure.malformed()
    value.operation = actual
  }
  if (!answer) {
    if (!consumed && !plan.probe) {
      ledger.settle(a, permit, false)
      value.state = writing(action) ? 'unknown' : 'failed'
    }
  } else if (answer.status === 'interaction_required') {
    expect(!plan.probe && !consumed && plan.call === id(answer, 'callId'))
    value.interaction = id(answer, 'interactionId')
    value.round = positive(answer, 'interactionRevision')
    value.current = positive(answer, 'stateRevision')
    value.state = 'interaction_required'
    ledger.settle(a, permit, false)
  } else if (action === 'stock.read') {
    if (!consumed) throw Failure.malformed()
    value.receipt = stock(ledger, a, item, answer)
    value.state = 'succeeded'
    ledger.settle(a, permit, true)
  } else outcomeOf(ledger, a, item, plan, answer, consumed, permit, value)

  // An event can arrive before the HTTP response. Merge the latest committed
  // revision before deciding how to settle the one claim.
  if (value.operation && writing(action)) {
    const progress = db.one(
      'enterprise.progress',
      a.tenant,
      ledger.endpoint.client,
      plan.call,
      value.operation,
    )
    if (progress && progress.number('operation_revision') >= value.revision) {
      if (progress.number('operation_revision') === value.revision && value.business != null)
        expect(value.business === progress.text('status'))
      value.revision = progress.number('operation_revision')
      value.business = progress.text('status')
      value.state = stateFor(action, value.business)
    }
  }
  if (writing(action) && consumed && value.state !== 'unknown')
    ledger.settle(a, consumed, value.state !== 'confirmation')
  ledger.outcome(item, value)
  if (
    item.fields.site_request_id == null &&
    (!plan.probe ||
      optional(item, 'operation_status') !== value.business ||
      value.state !== 'enterprise_pending')
  )
    ledger.notify(a, plan.call)
}

export async function execute(ledger: Ledger, a: Db03Actor, plan: Plan, permission: string): Promise<Json> {
  const { db, endpoint } = ledger
  const claimed = db.transaction(() => {
    const now = Date.now(),
      item = ledger.owned(a, plan.call)
    if (item.number('revision') !== plan.revision) return false
    if (plan.probe) {
      ledger.access.require(a, RECEIPT)
      ledger.jobs.requireReceipt(a, item.text('job_id'), item.text('tool'))
    } else ledger.enabled(a, item)
    return db.update('enterprise.claim', now, a.tenant, plan.permit, now) === 1
  })
  if (permission === READ && !claimed) throw new Failure(409, 'REQUEST_PENDING')
  if (claimed) {
    const answer = await endpoint
      .post(plan.probe ? 'operations/resolve' : 'invocations', plan.payload)
      .catch(() => null)
    db.transaction(() => {
      const item = ledger.row(a.tenant, plan.call)
      if (item.number('revision') === plan.revision && item.text('state') === 'sending')
        finish(ledger, a, item, plan, answer)
    })
  }
  if (permission === READ) return {}
  return db.transaction(() => ledger.response(a, plan.call, permission))
}
