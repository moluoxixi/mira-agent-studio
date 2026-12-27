import { Failure, type Database, type Db03Actor, type Row } from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'

export function requireSponsor(db: Database, access: Db03Access, basis: Row) {
  if (basis.fields.sponsor_space == null) return
  const tenant = basis.text('tenant_id'),
    who = basis.fields.sponsor_member
  if (
    typeof who !== 'string' ||
    basis.fields.sponsor_revoked != null ||
    !access.eligible(tenant, who, 'grants.sponsor')
  )
    throw Failure.forbidden()
  const member = db.one('grant.member', tenant, basis.text('sponsor_space'), who)
  if (
    !member ||
    member.text('role') === 'member' ||
    member.number('identity_epoch') !== basis.number('sponsor_identity') ||
    member.number('membership_epoch') !== basis.number('sponsor_epoch')
  )
    throw Failure.forbidden()
}

// Payer identities only select the ledger. They must never carry the consumer's access session.
export function payer(
  db: Database,
  access: Db03Access,
  consumer: Db03Actor,
  basis: Row | undefined,
  now: number,
): Db03Actor {
  if (!basis) return consumer
  const { tenant } = consumer,
    state = basis.text('state')
  const finishing =
    state === 'stopped' && basis.fields.finish_until != null && now < basis.number('finish_until')
  if (
    basis.text('target_id') !== (basis.text('target_kind') === 'member' ? consumer.actor : consumer.space) ||
    !(state === 'active' || finishing) ||
    basis.text('policy_state') !== 'active' ||
    basis.text('grant_state') !== 'active' ||
    basis.text('release_state') !== 'active' ||
    basis.text('review_state') !== 'approved' ||
    now < basis.number('valid_from') ||
    now >= basis.number('expires_ms')
  )
    throw Failure.forbidden()
  requireSponsor(db, access, basis)
  if (basis.fields.sponsor_space != null)
    return {
      tenant,
      actor: basis.text('sponsor_member'),
      space: basis.text('sponsor_space'),
      sessionId: '',
      identityEpoch: basis.number('sponsor_identity'),
      node: false,
    }
  if (basis.text('payer') === 'source')
    return {
      tenant,
      actor: basis.text('publisher'),
      space: basis.text('source'),
      sessionId: '',
      identityEpoch: 0,
      node: false,
    }
  return consumer
}
