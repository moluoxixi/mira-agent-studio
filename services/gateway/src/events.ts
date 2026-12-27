import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { basic, equal, ensure, id, json, reply, seconds, sha } from '../../shared/src/authority.ts'
import { forward, deliver } from '../../shared/src/forward.ts'
import { receipt, type Dispatch } from './dispatch.ts'
import { closeWaiting } from './first-use.ts'
import type { Journal } from './journal.ts'
import { owner, type Principal } from './config.ts'

const authority = z.strictObject({
  issuer: z.string(),
  tenant: id,
  audience: id,
  sequence: z.int().positive(),
  revision: z.int().positive(),
  subject: id,
  target: id.nullable(),
  eventId: id,
  kind: z.enum(['disable', 'enable', 'recover', 'logout', 'revoke', 'update']),
  occurredAt: z.int().positive(),
})
const operation = z.strictObject({
  tenant: id,
  source: z.string(),
  audience: z.string(),
  eventId: id,
  occurredAt: z.int().positive(),
  receipt,
})

export function deliverProgress(j: Journal) {
  const { cfg, db } = j
  return forward(
    async () => {
      j.check()
      await Promise.allSettled(
        cfg.installations
          .filter((x) => x.notify)
          .map(async (app) => {
            const rows = db
              .prepare(
                `SELECT o.*,d.call FROM outbox o JOIN dispatches d ON d.operation=o.operation
    WHERE o.installation=? AND o.confirmed IS NULL ORDER BY o.rowid LIMIT 20`,
              )
              .all(app.id)
            const delayed = new Set<string>()
            for (const row of rows) {
              if (delayed.has(String(row.operation))) continue
              j.check()
              const receiptId = app.receiptIds
                ? db.prepare('SELECT receipt FROM outbox_ticket WHERE event=?').get(row.id)?.receipt
                : undefined
              const event = {
                eventId: String(row.id),
                tenantRef: cfg.tenant,
                installationRef: app.id,
                sourceEpoch: 1,
                originKey: row.call,
                operationId: row.operation,
                operationRevision: row.revision,
                kind: row.kind,
                occurredAt: row.at,
                ...(receiptId ? { receiptId } : {}),
              }
              const payloadHash = sha(
                JSON.stringify([
                  event.eventId,
                  event.tenantRef,
                  event.installationRef,
                  event.sourceEpoch,
                  event.originKey,
                  event.operationId,
                  event.operationRevision,
                  event.kind,
                  event.occurredAt,
                  ...(receiptId ? [receiptId] : []),
                ]),
              )
              if (
                !(await deliver(app.origin + '/api/gateway/events', app.id, app.callbackSecret, {
                  ...event,
                  payloadHash,
                }))
              ) {
                delayed.add(String(row.operation))
                continue
              }
              j.write(() =>
                db
                  .prepare('UPDATE outbox SET confirmed=? WHERE id=? AND confirmed IS NULL')
                  .run(seconds(), row.id),
              )
            }
          }),
      )
    },
    cfg.installations.some((c) => c.notify),
  )
}
export async function serviceRoute(req: IncomingMessage, res: ServerResponse, u: URL, d: Dispatch) {
  const j = d.credentials.journal
  const { cfg, db } = j
  const authorize = (client: string, key?: string) => {
    ensure(
      req.method === 'POST' &&
        !req.headers.origin &&
        !u.search &&
        key &&
        req.headersDistinct.authorization?.length === 1 &&
        equal(basic(client, key), req.headers.authorization ?? ''),
      401,
      'invalid_client',
    )
  }
  const remember = (source: string, event: { eventId: string; occurredAt: number }) => {
    const key = source + ':' + event.eventId,
      digest = sha(JSON.stringify(event))
    const old = db.prepare('SELECT digest FROM events WHERE id=?').get(key)
    ensure(!old || old.digest === digest, 409, 'event_changed')
    if (old) return false
    ensure(event.occurredAt <= seconds() + 5)
    db.prepare('INSERT INTO events VALUES(?,?,?)').run(key, digest, seconds())
    return true
  }
  if (u.pathname === '/gateway/v1/operations/reconcile') {
    authorize('reconcile', cfg.reconcileKey)
    const input = z.strictObject({ operationId: id }).parse(await json(req))
    const client = cfg.reconciler?.id
    ensure(client, 403)
    const actor: Principal = {
      channel: 'reconcile',
      mode: 'reconcile',
      actor: client,
      application: client,
      client,
      chain: input.operationId,
      authority: sha(input.operationId),
      interactive: false,
      display: '核对原单',
      actions: ['stock.receipt'],
      redirect: '',
      check: async () => {
        j.check()
      },
    }
    await d.invoke({ principal: actor, args: input, action: 'stock.receipt' })
    return reply(res, 200, { acknowledged: true })
  }
  if (u.pathname === '/gateway/v1/authority/events') {
    authorize('authority', cfg.eventsKey)
    const e = authority.parse(await json(req))
    ensure(e.tenant === cfg.tenant && e.issuer === cfg.issuer && e.audience === cfg.downstream.id, 403)
    const actor = cfg.subjects.find((x) => x.sub === e.subject)?.actor ?? 'unmapped:' + e.subject
    const all = !e.target || e.target === cfg.downstream.id
    const success = j.write(() => {
      const n = Number(db.prepare('SELECT coalesce(max(sequence),0) n FROM authority').get()?.n)
      if (e.sequence > n + 1) {
        db.prepare(
          "INSERT INTO gaps VALUES('authority',?) ON CONFLICT DO UPDATE SET expected=max(expected,excluded.expected)",
        ).run(e.sequence)
        return false
      }
      if (!remember('authority', e)) return true
      ensure(e.sequence === n + 1, 409, 'conflicting_sequence')
      db.prepare('INSERT INTO authority VALUES(?,?,?,?,?,?)').run(
        e.sequence,
        actor,
        e.target,
        e.kind,
        e.occurredAt,
        e.revision,
      )
      db.prepare("DELETE FROM gaps WHERE source='authority' AND expected<=?").run(e.sequence)
      const apps = all ? [] : [...cfg.applications, ...cfg.installations].filter((a) => a.id === e.target)
      for (const i of db
        .prepare("SELECT id,owner FROM interactions WHERE actor=? AND state IN ('waiting','ready')")
        .all(actor)) {
        if (
          !all &&
          !apps.some(
            (a) =>
              owner(cfg, {
                channel: 'origin' in a ? 'internal' : 'external',
                application: 'origin' in a ? a.id : a.actor,
                actor,
              }) === i.owner,
          )
        )
          continue
        closeWaiting(db, 'authority_event', String(i.id))
      }
      db.prepare('DELETE FROM sessions WHERE actor=? AND (? OR app=?)').run(actor, Number(all), e.target)
      j.audit('authority_event', e.eventId, e.kind)
      return true
    })
    ensure(success, 409, 'authority_gap')
    d.credentials.invalidate(actor, all ? undefined : e.target!)
    return reply(res, 200, { eventId: e.eventId })
  }
  ensure(u.pathname === '/api/enterprise/operations/events', 404)
  authorize('warehouse', cfg.receiptKey)
  const e = operation.parse(await json(req))
  ensure(e.tenant === cfg.tenant && e.source === cfg.resource && e.audience === cfg.origin, 403)
  j.write(() => {
    if (!remember('warehouse', e)) return
    const order = j.getOrder(e.receipt.operationId)
    ensure(
      order.action === 'stock.submit' &&
        db.prepare('SELECT 1 FROM dispatches WHERE operation=?').get(order.operation),
      409,
      'not_dispatched',
    )
    ensure(
      order.digest ===
        sha(JSON.stringify(['v1', 'warehouse', 'stock.submit', e.receipt.sku, e.receipt.quantity])),
      409,
      'receipt_mismatch',
    )
    if (order.fact)
      ensure(JSON.parse(order.fact).application === e.receipt.application, 409, 'application_mismatch')
    j.fact(order.operation, e.receipt, 'enterprise')
    j.audit('operation_event', e.eventId, e.receipt.status)
  })
  return reply(res, 200, { eventId: e.eventId })
}
