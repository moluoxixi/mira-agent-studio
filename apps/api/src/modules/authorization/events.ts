import { z } from 'zod'
import { timingSafeEqual } from 'node:crypto'
import { requireThat } from '../tenant-knowledge/public.ts'
import { Sessions, code, now, hash, basic, type Request } from './session.ts'

const sequence = z.int().positive()
const authority = z.strictObject({
  issuer: z.string(),
  tenant: code,
  audience: code,
  sequence,
  revision: sequence,
  subject: code,
  target: code.nullable(),
  eventId: code,
  kind: z.enum(['disable', 'enable', 'recover', 'logout', 'revoke', 'update']),
  occurredAt: sequence,
})
const progress = z.strictObject({
  eventId: code,
  tenantRef: code,
  installationRef: code,
  sourceEpoch: z.literal(1),
  originKey: code,
  operationId: code,
  operationRevision: sequence,
  kind: z.enum(['pending', 'approved', 'rejected', 'cancelled', 'done', 'denied']),
  occurredAt: sequence,
  payloadHash: code,
})
export function receiveEvent(installation: Sessions, req: Request) {
  const { cfg: c, db } = installation
  const iam = req.path === '/api/enterprise/events'
  const source = (iam ? 'authority:' : 'gateway:') + (iam ? c.issuer : c.gateway)
  const expected = iam ? basic('authority', hash('events:' + c.secret)) : basic(c.clientId, c.callbackKey)
  requireThat(
    !req.origin && timingSafeEqual(Buffer.from(hash(req.authorization ?? '')), Buffer.from(hash(expected))),
    'UNAUTHENTICATED',
  )
  return installation.transaction(() => {
    const message = iam ? authority.parse(req.body) : progress.parse(req.body)
    const { eventId, occurredAt } = message
    const digest = hash(JSON.stringify(req.body))
    requireThat(occurredAt <= now() + 5)
    const old = db.prepare('SELECT digest FROM authority_event WHERE source=? AND id=?').get(source, eventId)
    if (old) {
      requireThat(old.digest === digest, 'SUBMISSION_CONFLICT')
      return { eventId }
    }
    if ('sequence' in message) {
      const e = message
      requireThat(
        e.tenant === c.tenant &&
          e.issuer === c.issuer &&
          e.audience === c.clientId &&
          (!e.target || e.target === c.clientId),
        'FORBIDDEN',
      )
      const n = Number(db.prepare('SELECT count(*) n FROM authority_event WHERE source=?').get(source)?.n)
      requireThat(e.sequence === n + 1, 'SUBMISSION_CONFLICT')
      db.prepare(
        'UPDATE web_session SET revoked=? WHERE tenant=? AND revision=? AND subject=? AND access_revision<? AND revoked IS NULL',
      ).run(now(), c.tenant, c.revision, e.subject, e.revision)
    } else {
      const e = message
      requireThat(
        e.tenantRef === c.tenant &&
          e.installationRef === c.clientId &&
          e.payloadHash ===
            hash(
              JSON.stringify([
                eventId,
                e.tenantRef,
                e.installationRef,
                e.sourceEpoch,
                e.originKey,
                e.operationId,
                e.operationRevision,
                e.kind,
                occurredAt,
              ]),
            ),
        'FORBIDDEN',
      )
      requireThat(
        db
          .prepare(
            `SELECT 1 FROM dispatch_permit p JOIN business_task t ON p.task=t.id
    WHERE t.tenant=? AND t.team=? AND t.id=? AND p.operation=? AND p.consumed IS NOT NULL`,
          )
          .get(c.tenant, c.team, e.originKey, e.operationId),
        'NOT_VISIBLE',
      )
      const last = db
        .prepare('SELECT revision FROM gateway_progress WHERE operation=? ORDER BY revision DESC LIMIT 1')
        .get(e.operationId)
      requireThat(Number(last?.revision ?? 1) + 1 === e.operationRevision, 'SUBMISSION_CONFLICT')
      db.prepare('INSERT INTO gateway_progress VALUES(?,?,?,?,?,?)').run(
        e.operationId,
        e.originKey,
        e.operationRevision,
        e.kind,
        eventId,
        occurredAt,
      )
    }
    db.prepare('INSERT INTO authority_event VALUES(?,?,?,?)').run(source, eventId, digest, now())
    return { eventId }
  })
}
