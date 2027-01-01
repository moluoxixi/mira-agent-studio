import type { BoundStatements } from '../core/public.ts'
import { changed, found, space, type Actor } from '../core/public.ts'
import { ContentStore } from './store.generated.ts'

export class Publication {
  readonly #contentStore: ContentStore

  constructor(db: BoundStatements) {
    this.#contentStore = new ContentStore(db)
  }

  requireActiveSpace(q: Readonly<{ tenantId: string; spaceId: string }>) {
    found(this.#contentStore.catalogActive(q))
  }

  submit(a: Actor, reviewId: string, kind: string, target: string, digest: string, submittedMs: number) {
    changed(
      this.#contentStore.reviewStart({
        tenantId: a.tenant,
        reviewId,
        spaceId: space(a),
        kind,
        target,
        digest,
        author: a.actor,
        submittedMs,
      }),
    )
  }
  decide(a: Actor, reviewId: string, kind: string, digest: string, state: string, decidedMs: number) {
    changed(
      this.#contentStore.reviewDecide({
        state,
        reviewer: a.actor,
        decidedMs,
        tenantId: a.tenant,
        spaceId: space(a),
        reviewId,
        kind,
        digest,
        author: a.actor,
      }),
    )
  }
  propose(
    a: Actor,
    policyId: string,
    grantId: string,
    resourceKind: string,
    resourceId: string,
    action: string,
    targetKind: string,
    targetId: string,
    validFrom: number,
    expiresMs: number,
  ) {
    const base = { tenantId: a.tenant, policyId, state: 'pending' }
    changed(this.#contentStore.policyStart({ ...base, resourceKind, resourceId, action }))
    changed(this.#contentStore.policyGrant({ ...base, grantId, targetKind, targetId, validFrom, expiresMs }))
  }
  transition(
    a: Actor,
    policyId: string,
    policyRev: number,
    grantId: string,
    grantRev: number,
    previousState: string,
    state: string,
  ) {
    const base = { tenantId: a.tenant, state, previousState }
    changed(this.#contentStore.policyChange({ ...base, policyId, policyRev }))
    changed(this.#contentStore.policyChangeGrant({ ...base, grantId, grantRev }))
  }
}
