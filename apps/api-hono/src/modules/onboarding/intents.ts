import type { BoundStatements } from '../core/public.ts'
import { changed, space, type Actor } from '../core/public.ts'
import { OnboardingStore } from './store.generated.ts'

export class OrderIntents {
  readonly #onboardingStore: OnboardingStore

  constructor(db: BoundStatements) {
    this.#onboardingStore = new OnboardingStore(db)
  }

  capture(a: Actor, callId: string, intentRef: string, orderRef: string, expiresMs: number) {
    changed(
      this.#onboardingStore.onboardingCapture({
        tenantId: a.tenant,
        spaceId: space(a),
        callId,
        intentRef,
        orderRef,
        expiresMs,
      }),
    )
  }
  pending(a: Actor, callId: string, intentRef: string, nowMs: number) {
    return (
      this.#onboardingStore.onboardingPending({
        tenantId: a.tenant,
        spaceId: space(a),
        callId,
        intentRef,
        nowMs,
      })?.order_ref ?? null
    )
  }
}
