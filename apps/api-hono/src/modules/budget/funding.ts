import type { Views } from '../core/public.ts'
import { requiredColumn, Failure, type Database, type Db03Actor } from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'

export function requireSponsor(db: Database, access: Db03Access, basis: Views['GrantGetView']) {
  if (basis.sponsor_space == null) return
  const tenant = basis.tenant_id,
    who = basis.sponsor_member
  if (
    typeof who !== 'string' ||
    basis.sponsor_revoked != null ||
    !access.eligible(tenant, who, 'grants.sponsor')
  )
    throw Failure.forbidden()
  const member = db.release.grantMember({ tenantId: tenant, spaceId: basis.sponsor_space, memberId: who })
  if (
    !member ||
    member.role === 'member' ||
    member.identity_epoch !== basis.sponsor_identity ||
    member.membership_epoch !== basis.sponsor_epoch
  )
    throw Failure.forbidden()
}

// Payer identities only select the ledger. They must never carry the consumer's access session.
export function payer(
  db: Database,
  access: Db03Access,
  consumer: Db03Actor,
  basis: Views['GrantGetView'] | undefined,
  now: number,
): Db03Actor {
  if (!basis) return consumer
  const { tenant } = consumer,
    state = basis.state
  const finishing = state === 'stopped' && basis.finish_until != null && now < basis.finish_until
  if (
    basis.target_id !== (basis.target_kind === 'member' ? consumer.actor : consumer.space) ||
    !(state === 'active' || finishing) ||
    basis.policy_state !== 'active' ||
    basis.grant_state !== 'active' ||
    basis.release_state !== 'active' ||
    basis.review_state !== 'approved' ||
    now < basis.valid_from ||
    now >= basis.expires_ms
  )
    throw Failure.forbidden()
  requireSponsor(db, access, basis)
  if (basis.sponsor_space != null)
    return {
      tenant,
      actor: requiredColumn(basis.sponsor_member),
      space: basis.sponsor_space,
      sessionId: '',
      identityEpoch: requiredColumn(basis.sponsor_identity),
      node: false,
    }
  if (basis.payer === 'source')
    return {
      tenant,
      actor: basis.publisher,
      space: basis.source,
      sessionId: '',
      identityEpoch: 0,
      node: false,
    }
  return consumer
}
