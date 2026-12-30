import { Failure, type Db03Actor, type Json } from '../core/public.ts'
import { AccessPolicy } from './access.ts'
import { Identity } from './identity.ts'
import { Spaces } from './spaces.ts'
export type { DeliveryProof } from './delivery.ts'

const internal = (session: string) => /^(?:staff:|a2a:|w-)/.test(session)

export class Db03Access extends AccessPolicy {
  private readonly spaces = new Spaces(this.db, this)
  readonly routes = this.spaces.routes
  private readonly auth = new Identity(this.db, this, this.spaces)

  tenantChoice(actor: Db03Actor, action: string) {
    return this.auth.tenantChoice(actor, action)
  }
  loginHint(request: Request) {
    return this.auth.loginHint(request)
  }
  identity(request: Request, input?: Json) {
    return this.auth.handle(request, input)
  }
  refresh(request: Request) {
    return this.auth.refresh(request)
  }
  assignment(tenant: string, space: string, assignment: string) {
    return this.auth.assignment(tenant, space, assignment)
  }
  handle(actor: Db03Actor, operation: string, input: Json) {
    return this.spaces.handle(actor, operation, input)
  }

  async refreshIfExpiring(actor: Db03Actor) {
    if (this.db.inTransaction()) throw Failure.forbidden()
    if (internal(actor.sessionId)) return
    const now = Date.now()
    const live = this.db.transaction(() =>
      this.db.access.accessLive({
        tenantId: actor.tenant,
        memberId: actor.actor,
        sessionId: actor.sessionId,
        identityEpoch: actor.identityEpoch,
        expiresMs: now,
      }),
    )
    if (!live) throw Failure.unauthorized()
    if (live.rights_until <= now + 2000) await this.refreshPrincipal(actor)
  }
  async refreshPrincipal(actor: Db03Actor) {
    if (this.db.inTransaction()) throw Failure.forbidden()
    if (!internal(actor.sessionId)) await this.auth.refreshPrincipal(actor)
    this.db.transaction(() => this.permissions(actor))
  }
}
