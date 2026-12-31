import { Database, Failure, changed, digest, found, hash, space, type Actor } from '../core/public.ts'
import { envelope, execute, reserve } from './delivery.ts'
import { INPUT, OUTPUT, READ, actionFor, type Ledger } from './ledger.ts'
import { EnterpriseStore } from './store.generated.ts'

// Each call is scoped to a visitor and a server-generated site request. The
// validator lives only while this visitor's request is in flight.
export async function siteInventory(
  ledger: Ledger,
  a: Actor,
  origin: string,
  sku: string,
  lookupOnly: boolean,
  recheck: () => void,
) {
  const store = new EnterpriseStore(ledger.db)
  const { db, access, endpoint } = ledger
  const args = { sku }
  actionFor('stock_availability', args)
  const fingerprint = hash('stock_availability', digest(args))
  access.resourceCommand(
    a,
    'enterprise.site',
    { sku, requestId: origin, ...(lookupOnly && { lookupOnly }) },
    () => {
      recheck()
      const call = Database.id()
      changed(
        store.enterprisePrepareSite({
          tenantId: a.tenant,
          callId: call,
          installationRef: endpoint.client,
          spaceId: space(a),
          memberId: a.actor,
          identityEpoch: a.identityEpoch,
          membershipEpoch: access.member(a, space(a)),
          siteRequestId: origin,
          inputDigest: fingerprint,
          inputRef: access.putContent(a, INPUT, args),
          updatedMs: Date.now(),
        }),
      )
      reserve(ledger, a, ledger.row(a.tenant, call), false, 'enterprise.site', origin)
      return { id: call }
    },
    READ,
    recheck,
  )
  const call = db.transaction(() => {
    const stored = store.enterpriseSite({
      tenantId: a.tenant,
      installationRef: endpoint.client,
      spaceId: space(a),
      memberId: a.actor,
      siteRequestId: origin,
    })
    if (stored?.input_digest !== fingerprint) throw Failure.invisible()
    return stored.call_id
  })
  if (!lookupOnly) await dispatchSite(ledger, a, call, recheck)
  return db.transaction(() => {
    const item = ledger.owned(a, call)
    access.require(a, READ)
    recheck()
    if (item.state === 'failed') throw new Failure(409, 'SITE_QUERY_FAILED')
    if (item.state !== 'succeeded' || item.receipt_ref == null) {
      if (lookupOnly) throw new Failure(409, 'DELIVERY_UNKNOWN')
      throw Failure.unavailable()
    }
    return access.content(a, OUTPUT, item.receipt_ref)
  })
}

async function dispatchSite(ledger: Ledger, a: Actor, call: string, recheck: () => void) {
  const store = new EnterpriseStore(ledger.db)
  const { db } = ledger
  if (ledger.siteChecks.has(call)) throw new Failure(409, 'REQUEST_PENDING')
  ledger.siteChecks.set(call, recheck)
  try {
    const plan = db.transaction(() => {
      const item = ledger.owned(a, call)
      ledger.enabled(a, item)
      if (item.state !== 'sending') return null
      const ticket = found(store.enterpriseLatest({ tenantId: a.tenant, callId: call }))
      if (ticket.expires_ms <= Date.now()) {
        changed(
          store.enterpriseDelivered({
            delivery: 'closed',
            tenantId: a.tenant,
            outboxId: ticket.outbox_id,
          }),
        )
        if (ticket.consumed_ms == null) ledger.settle(a, ticket, false)
        ledger.outcome(item, { state: 'failed', operation: null, revision: 0, business: null })
        return null
      }
      return envelope(ledger, a, item, ticket)
    })
    if (plan) await execute(ledger, a, plan, READ)
  } finally {
    ledger.siteChecks.delete(call)
  }
}
