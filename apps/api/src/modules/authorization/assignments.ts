import { z } from 'zod'
import { requireThat } from '../tenant-knowledge/public.ts'
import { basic, code, hash, now, random, remote, type Request, type Sessions } from './session.ts'
import { inputs } from './contracts.ts'

const schedule = z.strictObject({ assignment: code, occurrence: z.int().positive() })
const callback = z.strictObject({
  tenant: code,
  client: code,
  actor: code,
  callId: code,
  permitId: code,
  requestHash: code,
  dispatchEpoch: code,
  action: z.literal('stock.read'),
  operationId: z.literal(''),
  interactionId: z.literal(''),
  intentRevision: z.literal(0),
})
const decision = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('awaiting_authorization') }),
  inputs['stock.read'].extend({
    state: z.literal('authorized'),
    assignment: code,
    actor: code,
    position: code,
    mode: z.enum(['position', 'delegated']),
    tenant: code,
    team: code,
    issuer: z.string(),
    client: code,
    basis: code.length(43),
    issuedAt: z.int(),
    expiresAt: z.int(),
  }),
])

// Neither the scheduler nor a previous login supplies a principal. An
// enterprise decision is required again before dispatch and disclosure.
async function resolve(s: Sessions, assignment: string) {
  const c = s.cfg
  requireThat(c.scheduler?.assignments.includes(assignment), 'FORBIDDEN')
  const g = decision.parse(
    await remote(c.issuer + '/iam/v1/assignments/resolve', {
      method: 'POST',
      headers: { authorization: basic(c.clientId, c.secret), 'content-type': 'application/json' },
      body: JSON.stringify({ assignment, tenant: c.tenant, team: c.team }),
    }),
  )
  if (g.state === 'awaiting_authorization') return
  requireThat(
    g.issuer === c.issuer &&
      g.tenant === c.tenant &&
      g.team === c.team &&
      g.client === c.clientId &&
      g.assignment === assignment &&
      (g.actor === g.position) === (g.mode === 'position') &&
      g.issuedAt <= now() + 1 &&
      g.expiresAt > now() &&
      g.expiresAt > g.issuedAt &&
      g.expiresAt - g.issuedAt <= 5,
    'FORBIDDEN',
  )
  for (const actor of new Set([g.position, g.actor]))
    requireThat(
      c.subjects.some((x) => x.actor === actor && x.sub === actor) && s.membership(actor).read,
      'FORBIDDEN',
    )
  return g
}
async function recheck(
  s: Sessions,
  r: { assignment: unknown; basis: unknown; actor: unknown; position: unknown; sku: unknown },
) {
  const g = await resolve(s, String(r.assignment))
  requireThat(
    g && g.basis === r.basis && g.actor === r.actor && g.position === r.position && g.sku === r.sku,
    'FORBIDDEN',
  )
  return g
}
export async function assignedInventory(
  s: Sessions,
  req: Request,
  send: (text: string) => Promise<Record<string, unknown>>,
) {
  const c = s.cfg,
    scheduler = c.scheduler
  requireThat(scheduler && !req.origin && !req.cookie && req.actor === undefined, 'FORBIDDEN')
  const start = req.path === '/api/assigned-inventory'
  const expected = start ? basic(scheduler.id, scheduler.key) : basic(c.clientId, c.callbackKey)
  requireThat(hash(req.authorization ?? '') === hash(expected), 'UNAUTHENTICATED')
  if (!start) {
    const r = callback.parse(req.body)
    requireThat(r.client === c.clientId && r.tenant === c.tenant, 'FORBIDDEN')
    const current = () =>
      s.db
        .prepare(
          `SELECT * FROM assigned_read WHERE tenant=? AND team=? AND client=? AND revision=?
      AND actor=? AND call_id=? AND permit_id=? AND request_hash=? AND expires>? AND state='sending'`,
        )
        .get(c.tenant, c.team, c.clientId, c.revision, r.actor, r.callId, r.permitId, r.requestHash, now())
    const row = current()
    requireThat(row, 'FORBIDDEN')
    const g = await recheck(s, {
      assignment: row.assignment,
      basis: row.basis,
      actor: row.actor,
      position: row.position,
      sku: row.sku,
    })
    return s.transaction(() => {
      requireThat(current(), 'FORBIDDEN')
      if (req.path.endsWith('/consume'))
        requireThat(
          s.db
            .prepare('UPDATE OR IGNORE assigned_read SET epoch=? WHERE call_id=? AND epoch IS NULL')
            .run(r.dispatchEpoch, r.callId).changes,
          'SUBMISSION_CONFLICT',
        )
      return {
        callId: r.callId,
        permitId: r.permitId,
        requestHash: r.requestHash,
        dispatchEpoch: r.dispatchEpoch,
        expiresAt: Math.min(g.expiresAt * 1000, Number(row.expires) * 1000, Date.now() + 3000),
      }
    })
  }
  const { assignment, occurrence } = schedule.parse(req.body)
  const g = await resolve(s, assignment)
  if (!g) return { state: 'awaiting_authorization' }
  const callId = random(),
    permitId = random(),
    expiresAt = now() + 30
  const payload = JSON.stringify({
    tenant: c.tenant,
    team: c.team,
    actor: g.actor,
    session: g.basis,
    mode: g.mode,
    action: 'stock.read',
    args: { sku: g.sku },
    chain: assignment,
    execution: assignment,
    attempt: 1,
    step: g.position,
    occurrence,
    callId,
    permitId,
    expiresAt,
    intentRevision: 0,
    intentRef: callId,
    intentExpires: expiresAt,
  })
  requireThat(
    s.db
      .prepare(
        `INSERT OR IGNORE INTO assigned_read
    (tenant,team,client,revision,assignment,occurrence,actor,position,sku,basis,call_id,permit_id,request_hash,expires)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        c.tenant,
        c.team,
        c.clientId,
        c.revision,
        assignment,
        occurrence,
        g.actor,
        g.position,
        g.sku,
        g.basis,
        callId,
        permitId,
        hash(payload),
        expiresAt,
      ).changes,
    'SUBMISSION_CONFLICT',
  )
  try {
    const result = inputs['stock.read']
      .extend({ available: z.int() })
      .strip()
      .parse(await send(payload))
    await recheck(s, g)
    requireThat(
      result.sku === g.sku &&
        s.db
          .prepare(
            "UPDATE assigned_read SET state='finished' WHERE call_id=? AND epoch IS NOT NULL AND state='sending' AND expires>?",
          )
          .run(callId, now()).changes,
      'FORBIDDEN',
    )
    return { state: 'finished', result }
  } catch (e) {
    s.db.prepare("UPDATE assigned_read SET state='failed' WHERE call_id=? AND state='sending'").run(callId)
    throw e
  }
}
