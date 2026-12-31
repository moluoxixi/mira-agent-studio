import { type Access } from '../access/public.ts'
import type { BoundStatements } from '../core/public.ts'
import { changed, Failure, requiredColumn, type Actor, type Views } from '../core/public.ts'
import { ReleaseStore } from './store.generated.ts'

export function requireSponsor(grants: ReleaseStore, access: Access, basis: Views['GrantGetView']) {
  if (basis.sponsor_space == null) return
  const tenant = basis.tenant_id,
    who = basis.sponsor_member
  if (
    typeof who !== 'string' ||
    basis.sponsor_revoked != null ||
    !access.eligible(tenant, who, 'grants.sponsor')
  )
    throw Failure.forbidden()
  const member = grants.grantMember({ tenantId: tenant, spaceId: basis.sponsor_space, memberId: who })
  if (
    !member ||
    member.role === 'member' ||
    member.identity_epoch !== basis.sponsor_identity ||
    member.membership_epoch !== basis.sponsor_epoch
  )
    throw Failure.forbidden()
}

export class Funding {
  readonly #releaseStore: ReleaseStore

  constructor(db: BoundStatements) {
    this.#releaseStore = new ReleaseStore(db)
  }

  // Payer identities only select the ledger. They must never carry the consumer's access session.
  payer(access: Access, consumer: Actor, basis: Views['GrantGetView'] | undefined, now: number): Actor {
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
    requireSponsor(this.#releaseStore, access, basis)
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

  basis(tenantId: string, basisId: string) {
    return this.#releaseStore.grantGet({ tenantId, basisId })
  }

  pin(producer: Actor, originKey: string, basis: Views['GrantGetView']) {
    changed(
      this.#releaseStore.grantFund({
        tenantId: producer.tenant,
        originKey,
        basisId: basis.basis_id,
        basisRevision: basis.revision,
        producerSpace: producer.space,
      }),
    )
  }

  funding(tenantId: string, originKey: string) {
    return this.#releaseStore.grantFunding({ tenantId, originKey })
  }
}
