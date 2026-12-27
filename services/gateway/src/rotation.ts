import { installRotations } from './schema.ts'
import { gatewayQueries } from './repository.generated.ts'
import type { Connection } from '../../shared/src/repository.ts'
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
  readonly db: Connection
  readonly journal: Journal
  readonly key: string
  constructor(db: Connection, journal: Journal) {
    this.db = db
    this.journal = journal
    this.key = journal.cfg.sharedVault!.key
    installRotations(db)
  }
  private bind(grant: Grant) {
    const j = this.journal
    const mark = gatewayQueries(j.db).addEvents
    for (const id of ['grant:' + sha(grant.token), 'member:' + grant.credential])
      ensure(mark({ id, digest: grant.family, received: seconds() }).changes, 409, 'rotation_replay')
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
    gatewayQueries(this.db).removeRotations({ expires: seconds() })
    gatewayQueries(this.db).saveRotations({
      domain,
      expires: next.expires,
      material: seal(this.key, 'rotation:' + domain, grant),
    })
  }
  private current(p: Principal, version: number, grant: Grant) {
    const j = this.journal
    j.valid(p, version)
    ensure(
      grant.expires > seconds() &&
        !gatewayQueries(j.db).hasBlockedById({ id: grant.credential, family: grant.family }) &&
        gatewayQueries(j.db).hasEventsByIdDigest({ id: 'grant:' + sha(grant.token), digest: grant.family }),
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
    ensure(!gatewayQueries(j.db).hasBlockedByIdKind({ id: 'refresh:' + domain }), 409, 'refresh_unknown')
    const claim = secret()
    gatewayQueries(this.db).removeRotations({ expires: seconds() })
    const row = gatewayQueries(this.db).updateRotationsClaimByDomainClaim({
      claim,
      domain,
      expires: seconds(),
    })
    if (!row) {
      ensure(!gatewayQueries(this.db).hasRotationsByDomainClaim({ domain }), 409, 'refresh_busy')
      return
    }
    let sent = false
    let previous: Grant | undefined
    try {
      const grant = open<Grant>(this.key, 'rotation:' + domain, row.material)
      previous = grant
      await p.check()
      j.write(() => {
        this.current(p, version, grant)
        ensure(
          gatewayQueries(j.db).addEvents({
            id: 'spent:' + sha(grant.token),
            digest: grant.family,
            received: seconds(),
          }).changes,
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
        gatewayQueries(this.db).updateRotationsMaterialClaimByDomainClaim({
          material: seal(this.key, 'rotation:' + domain, next),
          domain,
          claim,
        }).changes,
        409,
        'rotation_superseded',
      )
      return { token: result.token, expires: Math.min(result.expires, grant.expires) }
    } catch (error) {
      // A missing response may have consumed the grant. Never release the
      // old generation for retry or replace a more recent explicit consent.
      const uncertain = sent && error instanceof Denied && error.status >= 500
      j.write(() => {
        if (uncertain) gatewayQueries(j.db).addBlocked({ id: 'refresh:' + domain, at: seconds() })
        if (previous) gatewayQueries(j.db).addBlockedForRotate({ id: previous.family, at: seconds() })
        j.audit('refresh_stopped', domain)
      })
      gatewayQueries(this.db).removeRotationsByDomainClaim({ domain, claim })
      if (uncertain) throw new Denied(409, 'refresh_unknown')
      throw error
    }
  }
}
