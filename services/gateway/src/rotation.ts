import type { DatabaseSync } from 'node:sqlite'
import { Denied, ensure, open, seal, seconds, secret, sha } from '../../shared/src/authority.ts'
import type { Principal } from './config.ts'
import type { Journal } from './journal.ts'

export interface Renewal {
  token: string
  expires: number
}
interface Grant extends Renewal {
  family: string
  credential: string
}

// The shared custodian keeps only encrypted refresh material. The gateway
// records non-redeemable, one-use generation fingerprints in its fenced
// journal. A rollback of the custodian cannot repeat an outbound refresh.
export class ReadRotation {
  readonly db: DatabaseSync
  readonly journal: Journal
  readonly key: string
  constructor(db: DatabaseSync, journal: Journal) {
    this.db = db
    this.journal = journal
    this.key = journal.cfg.sharedVault!.key
    db.exec(
      'CREATE TABLE IF NOT EXISTS rotations(domain TEXT PRIMARY KEY,expires INTEGER NOT NULL,claim TEXT,material BLOB NOT NULL) STRICT',
    )
  }
  private bind(grant: Grant) {
    const j = this.journal
    const mark = j.db.prepare('INSERT OR IGNORE INTO events VALUES(?,?,?)')
    for (const id of ['grant:' + sha(grant.token), 'member:' + grant.credential])
      ensure(mark.run(id, grant.family, seconds()).changes, 409, 'rotation_replay')
  }
  // Only promote after the original user has explicitly continued and
  // the first read was acknowledged and still permitted for delivery.
  enable(domain: string, access: string, next: Renewal, p: Principal, version: number) {
    if (next.expires <= seconds()) return
    const grant = { ...next, family: 'family:' + secret(), credential: sha(access) }
    this.journal.write(() => {
      this.journal.valid(p, version, access)
      this.bind(grant)
    })
    this.db.prepare('DELETE FROM rotations WHERE expires<=?').run(seconds())
    this.db
      .prepare('INSERT OR REPLACE INTO rotations VALUES(?,?,NULL,?)')
      .run(domain, next.expires, seal(this.key, 'rotation:' + domain, grant))
  }
  private current(p: Principal, version: number, grant: Grant) {
    const j = this.journal
    j.valid(p, version)
    ensure(
      grant.expires > seconds() &&
        !j.db.prepare('SELECT 1 FROM blocked WHERE id IN (?,?)').get(grant.credential, grant.family) &&
        j.db
          .prepare('SELECT 1 FROM events WHERE id=? AND digest=?')
          .get('grant:' + sha(grant.token), grant.family),
      403,
      'credential_revoked',
    )
  }
  async rotate(
    p: Principal,
    version: number,
    domain: string,
    issue: (refresh: string) => Promise<{ token: string; expires: number; next: string }>,
  ) {
    const j = this.journal
    ensure(
      !j.db.prepare("SELECT 1 FROM blocked WHERE id=? AND kind='refresh_unknown'").get('refresh:' + domain),
      409,
      'refresh_unknown',
    )
    const claim = secret()
    this.db.prepare('DELETE FROM rotations WHERE expires<=?').run(seconds())
    const row = this.db
      .prepare(
        'UPDATE rotations SET claim=? WHERE domain=? AND claim IS NULL AND expires>? RETURNING material',
      )
      .get(claim, domain, seconds())
    if (!row) {
      ensure(
        !this.db.prepare('SELECT 1 FROM rotations WHERE domain=? AND claim IS NOT NULL').get(domain),
        409,
        'refresh_busy',
      )
      return
    }
    let sent = false
    let previous: Grant | undefined
    try {
      const grant = open<Grant>(this.key, 'rotation:' + domain, row.material as Uint8Array)
      previous = grant
      await p.check()
      j.write(() => {
        this.current(p, version, grant)
        ensure(
          j.db
            .prepare('INSERT OR IGNORE INTO events VALUES(?,?,?)')
            .run('spent:' + sha(grant.token), grant.family, seconds()).changes,
          409,
          'rotation_replay',
        )
        j.audit('refresh_started', domain)
      })
      sent = true
      const result = await issue(grant.token)
      sent = false
      await p.check()
      const next = { ...grant, token: result.next, credential: sha(result.token) }
      j.write(() => {
        this.current(p, version, grant)
        j.valid(p, version, result.token)
        this.bind(next)
        j.audit('refresh_rotated', domain)
      })
      ensure(
        this.db
          .prepare('UPDATE rotations SET material=?,claim=NULL WHERE domain=? AND claim=?')
          .run(seal(this.key, 'rotation:' + domain, next), domain, claim).changes,
        409,
        'rotation_superseded',
      )
      return { token: result.token, expires: Math.min(result.expires, grant.expires) }
    } catch (error) {
      // A missing response may have consumed the grant. Never release the
      // old generation for retry or replace a more recent explicit consent.
      const uncertain = sent && error instanceof Denied && error.status >= 500
      j.write(() => {
        if (uncertain)
          j.db
            .prepare("INSERT OR IGNORE INTO blocked VALUES(?,'refresh_unknown',?)")
            .run('refresh:' + domain, seconds())
        if (previous)
          j.db.prepare("INSERT OR IGNORE INTO blocked VALUES(?,'rotation',?)").run(previous.family, seconds())
        j.audit('refresh_stopped', domain)
      })
      this.db.prepare('DELETE FROM rotations WHERE domain=? AND claim=?').run(domain, claim)
      if (uncertain) throw new Denied(409, 'refresh_unknown')
      throw error
    }
  }
}
