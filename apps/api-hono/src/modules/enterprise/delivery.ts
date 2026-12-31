import { builtin } from '@mira/contracts/tool-binding'
import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  changed,
  digest,
  hash,
  id,
  positive,
  requiredColumn,
  string,
  type Actor,
  type Json,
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
  stateFor,
  writing,
  type Ledger,
  type Outcome,
} from './ledger.ts'
import { EnterpriseStore } from './store.generated.ts'

export type Plan = { call: string; permit: string; revision: number; probe: boolean; payload: string }

export function price(ledger: Ledger, a: Actor, item: Views['EnterpriseOriginalView']) {
  const tenant = ledger.access.config.tenants.find((t) => t.tenant === a.tenant)
  const prices = tenant?.enterprisePricesE8
  const value = prices && typeof prices === 'object' ? (prices as Json)[item.tool] : undefined
  if (value === undefined && ledger.access.rehearsal()) return 1
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Failure(503, 'PRICE_UNAVAILABLE')
  return value
}

export function reserve(
  ledger: Ledger,
  a: Actor,
  item: Views['EnterpriseOriginalView'],
  probe: boolean,
  command: string,
  request: string,
): Plan {
  const store = new EnterpriseStore(ledger.db)
  const { db, access, budget, endpoint } = ledger
  const call = item.call_id,
    permit = Database.id()
  const revision = item.revision + 1,
    now = Date.now(),
    expires = Math.floor((now + 45_000) / 1000)
  const interaction = probe ? null : item.interaction_id
  const args = access.content(a, INPUT, item.input_ref)
  const tool = item.tool,
    action = item.action
  expect(hash(tool, digest(args)) === item.input_digest)
  const site = item.site_request_id
  const data: Json = {
    ...endpoint.context(a),
    mode: 'user',
    tool,
    action,
    chain: site ? 'site' : item.job_id,
    execution: site ?? item.job_id,
    step: item.step_id,
    attempt: 1,
    occurrence: item.ordinal,
    callId: call,
    permitId: permit,
    expiresAt: expires,
    intentRef: writing(action) ? item.intent_ref : call,
    intentRevision: item.intent_revision,
    intentExpires: Math.floor(item.intent_expires_ms / 1000),
  }
  if (!site && !a.sessionId.startsWith('staff:')) {
    const registration = ledger.jobs.toolBinding(a, item.job_id!, item.tool)
    data.registration = registration
    data.tool = registration.name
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
      interactionRevision: item.interaction_round,
      stateRevision: item.interaction_revision + 1,
      command: permit,
    }
  else if (!probe && item.intent_revision > 0) data.renew = true
  const payload = JSON.stringify(data)
  changed(
    store.enterpriseSend({
      updatedMs: now,
      tenantId: a.tenant,
      callId: call,
      revision: item.revision,
      state: item.state,
    }),
  )
  const cost = probe ? 0 : price(ledger, a, item)
  changed(
    store.enterprisePermit({
      tenantId: a.tenant,
      outboxId: permit,
      callId: call,
      callRevision: revision,
      requestHash: wireDigest(payload),
      sessionRef: access.putContent(a, SESSION, { session: a.sessionId }),
      interactionId: interaction ?? '',
      probe: probe ? 1 : 0,
      expiresMs: expires * 1000,
      priceE8: cost,
      envelopeRef: access.putContent(a, ENVELOPE, { payload }),
      requestId: request,
      command,
      createdMs: now,
    }),
  )
  if (!probe) {
    const basis =
      site || !db.enabled('jobs')
        ? undefined
        : ledger.sources.work.basis(a.tenant, requiredColumn(item.job_id))
    budget.reserve(
      a,
      'enterprise/' + permit,
      'enterprise.' + tool,
      cost,
      basis ? { basisId: basis, jobId: requiredColumn(item.job_id) } : undefined,
    )
    budget.sent(a, 'enterprise/' + permit)
  }
  return { call, permit, revision, probe, payload }
}

export function envelope(
  ledger: Ledger,
  a: Actor,
  item: Views['EnterpriseOriginalView'],
  ticket: Views['EnterpriseOriginalEnvelopeView'],
): Plan {
  expect(item.revision === ticket.call_revision)
  const payload = string(ledger.access.content(a, ENVELOPE, ticket.envelope_ref), 'payload')
  if (wireDigest(payload) !== ticket.request_hash) throw Failure.unavailable()
  return {
    call: item.call_id,
    permit: ticket.outbox_id,
    revision: item.revision,
    probe: false,
    payload,
  }
}

function projection(input: Json, fields: string[]) {
  return Object.fromEntries(fields.filter((key) => Object.hasOwn(input, key)).map((key) => [key, input[key]]))
}

