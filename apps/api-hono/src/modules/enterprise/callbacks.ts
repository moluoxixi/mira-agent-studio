import type { Views } from '../core/public.ts'
import {
  Failure,
  amount,
  changed,
  id,
  positive,
  requiredColumn,
  shape,
  string,
  type Actor,
  type Json,
} from '../core/public.ts'
import { wireDigest } from './gateway.ts'
import {
  INPUT,
  RECEIPT,
  SESSION,
  closed,
  expect,
  stateFor,
  statuses,
  writing,
  type Ledger,
} from './ledger.ts'
import { EnterpriseStore } from './store.generated.ts'

export function caller(
  ledger: Ledger,
  item: Views['EnterpriseOriginalView'],
  ticket: Views['EnterpriseOriginalEnvelopeView'],
): Actor {
  const owner = {
    tenant: item.tenant_id,
    actor: item.member_id,
    space: item.space_id,
    sessionId: '',
    identityEpoch: item.identity_epoch,
    node: false,
  }
  const details = ledger.access.content(owner, SESSION, ticket.session_ref)
  return { ...owner, sessionId: string(details, 'session') }
}

function binding(ledger: Ledger, input: Json) {
  shape(
    input,
    'tenant',
    'client',
    'actor',
    'callId',
    'permitId',
    'requestHash',
    'dispatchEpoch',
    'operationId',
    'action',
    'intentRevision',
    'interactionId',
  )
  const tenant = id(input, 'tenant'),
    call = id(input, 'callId'),
    permit = id(input, 'permitId')
  const digest = id(input, 'requestHash')
  if (tenant !== ledger.endpoint.tenant || ledger.endpoint.client !== id(input, 'client'))
    throw Failure.forbidden()
  const item = ledger.row(tenant, call)
  const ticket = new EnterpriseStore(ledger.db).enterpriseLookup({
    tenantId: tenant,
    outboxId: permit,
    callId: call,
  })
  if (
    !ticket ||
    ticket.delivery !== 'sending' ||
    digest !== ticket.request_hash ||
    item.member_id !== id(input, 'actor') ||
    item.action !== string(input, 'action') ||
    ticket.interaction_id !== string(input, 'interactionId') ||
    ticket.call_revision !== item.revision ||
    item.state !== 'sending' ||
    ticket.expires_ms <= Date.now()
  )
    throw Failure.forbidden()
  return { actor: caller(ledger, item, ticket), item, ticket }
}

function verify(ledger: Ledger, input: Json, consume: boolean, a: Actor) {
  const { actor, item, ticket } = binding(ledger, input)
  if (
    actor.sessionId !== a.sessionId ||
    actor.actor !== a.actor ||
    actor.tenant !== a.tenant ||
    actor.space !== a.space ||
    actor.identityEpoch !== a.identityEpoch ||
    actor.node !== a.node
  )
    throw Failure.forbidden()
  const call = item.call_id,
    permit = ticket.outbox_id
  const requestHash = id(input, 'requestHash'),
    epoch = id(input, 'dispatchEpoch')
  const now = Date.now()
  ledger.owned(a, call)
  if (ticket.probe === 1) {
    if (consume) throw Failure.forbidden()
    ledger.access.require(a, RECEIPT)
    ledger.jobs.requireReceipt(a, requiredColumn(item.job_id), item.tool)
  } else {
    ledger.enabled(a, item)
    if (consume) {
      const operation = string(input, 'operationId'),
        revision = amount(input, 'intentRevision')
      if (writing(item.action)) {
        id(input, 'operationId')
        expect(
          (item.operation_id == null || operation === item.operation_id) &&
            item.intent_expires_ms > now &&
            revision === item.intent_revision + 1,
        )
        ledger.access.require(a, 'enterprise.confirm')
      } else if (item.action === 'stock.receipt') {
        expect(operation === id(ledger.access.content(a, INPUT, item.input_ref), 'operationId'))
      } else expect(!operation && revision === 0)
      changed(
        new EnterpriseStore(ledger.db).enterpriseConsume({
          consumedMs: now,
          dispatchEpoch: epoch,
          operationId: operation || null,
          intentRevision: revision,
          tenantId: a.tenant,
          outboxId: permit,
          callId: call,
          callRevision: item.revision,
          expiresMs: now,
        }),
      )
    }
  }
  return {
    permitId: permit,
    callId: call,
    requestHash,
    dispatchEpoch: epoch,
    expiresAt: Math.min(now + 3000, ticket.expires_ms),
  }
}

