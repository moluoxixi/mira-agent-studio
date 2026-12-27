import {
  Failure,
  amount,
  changed,
  id,
  positive,
  shape,
  string,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import { wireDigest } from './gateway.ts'
import {
  INPUT,
  RECEIPT,
  SESSION,
  closed,
  expect,
  optional,
  stateFor,
  statuses,
  writing,
  type Ledger,
} from './ledger.ts'

export function caller(ledger: Ledger, item: Row, ticket: Row): Db03Actor {
  const owner = {
    tenant: item.text('tenant_id'),
    actor: item.text('member_id'),
    space: item.text('space_id'),
    sessionId: '',
    identityEpoch: item.number('identity_epoch'),
    node: false,
  }
  const details = ledger.access.content(owner, SESSION, ticket.text('session_ref'))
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
  const ticket = ledger.db.one('enterprise.lookup', tenant, permit, call)
  if (
    !ticket ||
    ticket.text('delivery') !== 'sending' ||
    digest !== ticket.text('request_hash') ||
    item.text('member_id') !== id(input, 'actor') ||
    item.text('action') !== string(input, 'action') ||
    ticket.text('interaction_id') !== string(input, 'interactionId') ||
    ticket.number('call_revision') !== item.number('revision') ||
    item.text('state') !== 'sending' ||
    ticket.number('expires_ms') <= Date.now()
  )
    throw Failure.forbidden()
  return { actor: caller(ledger, item, ticket), item, ticket }
}

function verify(ledger: Ledger, input: Json, consume: boolean, a: Db03Actor) {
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
  const call = item.text('call_id'),
    permit = ticket.text('outbox_id')
  const requestHash = id(input, 'requestHash'),
    epoch = id(input, 'dispatchEpoch')
  const now = Date.now()
  ledger.owned(a, call)
  if (ticket.number('probe') === 1) {
    if (consume) throw Failure.forbidden()
    ledger.access.require(a, RECEIPT)
    ledger.jobs.requireReceipt(a, item.text('job_id'), item.text('tool'))
  } else {
    ledger.enabled(a, item)
    if (consume) {
      const operation = string(input, 'operationId'),
        revision = amount(input, 'intentRevision')
      if (writing(item.text('action'))) {
        id(input, 'operationId')
        expect(
          (item.fields.operation_id == null || operation === item.fields.operation_id) &&
            item.number('intent_expires_ms') > now &&
            revision === item.number('intent_revision') + 1,
        )
        ledger.access.require(a, 'enterprise.confirm')
      } else if (item.text('action') === 'stock.receipt') {
        expect(operation === id(ledger.access.content(a, INPUT, item.text('input_ref')), 'operationId'))
      } else expect(!operation && revision === 0)
      changed(
        ledger.db.update(
          'enterprise.consume',
          now,
          epoch,
          operation || null,
          revision,
          a.tenant,
          permit,
          call,
          item.number('revision'),
          now,
        ),
      )
    }
  }
  return {
    permitId: permit,
    callId: call,
    requestHash,
    dispatchEpoch: epoch,
    expiresAt: Math.min(now + 3000, ticket.number('expires_ms')),
  }
}

// A committed enterprise event is historical evidence. It does not authorize a
// new call and can still close a pending operation after the user logged out.
function receive(ledger: Ledger, input: Json) {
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
  const { db, endpoint } = ledger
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
  const prior = db.one('enterprise.event', tenant, client, eventId)
  if (prior) {
    expect(digest === prior.text('digest'))
    return { eventId }
  }
  const item = ledger.row(tenant, call)
  const consumed = db.one('enterprise.consumed', tenant, call)
  if (!writing(item.text('action')) || !consumed || operation !== consumed.fields.operation_id)
    throw Failure.invisible()
  const previous = item.number('operation_revision'),
    business = optional(item, 'operation_status')
  // Leave gaps for ordered redelivery from the gateway.
  expect(revision <= Math.max(1, previous) + 1)
  if (receipt) ledger.rememberTicket(item, operation, revision, status, receipt)
  changed(
    db.update(
      'enterprise.receive',
      tenant,
      client,
      eventId,
      digest,
      call,
      operation,
      revision,
      status,
      at * 1000,
      Date.now(),
    ),
  )
  if (revision === previous && business != null) expect(status === business)
  if (revision > previous && item.text('state') !== 'sending') {
    if (closed.has(item.text('state'))) expect(status === business)
    else {
      const a = caller(ledger, item, consumed)
      ledger.settle(a, consumed, true)
      ledger.outcome(item, {
        state: stateFor(item.text('action'), status),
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
  if (actor.sessionId.startsWith('staff:')) await ledger.validator.refresh(actor, item.text('job_id'))
  return db.transaction(() => verify(ledger, input, consume, actor))
}