export function checkedRows(answer: Json, fields: string[]) {
  const rows = answer.rows
  if (!Array.isArray(rows) || rows.length > 100 || Object.keys(answer).length !== 1) throw Failure.malformed()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).length !== fields.length)
      throw Failure.malformed()
    for (const key of fields) {
      if (!Object.hasOwn(row, key)) throw Failure.malformed()
      const value = row[key]
      if (typeof value === 'string') {
        if (value.length > 512 || /[\u0000-\u001f]/.test(value)) throw Failure.malformed()
      } else if (typeof value !== 'boolean' && !Number.isSafeInteger(value)) throw Failure.malformed()
    }
  }
  return rows
}

function stock(ledger: Ledger, a: Actor, item: Views['EnterpriseOriginalView'], answer: Json) {
  const args = ledger.access.content(a, INPUT, item.input_ref)
  const registration = item.site_request_id ? null : ledger.jobs.toolBinding(a, item.job_id!, item.tool)
  if (registration && !builtin(registration)) {
    checkedRows(answer, registration.fields)
    return ledger.access.putContent(a, OUTPUT, answer)
  }
  if (args.sku !== answer.sku || !Number.isSafeInteger(answer.available) || typeof answer.unit !== 'string')
    throw Failure.malformed()
  const fields =
    item.tool === 'stock_availability'
      ? ['sku', 'available', 'unit']
      : ['sku', 'name', 'warehouse', 'bin', 'available', 'unit', 'updated']
  return ledger.access.putContent(a, OUTPUT, projection(answer, fields))
}

function outcomeOf(
  ledger: Ledger,
  a: Actor,
  item: Views['EnterpriseOriginalView'],
  plan: Plan,
  answer: Json,
  consumed: Views['EnterpriseOriginalEnvelopeView'] | null,
  permit: Views['EnterpriseOriginalEnvelopeView'] | null,
  value: Outcome,
) {
  const action = item.action
  let status = id(answer, 'status')
  if (status === 'unsent') {
    expect(plan.probe)
    const revision = 'intentRevision' in answer ? answer.intentRevision : 0
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
      throw Failure.malformed()
    value.intent = revision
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
      const args = ledger.access.content(a, INPUT, item.input_ref)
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

function finish(
  ledger: Ledger,
  a: Actor,
  item: Views['EnterpriseOriginalView'],
  plan: Plan,
  answer: Json | null,
) {
  const store = new EnterpriseStore(ledger.db)

  const permit = store.enterpriseLookup({
    tenantId: a.tenant,
    outboxId: plan.permit,
    callId: plan.call,
  })
  changed(
    store.enterpriseDelivered({
      delivery: answer ? 'observed' : 'uncertain',
      tenantId: a.tenant,
      outboxId: plan.permit,
    }),
  )
  const consumed = store.enterpriseConsumed({ tenantId: a.tenant, callId: plan.call }),
    action = item.action
  const value: Outcome = {
    state: 'unknown',
    operation: (consumed ?? item).operation_id,
    revision: item.operation_revision,
    business: item.operation_status,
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
    const progress = store.enterpriseProgress({
      tenantId: a.tenant,
      installationRef: ledger.endpoint.client,
      callId: plan.call,
      operationId: value.operation,
    })
    if (progress && progress.operation_revision >= value.revision) {
      if (progress.operation_revision === value.revision && value.business != null)
        expect(value.business === progress.status)
      value.revision = progress.operation_revision
      value.business = progress.status
      value.state = stateFor(action, value.business)
    }
  }
  if (writing(action) && consumed && value.state !== 'unknown')
    ledger.settle(a, consumed, value.state !== 'confirmation')
  ledger.outcome(item, value)
  if (
    item.site_request_id == null &&
    (!plan.probe || item.operation_status !== value.business || value.state !== 'enterprise_pending')
  )
    ledger.notify(a, plan.call)
}

export async function execute(ledger: Ledger, a: Actor, plan: Plan, permission: string): Promise<Json> {
  const { db, endpoint } = ledger
  const claimed = db.transaction(() => {
    const now = Date.now(),
      item = ledger.owned(a, plan.call)
    if (item.revision !== plan.revision) return false
    if (plan.probe) {
      ledger.access.require(a, RECEIPT)
      ledger.jobs.requireReceipt(a, requiredColumn(item.job_id), item.tool)
    } else ledger.enabled(a, item)
    return (
      new EnterpriseStore(db).enterpriseClaim({
        claimedMs: now,
        tenantId: a.tenant,
        outboxId: plan.permit,
        expiresMs: now,
      }) === 1
    )
  })
  if (permission === READ && !claimed) throw new Failure(409, 'REQUEST_PENDING')
  if (claimed) {
    const answer = await endpoint
      .post(plan.probe ? 'operations/resolve' : 'invocations', plan.payload)
      .catch(() => null)
    db.transaction(() => {
      const item = ledger.row(a.tenant, plan.call)
      if (item.revision === plan.revision && item.state === 'sending') finish(ledger, a, item, plan, answer)
    })
  }
  if (permission === READ) return {}
  return db.transaction(() => ledger.response(a, plan.call, permission))
}