// A committed enterprise event is historical evidence. It does not authorize a
// new call and can still close a pending operation after the user logged out.
function receive(ledger: Ledger, input: Json) {
  const store = new EnterpriseStore(ledger.db)
  shape(
    input,
    'eventId',
    'tenantRef',
    'installationRef',
    'sourceEpoch',
    'originKey',
    'operationId',
    'operationRevision',
    'kind',
    'occurredAt',
    'payloadHash',
    ...('receiptId' in input ? ['receiptId'] : []),
  )
  const { endpoint } = ledger
  const eventId = id(input, 'eventId'),
    tenant = id(input, 'tenantRef'),
    client = id(input, 'installationRef')
  const call = id(input, 'originKey'),
    operation = id(input, 'operationId'),
    status = id(input, 'kind')
  const revision = positive(input, 'operationRevision'),
    at = positive(input, 'occurredAt')
  const receipt = 'receiptId' in input ? id(input, 'receiptId') : null
  const digest = wireDigest(
    JSON.stringify([
      eventId,
      tenant,
      client,
      1,
      call,
      operation,
      revision,
      status,
      at,
      ...(receipt ? [receipt] : []),
    ]),
  )
  if (
    tenant !== endpoint.tenant ||
    client !== endpoint.client ||
    positive(input, 'sourceEpoch') !== 1 ||
    !statuses.has(status) ||
    at > Math.floor(Date.now() / 1000) + 5 ||
    digest !== id(input, 'payloadHash')
  )
    throw Failure.forbidden()
  const prior = store.enterpriseEvent({ tenantId: tenant, installationRef: client, eventId })
  if (prior) {
    expect(digest === prior.digest)
    return { eventId }
  }
  const item = ledger.row(tenant, call)
  const consumed = store.enterpriseConsumed({ tenantId: tenant, callId: call })
  if (!writing(item.action) || !consumed || operation !== consumed.operation_id) throw Failure.invisible()
  const previous = item.operation_revision,
    business = item.operation_status
  // Leave gaps for ordered redelivery from the gateway.
  expect(revision <= Math.max(1, previous) + 1)
  if (receipt) ledger.rememberTicket(item, operation, revision, status, receipt)
  changed(
    store.enterpriseReceive({
      tenantId: tenant,
      installationRef: client,
      eventId,
      digest,
      callId: call,
      operationId: operation,
      operationRevision: revision,
      status,
      occurredMs: at * 1000,
      receivedMs: Date.now(),
    }),
  )
  if (revision === previous && business != null) expect(status === business)
  if (revision > previous && item.state !== 'sending') {
    if (closed.has(item.state)) expect(status === business)
    else {
      const a = caller(ledger, item, consumed)
      ledger.settle(a, consumed, true)
      ledger.outcome(item, {
        state: stateFor(item.action, status),
        operation,
        revision,
        business: status,
      })
      ledger.notify(a, call)
    }
  }
  return { eventId }
}

export async function callback(ledger: Ledger, path: string, input: Json) {
  const { db, access } = ledger
  if (path === '/api/gateway/events') return db.transaction(() => receive(ledger, input))
  const consume = path === '/api/gateway/dispatch-authorizations/consume'
  if (!consume && path !== '/api/gateway/dispatch-authorizations/check') throw Failure.invisible()
  const { actor, item } = db.transaction(() => binding(ledger, input))
  await access.refreshPrincipal(actor)
  if (actor.sessionId.startsWith('staff:')) await ledger.validator.refresh(actor, requiredColumn(item.job_id))
  return db.transaction(() => verify(ledger, input, consume, actor))
}
