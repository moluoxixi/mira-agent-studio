import type { Directory } from './store.ts'
import { forward, deliver } from '../../shared/src/forward.ts'
import { seconds } from '../../shared/src/authority.ts'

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
          if (!(await deliver(target.target, 'authority', target.key, event))) break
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
