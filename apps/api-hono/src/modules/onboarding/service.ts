import type { Access } from '../access/public.ts'
import {
  Failure,
  bool,
  changed,
  found,
  id,
  positive,
  shape,
  space,
  type Actor,
  type Database,
  type Json,
  type Routes,
} from '../core/public.ts'
import { management, type Enterprise } from '../enterprise/public.ts'
import { OnboardingStore } from './store.generated.ts'

// A local reservation is not a successful publication. The gateway owns the version and receipt.
export class Onboarding {
  readonly #onboardingStore: OnboardingStore
  static readonly ROUTES: Routes = {
    onboarding: [
      'importTools',
      'verifyTools',
      'publishService',
      'readResult',
      'retireService',
      'reviewOrder',
    ],
  }
  private readonly db: Database
  private readonly access: Access
  private readonly enterprise: Enterprise

  constructor(db: Database, access: Access, enterprise: Enterprise) {
    this.#onboardingStore = new OnboardingStore(db)
    this.db = db
    this.access = access
    this.enterprise = enterprise
  }

  private scope(a: Actor, requestId: string) {
    const spaceId = space(a)
    return {
      tenantId: a.tenant,
      spaceId,
      actor: a.actor,
      requestId,
      identityEpoch: a.identityEpoch,
      membershipEpoch: this.access.member(a, spaceId),
    }
  }
  private require(a: Actor, operation: string, input: Json) {
    this.access.require(a, operation)
    this.access.require(a, 'enterprise.read')
    if (operation === 'onboarding.verifyTools' && 'imported' in input)
      this.access.require(a, 'onboarding.importTools')
    if (
      operation === 'onboarding.reviewOrder' ||
      (operation === 'onboarding.readResult' && 'callId' in input)
    ) {
      this.access.require(a, 'onboarding.reviewOrder')
      if (operation === 'onboarding.readResult') shape(input, 'callId')
      else shape(input, 'requestId', 'expectedRevision', 'decision', 'digest', 'callId')
      this.access.require(a, 'enterprise.review')
      return
    }
    if (operation === 'onboarding.readResult') {
      if ('requestId' in input) {
        shape(input, 'requestId')
        const row = found(this.#onboardingStore.onboardingRequest(this.scope(a, id(input, 'requestId'))))
        this.access.require(a, 'onboarding.' + row.operation)
        if (row.operation === 'reviewOrder') {
          this.access.require(a, 'enterprise.review')
          return
        }
      } else if ('sources' in input) {
        shape(input, 'sources')
        if (!bool(input, 'sources')) throw Failure.invalid()
      } else {
        if ('serviceId' in input) {
          shape(input, 'serviceId', 'version')
          id(input, 'serviceId')
          positive(input, 'version')
        } else shape(input)
        return
      }
    }
    const right = management(this.access.permissions(a)).get('tools.manage')
    if (!right) throw Failure.forbidden()
    this.access.require(a, right)
  }

  async handle(a: Actor, operation: string, input: Json) {
    const endpoint = this.enterprise.endpoint(a)
    const op = operation.slice('onboarding.'.length)
    if (op !== 'readResult') {
      const requestId = id(input, 'requestId')
      this.access.command(
        a,
        operation,
        input,
        () => {
          this.require(a, operation, input)
          const scope = this.scope(a, requestId)
          if (this.#onboardingStore.onboardingRequest(scope)) throw new Failure(409, 'SUBMISSION_CONFLICT')
          changed(this.#onboardingStore.onboardingReserve({ ...scope, operation: op, createdMs: Date.now() }))
          return { requestId }
        },
        operation,
        () => this.require(a, operation, input),
      )
    }
    const request = this.db.transaction(() => {
      this.require(a, operation, input)
      const base = {
        ...endpoint.context(a),
        identityEpoch: a.identityEpoch,
        membershipEpoch: this.access.member(a, space(a)),
      }
      if (op === 'reviewOrder' || (op === 'readResult' && 'callId' in input)) {
        const callId = id(input, 'callId'),
          tenantId = a.tenant,
          spaceId = space(a)
        const row = found(this.enterprise.callForReview({ tenantId, callId }))
        if (
          spaceId !== row.space_id ||
          endpoint.client !== row.installation_ref ||
          !row.intent_ref ||
          row.state !== 'ready'
        )
          throw Failure.invisible()
        const pending = found(
          this.#onboardingStore.onboardingPending({
            tenantId,
            spaceId,
            callId,
            intentRef: row.intent_ref,
            nowMs: Date.now(),
          }),
        )
        const order = this.access.content(a, 'onboarding-order', pending.order_ref)
        if (op === 'readResult') return { ...base, op: 'readReview', input: order }
        const { requestId, expectedRevision, digest, decision } = input
        return { ...base, op, input: { requestId, expectedRevision, digest, decision, order } }
      }
      return { ...base, op, input }
    })
    const result = await endpoint.post('onboarding', request)
    return this.db.transaction(() => {
      this.require(a, operation, input)
      if (this.access.member(a, space(a)) !== request.membershipEpoch) throw Failure.forbidden()
      return result
    })
  }
}
