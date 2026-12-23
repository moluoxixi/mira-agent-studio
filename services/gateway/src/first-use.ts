import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { ensure, open, seal, seconds } from '../../shared/src/authority.ts'
import type { Journal } from './journal.ts'
import type { Renewal } from './rotation.ts'

export type Ticket = { token: string; expires: number; domain: string; until: number }
export type Pending = Ticket & { renewal?: Renewal }
const batch = 64

// A fresh random interaction id is issued for every round. The same id is
// never reused for another deposit, even when the call or order survives.
export function queueCleanup(db: DatabaseSync, id: string, round: number, reason: string) {
  if (
    db.prepare('INSERT OR IGNORE INTO events VALUES(?,?,?)').run('first:' + id, String(round), seconds())
      .changes
  )
    db.prepare("INSERT INTO audit(at,kind,correlation,detail) VALUES(?,'first_cleanup_pending',?,?)").run(
      Date.now(),
      id,
      reason + ':' + round,
    )
}

const filters = {
  reconfirmed: 'operation=?',
  terminal: 'operation=?',
  renewed: 'call=?',
  expired: 'id=?',
  authority_event: 'id=?',
  session_revoked: 'owner=? AND authorization=?',
  issuer_transfer: '1',
}
type Close =
  | ['reconfirmed' | 'terminal' | 'renewed' | 'expired' | 'authority_event', string]
  | ['session_revoked', string, string]
  | ['issuer_transfer']

// All filters are fixed. The closing decision and the cleanup obligation
// belong to the same transaction, including an offline issuer transfer.
export function closeWaiting(db: DatabaseSync, ...[reason, ...params]: Close) {
  const filter = filters[reason]
  const rows = db
    .prepare(
      `UPDATE interactions SET state='closed', revision=revision+1
    WHERE state IN ('waiting','ready') AND ${filter} RETURNING id,round`,
    )
    .all(...params)
  for (const row of rows) queueCleanup(db, String(row.id), Number(row.round), reason)
}

// Only a successful claim reads the ciphertext. Closing a round records an
// obligation in the fenced journal, then deletes by id after commit.
export class FirstUse {
  private readonly pending = new Map<string, Pending>()
  readonly db?: DatabaseSync
  private readonly key?: string
  private readonly journal: Journal
  private readonly timer: NodeJS.Timeout
  private cursor = ''
  private scan = { expiry: 0, id: '' }
  private recovering = true
  constructor(journal: Journal) {
    this.journal = journal
    const cfg = journal.cfg
    const shared = cfg.sharedVault
    if (shared) {
      ensure(
        shared.key !== cfg.key && shared.path !== cfg.guard && !shared.path.endsWith('/gateway.sqlite'),
        500,
      )
      // A missing mount after the first interaction cannot prove absence.
      const used = journal.db.prepare('SELECT 1 FROM interactions LIMIT 1').get()
      ensure(!used || existsSync(shared.path), 503, 'vault_unavailable')
      this.db = new DatabaseSync(shared.path)
      try {
        this.db.exec('PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON')
        if (used)
          ensure(
            this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='pending'").get(),
            503,
            'vault_unavailable',
          )
        this.db
          .exec(`CREATE TABLE IF NOT EXISTS pending(id TEXT PRIMARY KEY,expiry INTEGER NOT NULL,material BLOB NOT NULL) STRICT;
         CREATE INDEX IF NOT EXISTS pending_expiry ON pending(expiry,id)`)
      } catch (error) {
        this.db.close()
        throw error
      }
      this.key = shared.key
    }
    this.sweep()
    this.timer = setInterval(() => this.sweep(), 1000).unref()
  }
  put(id: string, ticket: Pending) {
    ensure(ticket.expires > seconds(), 409, 'credential_expired')
    if (this.db) {
      this.db
        .prepare('INSERT INTO pending VALUES(?,?,?)')
        .run(id, ticket.expires, seal(this.key!, id, ticket))
    } else {
      ensure(this.pending.size < 4096, 429)
      ensure(!this.pending.has(id), 409, 'stale_interaction')
      this.pending.set(id, ticket)
    }
  }
  take(id: string) {
    if (this.db) {
      const row = this.db
        .prepare('DELETE FROM pending WHERE id=? AND expiry>? RETURNING material')
        .get(id, seconds())
      if (row) return open<Pending>(this.key!, id, row.material as Uint8Array)
      return
    }
    const ticket = this.pending.get(id)
    if (!ticket || ticket.expires <= seconds()) return
    this.pending.delete(id)
    return ticket
  }

