import { gatewayQueries } from './repository.generated.ts'
import { configureVault, hasVault, installVault, openVault, tryVault, waitForVault } from './vault-schema.ts'
import { vaultQueries } from './vault-repository.generated.ts'
import { existsSync } from 'node:fs'
import type { Connection } from '../../shared/src/repository.ts'
import { ensure, open, seal, seconds } from '../../shared/src/authority.ts'
import { closeWaiting, queueCleanup } from './first-cleanup.ts'
import type { Journal } from './journal.ts'
import type { Renewal } from './rotation.ts'

export type Ticket = { token: string; expires: number; domain: string; until: number }
export type Pending = Ticket & { renewal?: Renewal }
const batch = 64

// Only a successful claim reads the ciphertext. Closing a round records an
// obligation in the fenced journal, then deletes by id after commit.
export class FirstUse {
  private readonly pending = new Map<string, Pending>()
  readonly db?: Connection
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
      const used = gatewayQueries(journal.db).hasInteractions({})
      ensure(!used || existsSync(shared.path), 503, 'vault_unavailable')
      this.db = openVault(shared.path)
      try {
        configureVault(this.db)
        if (used) ensure(hasVault(this.db), 503, 'vault_unavailable')
        installVault(this.db)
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
      vaultQueries(this.db).addPending({ id, expiry: ticket.expires, material: seal(this.key!, id, ticket) })
    } else {
      ensure(this.pending.size < 4096, 429)
      ensure(!this.pending.has(id), 409, 'stale_interaction')
      this.pending.set(id, ticket)
    }
  }
  take(id: string) {
    if (this.db) {
      const row = vaultQueries(this.db).removePendingById({ id, expiry: seconds() })
      if (row) return open<Pending>(this.key!, id, row.material)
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
      ? vaultQueries(this.db).listPendingIdExpiry({
          expiry: this.scan.expiry,
          id: this.scan.id,
          expiryAlternative: this.recovering ? Number.MAX_SAFE_INTEGER : now,
          take: batch,
        })
      : Array.from(this.pending, ([id, t]) => ({ id, expiry: t.expires }))
    if (this.db) {
      if (rows.length === batch) this.scan = rows[rows.length - 1]
      else {
        this.recovering = false
        this.scan = { expiry: 0, id: '' }
      }
    }
    if (!rows.length) return
    const due = (items: typeof rows) => {
      const matches = []
      for (let start = 0; start < items.length; start += batch) {
        const deposits = JSON.stringify(items.slice(start, start + batch), ['id', 'expiry'])
        matches.push(...gatewayQueries(j.db).listDueDeposits({ deposits, now }))
      }
      return matches
    }
    const stale = due(rows)
    if (stale.length)
      j.write(() => {
        const present = this.db && vaultQueries(this.db).hasPendingByIdExpiry
        for (const { id, expiry, state, round } of due(stale)) {
          if (present ? !present({ id, expiry }) : this.pending.get(id)?.expires !== expiry) continue
          if (state === 'ready' || state === 'waiting') {
            gatewayQueries(j.db).updateInteractionsExpiresById({ now, id })
            closeWaiting(j.db, 'expired', id)
          } else if (['closed', 'denied', 'cancelled', 'consumed'].includes(state)) {
            queueCleanup(j.db, id, round, 'recovered')
          }
        }
      })
  }
  private sweep() {
    try {
      const j = this.journal
      j.check()
      const now = seconds()
      const expired = gatewayQueries(j.db).listInteractionsIdByState({ expires: now, take: batch })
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
      const rows = gatewayQueries(j.db).listEventsByState({ id: this.cursor, take: batch })
      this.cursor = rows.length === batch ? String(rows[rows.length - 1].id) : ''
      if (!rows.length) return
      j.check()
      const done: typeof rows = []
      // Do not let a locked vault stall unrelated requests for a full timeout
      // per item. Both stores release their locks before touching the other.
      const erase = this.db && vaultQueries(this.db).removePendingByIdForFlush
      const present = this.db && vaultQueries(this.db).hasPendingById
      tryVault(this.db)
      try {
        for (const row of rows) {
          try {
            if (erase && present) {
              erase({ id: row.interaction })
              if (present({ id: row.interaction })) continue
            } else this.pending.delete(String(row.interaction))
            done.push(row)
          } catch {
            // No confirmation. Keep this round for retry and try the others.
          }
        }
      } finally {
        waitForVault(this.db)
      }
      if (done.length)
        j.write(() => {
          for (const row of done) {
            if (
              gatewayQueries(j.db).removeEventsByIdDigest({ id: row.id, digest: String(row.round) }).changes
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
