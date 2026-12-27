import { Database, Failure, changed, digest, found, hash, space, type Db03Actor } from '../core/public.ts'
import { envelope, execute, reserve } from './delivery.ts'
import { INPUT, OUTPUT, READ, actionFor, type Ledger } from './ledger.ts'

// Each call is scoped to a visitor and a server-generated site request. The
// validator lives only while this visitor's request is in flight.
export async function siteInventory(
  ledger: Ledger,
  a: Db03Actor,
  origin: string,
  sku: string,
  recheck: () => void,
) {
  const { db, access, endpoint } = ledger
  const args = { sku }
  actionFor('stock_availability', args)
  const fingerprint = hash('stock_availability', digest(args))
  access.command(
    a,
    'enterprise.site',
    { sku, requestId: origin },
    () => {
      recheck()
      const call = Database.id()
      changed(
        db.update(
          'enterprise.prepareSite',
          a.tenant,
          call,
          endpoint.client,
          space(a),
          a.actor,
          a.identityEpoch,
          access.member(a, space(a)),
          origin,
          fingerprint,
          access.putContent(a, INPUT, args),
          Date.now(),
        ),
      )
      reserve(ledger, a, ledger.row(a.tenant, call), false, 'enterprise.site', origin)
      return { id: call }
    },
    READ,
    recheck,
  )
  const call = db.transaction(() => {
    const stored = db.one('enterprise.site', a.tenant, endpoint.client, space(a), a.actor, origin)
    if (stored?.text('input_digest') !== fingerprint) throw Failure.invisible()
    return stored.text('call_id')
  })
  if (ledger.siteChecks.has(call)) throw new Failure(409, 'REQUEST_PENDING')
  ledger.siteChecks.set(call, recheck)
  try {
    const plan = db.transaction(() => {
      const item = ledger.owned(a, call)
      ledger.enabled(a, item)
      if (item.text('state') !== 'sending') return null
      const ticket = found(db.one('enterprise.latest', a.tenant, call))
      if (ticket.number('expires_ms') <= Date.now()) {
        changed(db.update('enterprise.delivered', 'closed', a.tenant, ticket.text('outbox_id')))
        if (ticket.fields.consumed_ms == null) ledger.settle(a, ticket, false)
        ledger.outcome(item, { state: 'failed', operation: null, revision: 0, business: null })
        return null
      }
      return envelope(ledger, a, item, ticket)
    })
    if (plan) await execute(ledger, a, plan, READ)
    return db.transaction(() => {
      const item = ledger.owned(a, call)
      ledger.enabled(a, item)
      if (item.text('state') !== 'succeeded') throw Failure.unavailable()
      return access.content(a, OUTPUT, item.text('receipt_ref'))
    })
  } finally {
    ledger.siteChecks.delete(call)
  }
}