  // Scan all metadata once on startup for deposits left by an older gateway.
  // Thereafter the vault index only visits expired rows. Unknown owners and
  // unexpired in-flight claims stay isolated. Never read material here.
  private inspect(now: number) {
    const j = this.journal
    const rows = this.db
      ? (this.db
          .prepare(
            `SELECT id,expiry FROM pending WHERE (expiry,id)>(?,?) AND expiry<=?
           ORDER BY expiry,id LIMIT ?`,
          )
          .all(this.scan.expiry, this.scan.id, this.recovering ? Number.MAX_SAFE_INTEGER : now, batch) as {
          id: string
          expiry: number
        }[])
      : Array.from(this.pending, ([id, t]) => ({ id, expiry: t.expires }))
    if (this.db) {
      if (rows.length === batch) this.scan = rows[rows.length - 1]
      else {
        this.recovering = false
        this.scan = { expiry: 0, id: '' }
      }
    }
    if (!rows.length) return
    const lookup = j.db.prepare(`SELECT state,round FROM interactions WHERE id=?
      AND (state IN ('closed','denied','cancelled') OR expires<=? OR ?<=?)
      AND NOT EXISTS (SELECT 1 FROM events WHERE id='first:'||interactions.id)`)
    const due = ({ id, expiry }: { id: string; expiry: number }) => lookup.get(id, now, expiry, now)
    const stale = rows.filter(due)
    if (stale.length)
      j.write(() => {
        const present = this.db?.prepare('SELECT 1 FROM pending WHERE id=? AND expiry=?')
        for (const row of stale) {
          const i = due(row)
          if (!i || (present && !present.get(row.id, row.expiry))) continue
          if (i.state === 'ready' || i.state === 'waiting') {
            j.db.prepare('UPDATE interactions SET expires=min(expires,?) WHERE id=?').run(now, row.id)
            closeWaiting(j.db, 'expired', row.id)
          } else if (['closed', 'denied', 'cancelled', 'consumed'].includes(String(i.state))) {
            queueCleanup(j.db, row.id, Number(i.round), 'recovered')
          }
        }
      })
  }
  private sweep() {
    try {
      const j = this.journal
      j.check()
      const now = seconds()
      const expired = j.db
        .prepare("SELECT id FROM interactions WHERE state IN ('waiting','ready') AND expires<=? LIMIT ?")
        .all(now, batch)
      if (expired.length)
        j.write(() => {
          for (const row of expired) closeWaiting(j.db, 'expired', String(row.id))
        })
      this.inspect(now)
    } catch {
      // A missing witness or an offline vault cannot authorize deletion.
    }
    this.flush()
  }
  flush() {
    const j = this.journal
    try {
      const rows = j.db
        .prepare(
          `SELECT e.id,i.id AS interaction,i.round FROM events e
          JOIN interactions i ON i.id=substr(e.id,7) AND e.digest=CAST(i.round AS TEXT)
          WHERE e.id GLOB 'first:*' AND e.id>? AND i.state IN ('closed','denied','cancelled','consumed')
          ORDER BY e.id LIMIT ?`,
        )
        .all(this.cursor, batch)
      this.cursor = rows.length === batch ? String(rows[rows.length - 1].id) : ''
      if (!rows.length) return
      j.check()
      const done: typeof rows = []
      // Do not let a locked vault stall unrelated requests for a full timeout
      // per item. Both stores release their locks before touching the other.
      const erase = this.db?.prepare('DELETE FROM pending WHERE id=?')
      const present = this.db?.prepare('SELECT 1 FROM pending WHERE id=?')
      this.db?.exec('PRAGMA busy_timeout=0')
      try {
        for (const row of rows) {
          try {
            if (erase && present) {
              erase.run(row.interaction)
              if (present.get(row.interaction)) continue
            } else this.pending.delete(String(row.interaction))
            done.push(row)
          } catch {
            // No confirmation. Keep this round for retry and try the others.
          }
        }
      } finally {
        this.db?.exec('PRAGMA busy_timeout=5000')
      }
      if (done.length)
        j.write(() => {
          for (const row of done) {
            if (
              j.db.prepare('DELETE FROM events WHERE id=? AND digest=?').run(row.id, String(row.round))
                .changes
            )
              j.audit('first_cleanup_done', String(row.interaction), String(row.round))
          }
        })
    } catch {
      // A commit may already be authoritative. Retry even if the process dies
      // after vault deletion but before acknowledging that deletion.
    }
  }
  close() {
    clearInterval(this.timer)
    this.pending.clear()
    this.db?.close()
  }
}
