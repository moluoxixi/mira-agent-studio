import { createHash, createHmac } from 'node:crypto'
import type { SQLOutputValue } from 'node:sqlite'
import { z } from 'zod'
import type { Config, Directory } from './store.ts'
import { forward, deliver } from '../../shared/src/forward.ts'
import { id, seconds, secret, sha } from '../../shared/src/authority.ts'

const receipt = z.strictObject({ eventId: id, revision: z.int().positive(), status: z.literal('applied') })
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

async function deliverI5(cfg: Config, target: Config['events'][number], row: Record<string, SQLOutputValue>) {
  if (row.kind !== 'disable' && row.kind !== 'enable' && row.kind !== 'revoke') return false
  const eventId = sha(JSON.stringify([target.client, row.event]))
  const body = JSON.stringify({
    contractVersion: 'iam/2',
    requestId: eventId,
    eventId,
    idempotencyKey: eventId,
    type: row.kind === 'enable' ? 'recover' : 'disable',
    scope: row.client === null ? 'identity' : 'application',
    tenantId: cfg.tenant,
    authorityEpoch: target.authorityEpoch,
    appId: target.client,
    subject: { issuer: cfg.issuer, id: row.subject },
    occurredAt: new Date(Number(row.at) * 1000).toISOString(),
    revision: row.revision,
    sequence: row.sequence,
    payload: {},
    payloadHash: digest('{}'),
  })
  // Retrying preserves the event bytes but requires a fresh transport proof.
  const issued = String(Date.now())
  const nonce = secret()
  const path = new URL(target.target).pathname
  const proof = ['identity', cfg.tenant, issued, nonce, 'POST', path, digest(body)].join('\n')
  const response = await fetch(target.target, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(2000),
    headers: {
      'content-type': 'application/json',
      'X-Mira-Tenant': cfg.tenant,
      'X-Mira-Time': issued,
      'X-Mira-Nonce': nonce,
      'X-Mira-Signature': createHmac('sha256', target.key).update(proof).digest('hex'),
    },
    body,
  })
  if (!response.ok) {
    await response.body?.cancel()
    return false
  }
  const ack = receipt.parse(await response.json())
  return ack.eventId === eventId && ack.revision === row.revision
}

export function startDelivery(dir: Directory) {
  const { cfg, db } = dir
  return forward(async () => {
    dir.check()
    await Promise.allSettled(
      cfg.events.map(async (target) => {
        const pending = db
          .prepare(
            `SELECT d.event,d.revision,d.sequence,h.subject,h.client,h.kind,h.at FROM delivery d
    JOIN history h ON h.event=d.event WHERE d.client=? AND d.confirmed IS NULL ORDER BY d.sequence LIMIT 16`,
          )
          .all(target.client)
        for (const row of pending) {
          dir.check()
          const event = {
            issuer: cfg.issuer,
            tenant: cfg.tenant,
            audience: target.client,
            eventId: String(row.event),
            sequence: row.sequence,
            revision: row.revision,
            subject: row.subject,
            target: row.client,
            kind: row.kind,
            occurredAt: row.at,
          }
          const confirmed = target.authorityEpoch
            ? await deliverI5(cfg, target, row)
            : await deliver(target.target, 'authority', target.key, event)
          if (!confirmed) break
          dir.write(() =>
            db
              .prepare('UPDATE delivery SET confirmed=? WHERE event=? AND client=? AND confirmed IS NULL')
              .run(seconds(), row.event, target.client),
          )
        }
      }),
    )
  }, cfg.events.length > 0)
}
