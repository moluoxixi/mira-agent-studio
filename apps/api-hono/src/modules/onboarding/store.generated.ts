// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  OnboardingRequestView: { operation: 'text' },
  OnboardingPendingView: { order_ref: 'text' },
} as const

export class OnboardingStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  onboardingRequest(q: Readonly<{ tenantId: string, spaceId: string, actor: string, requestId: string, identityEpoch: number, membershipEpoch: number }>) {
    return this.#db.readBound('onboarding.request', 'tenant text text text int int', [q.tenantId, q.spaceId, q.actor, q.requestId, q.identityEpoch, q.membershipEpoch], views.OnboardingRequestView)
  }
  onboardingReserve(q: Readonly<{ tenantId: string, spaceId: string, actor: string, requestId: string, identityEpoch: number, membershipEpoch: number, operation: string, createdMs: number }>) {
    return this.#db.writeBound('onboarding.reserve', 'tenant text text text int int text int', [q.tenantId, q.spaceId, q.actor, q.requestId, q.identityEpoch, q.membershipEpoch, q.operation, q.createdMs])
  }
  onboardingPending(q: Readonly<{ tenantId: string, spaceId: string, callId: string, intentRef: string, nowMs: number }>) {
    return this.#db.readBound('onboarding.pending', 'tenant text text text int', [q.tenantId, q.spaceId, q.callId, q.intentRef, q.nowMs], views.OnboardingPendingView)
  }
  onboardingCapture(q: Readonly<{ tenantId: string, spaceId: string, callId: string, intentRef: string, orderRef: string, expiresMs: number }>) {
    return this.#db.writeBound('onboarding.capture', 'tenant text text text text int', [q.tenantId, q.spaceId, q.callId, q.intentRef, q.orderRef, q.expiresMs])
  }
}
