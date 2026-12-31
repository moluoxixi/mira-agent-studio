import { Failure, type Actor, type Json } from '../core/public.ts'
import { AccessPolicy } from './access.ts'
import { Identity } from './identity.ts'
import { Spaces } from './spaces.ts'
export type { DeliveryProof } from './delivery.ts'
export { openJournal } from './journal.ts'

const internal = (session: string) => /^(?:staff:|a2a:|w-)/.test(session)

export class Access extends AccessPolicy {
  private readonly spaces = new Spaces(this.db, this)
  readonly routes = this.spaces.routes
  private readonly auth = new Identity(this.db, this, this.spaces)

  tenantChoice(actor: Actor, action: string) {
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
  handle(actor: Actor, operation: string, input: Json) {
    return this.spaces.handle(actor, operation, input)
  }

  async refreshIfExpiring(actor: Actor) {
    if (this.db.inTransaction()) throw Failure.forbidden()
    if (internal(actor.sessionId)) return
    const now = Date.now()
    const live = this.db.transaction(() => this.live(actor, now))
    if (!live) throw Failure.unauthorized()
    if (live.rights_until <= now + 2000) await this.refreshPrincipal(actor)
  }
  async refreshPrincipal(actor: Actor) {
    if (this.db.inTransaction()) throw Failure.forbidden()
    if (!internal(actor.sessionId)) await this.auth.refreshPrincipal(actor)
    this.db.transaction(() => this.permissions(actor))
  }
}
