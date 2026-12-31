import type { BoundStatements } from '../core/public.ts'
import { space, type Actor, type Views } from '../core/public.ts'
import { CreationStore } from './store.generated.ts'

export class PlanHistory {
  readonly #creationStore: CreationStore

  constructor(db: BoundStatements) {
    this.#creationStore = new CreationStore(db)
  }

  pinned(a: Actor, actor: string, draftId: string) {
    return this.#creationStore.matchingDraft({ tenantId: a.tenant, spaceId: space(a), actor, draftId })
  }
  current(a: Actor, actor: string, pin: Views['MatchingDraftView']) {
    const row = this.#creationStore.creationGet({
      tenantId: a.tenant,
      spaceId: space(a),
      actor,
      creationId: pin.creation_id,
      identityEpoch: pin.identity_epoch,
      membershipEpoch: pin.membership_epoch,
    })
    return !!row && row.revision === pin.creation_revision && row.phase !== 'cancelled'
  }
}
