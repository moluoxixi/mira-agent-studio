import {
  Database,
  Failure,
  asObject,
  bool,
  changed,
  digest,
  envName,
  found,
  hash,
  id,
  ids,
  list,
  only,
  positive,
  sha256,
  string,
  type Db03Actor,
  type Db03Config,
  type Env,
  type Json,
  type Row,
  type Routes,
} from '../core/public.ts'
import { Delivery, consume, type DeliveryProof } from './delivery.ts'
import { Identity, sessionCookie } from './identity.ts'
import { Spaces } from './spaces.ts'

type Member = { tenant: string; actor: string; space: string | null; node: boolean; permissions: Set<string> }
type StaffValidator = (tenant: string, space: string, principal: string, grantId: string) => number
const staffActions = [
  'jobs.submit',
  'jobs.read',
  'jobs.upload',
  'jobs.download',
  'models.use',
  'enterprise.write',
  'enterprise.receipt',
  'knowledge.citation',
]
const a2aActions = ['jobs.submit', 'jobs.read', 'jobs.cancel', 'models.use', 'a2a.inbound']
const key = (tenant: string, actor: string) => tenant + ':' + actor
const internal = (session: string) => /^(?:staff:|a2a:|w-)/.test(session)

export class Db03Access {
  readonly db: Database
  readonly config: Db03Config
  readonly routes: Routes
  private readonly members = new Map<string, Member>()
  private readonly people = new Map<string, string>()
  private readonly workloads = new Map<string, Member>()
  private readonly events: Delivery
  private readonly auth: Identity
  private readonly spaces: Spaces
  private staffValidator?: StaffValidator
  private a2aValidator?: (actor: Db03Actor) => void

  constructor(db: Database, _env?: Env) {
    this.db = db
    this.config = db.config
    this.events = new Delivery(db.config)
    db.transaction(() => {
      for (const tenant of this.config.tenants) this.install(tenant)
    })
    this.spaces = new Spaces(db, this)
    this.routes = this.spaces.routes
    this.auth = new Identity(db, this, this.spaces)
  }
  private install(company: Json) {
    const db = this.db
    const tenant = id(company, 'tenant')
    const oidc = company.oidc === undefined ? undefined : asObject(company.oidc)
    const issuer = oidc ? string(oidc, 'issuer') : 'unbound'
    db.update('access.settingsInit', tenant)
    const previous = db.one('identity.binding', tenant)
    if (oidc) {
      const epoch = Object.hasOwn(oidc, 'epoch') ? positive(oidc, 'epoch') : 1
      const binding = hash(tenant, digest(oidc))
      if (previous && previous.text('binding_id') !== binding) {
        if (epoch <= previous.number('epoch')) throw Failure.invalid()
        db.update('identity.retire', tenant)
        db.update('identity.expire', Date.now(), tenant)
      }
      db.update('access.bindingInit', tenant, binding, issuer, epoch)
    } else if (previous) throw Failure.invalid()
    for (const raw of list(company, 'members', 100000)) {
      const user = asObject(raw)
      const actor = id(user, 'actor')
      const node = Object.hasOwn(user, 'node') && bool(user, 'node')
      const permissions = new Set<string>()
      for (const permission of list(user, 'permissions', 65535)) {
        if (
          typeof permission !== 'string' ||
          !/^[a-zA-Z][a-zA-Z0-9_.-]{1,95}$/.test(permission) ||
          permissions.has(permission)
        )
          throw Failure.invalid()
        permissions.add(permission)
      }
      const member = {
        tenant,
        actor,
        node,
        permissions,
        space: Object.hasOwn(user, 'space') ? id(user, 'space') : null,
      }
      const principal = key(tenant, actor)
      if (this.members.has(principal)) throw Failure.invalid()
      this.members.set(principal, member)
      const subject = Object.hasOwn(user, 'subject') ? string(user, 'subject') : actor
      if (!subject.trim() || subject.length > 255) throw Failure.invalid()
      if (!node)
        this.people.set(
          principal,
          Object.hasOwn(user, 'personId')
            ? hash(tenant, 'person', id(user, 'personId'))
            : hash(tenant, 'subject', issuer, subject),
        )
      if (Object.hasOwn(user, 'tokenEnv')) {
        if (!node && !this.rehearsal()) throw Failure.invalid()
        const token = this.config.environment[envName(user, 'tokenEnv')]
        if (!token || !/^[!-~]{32,}$/.test(token) || this.workloads.has(hash(token))) throw Failure.invalid()
        this.workloads.set(hash(token), member)
      }
      db.update('access.memberInit', tenant, actor, node ? 'node' : issuer, subject, Number(node))
      db.update('access.principalInit', tenant, actor, actor)
      const live = db.one('access.current', tenant, actor)
      if (
        live &&
        (subject !== live.text('subject_key') ||
          (node ? 'node' : issuer) !== live.text('issuer_key') ||
          node !== (live.number('node') === 1))
      )
        throw Failure.invalid()
    }
    for (const item of company.spaces === undefined ? [] : list(company, 'spaces', 100000)) {
      if (!this.rehearsal()) throw Failure.invalid()
      const seed = asObject(item)
      const space = id(seed, 'spaceId')
      if (!db.update('access.seedSpace', tenant, space, string(seed, 'name'))) continue
      const owner = id(seed, 'owner')
      if (!this.knownHuman(tenant, owner)) throw Failure.invalid()
      for (const actor of ids(seed, 'members', 100000)) {
        if (!this.members.has(key(tenant, actor))) throw Failure.invalid()
        db.update('access.seedMembership', tenant, space, actor, owner === actor ? 'owner' : 'member')
      }
      if (!db.one('access.space', tenant, space, owner, Date.now())) throw Failure.invalid()
    }
  }
  rehearsal() {
    return this.config.rehearsal
  }
  delivery(request: Request, kind: 'identity' | 'space' | 'a2a') {
    return this.events.authenticate(request, kind)
  }
  consume(kind: 'identity' | 'space' | 'a2a', proof: DeliveryProof) {
    consume(this.db, kind, proof)
  }
  tenantChoice(actor: Db03Actor, action: string) {
    return this.auth.tenantChoice(actor, action)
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

  authenticate(headers: Headers): Db03Actor {
    const cookie = sessionCookie(headers, this.rehearsal())
    const auth = headers.get('authorization')
    if ((auth === null) === (cookie === null)) throw Failure.unauthorized()
    let member: Member | undefined
    let identityEpoch: number
    let sessionId: string
    if (auth !== null) {
      if (!auth.startsWith('Bearer ')) throw Failure.unauthorized()
      const token = hash(auth.slice(7))
      member = this.workloads.get(token)
      if (!member) throw Failure.unauthorized()
      sessionId = 'w-' + token
      const live = this.db.one('access.current', member.tenant, member.actor)
      if (!live) throw Failure.forbidden()
      identityEpoch = live.number('identity_epoch')
    } else {
      const row = this.db.one('access.session', hash(cookie!), Date.now())
      if (!row) throw Failure.unauthorized()
      member = this.members.get(key(row.text('tenant_id'), row.text('member_id')))
      if (!member || member.node) throw Failure.unauthorized()
      sessionId = row.text('session_id')
      identityEpoch = row.number('identity_epoch')
    }
    const selected = headers.get('x-mira-space')
    let space = selected ?? member.space
    if (selected === '@personal') {
      if (member.node) throw Failure.forbidden()
      space = null
    }
    if (space !== null && !this.db.one('access.space', member.tenant, space, member.actor, Date.now())) {
      if (selected !== null) throw Failure.forbidden()
      space = null
    }
    const actor = {
      tenant: member.tenant,
      actor: member.actor,
      space,
      sessionId,
      identityEpoch,
      node: member.node,
    }
    this.permissions(actor)
    const identity = [
      headers.get('x-mira-tenant'),
      headers.get('x-mira-user'),
      headers.get('x-mira-identity-epoch'),
    ]
    if (
      identity.some((x) => x !== null) &&
      (identity[0] !== actor.tenant || identity[1] !== actor.actor || identity[2] !== String(identityEpoch))
    )
      throw Failure.unauthorized()
    return actor
  }

  permissions(actor: Db03Actor): ReadonlySet<string> {
    const member = this.members.get(key(actor.tenant, actor.actor))
    if (actor.sessionId.startsWith('staff:')) {
      const parts = actor.sessionId.split(':')
      if (!actor.space || actor.node || parts.length !== 4) throw Failure.forbidden()
      const actual = this.staff(actor.tenant, actor.space, actor.actor, parts[1])
      if (actual.sessionId !== actor.sessionId || actual.identityEpoch !== actor.identityEpoch)
        throw Failure.forbidden()
      return new Set(staffActions.filter((action) => !member || member.permissions.has(action)))
    }
    const row = this.db.one('access.current', actor.tenant, actor.actor)
    if (!member || actor.node !== member.node || !row || row.number('identity_epoch') !== actor.identityEpoch)
      throw Failure.forbidden()
    let actions = new Set(member.permissions)
    if (actor.sessionId.startsWith('a2a:')) {
      if (!this.a2aValidator || actor.node) throw Failure.forbidden()
      this.a2aValidator(actor)
      actions = new Set(a2aActions.filter((action) => actions.has(action)))
    } else if (actor.sessionId.startsWith('w-')) {
      if (this.workloads.get(actor.sessionId.slice(2)) !== member) throw Failure.unauthorized()
    } else {
      const live = this.db.one(
        'access.live',
        actor.tenant,
        actor.actor,
        actor.sessionId,
        actor.identityEpoch,
        Date.now(),
      )
      if (!live || live.number('rights_until') <= Date.now()) throw Failure.unauthorized()
      actions = new Set(
        live
          .text('granted')
          .split(',')
          .filter((action) => actions.has(action)),
      )
    }
    if (actor.space !== null) this.member(actor, actor.space)
    return actions
  }
  require(actor: Db03Actor, permission: string) {
    if (!this.permissions(actor).has(permission)) throw Failure.forbidden()
  }
  member(actor: Db03Actor, spaceId: string) {
    const row = this.db.one('access.space', actor.tenant, spaceId, actor.actor, Date.now())
    if (!row) throw Failure.forbidden()
    return row.number('membership_epoch')
  }
  eligible(tenant: string, member: string, permission: string) {
    const value = this.members.get(key(tenant, member))
    return (
      !!value &&
      !value.node &&
      value.permissions.has(permission) &&
      !!this.db.one('access.current', tenant, member)
    )
  }
  person(tenant: string, actor: string) {
    const value = this.people.get(key(tenant, actor))
    if (!value) throw Failure.forbidden()
    return value
  }
  knownHuman(tenant: string, actor: string) {
    return this.people.has(key(tenant, actor))
  }
  async refreshIfExpiring(actor: Db03Actor) {
    if (this.db.inTransaction()) throw Failure.forbidden()
    if (internal(actor.sessionId)) return
    const now = Date.now()
    const live = this.db.transaction(() =>
      this.db.one('access.live', actor.tenant, actor.actor, actor.sessionId, actor.identityEpoch, now),
    )
    if (!live) throw Failure.unauthorized()
    if (live.number('rights_until') <= now + 2000) await this.refreshPrincipal(actor)
  }
  async refreshPrincipal(actor: Db03Actor) {
    if (this.db.inTransaction()) throw Failure.forbidden()
    if (!internal(actor.sessionId)) await this.auth.refreshPrincipal(actor)
    this.db.transaction(() => this.permissions(actor))
  }
  registerStaffValidator(validate: StaffValidator) {
    if (this.staffValidator) throw Failure.invalid()
    this.staffValidator = validate
  }
  registerA2aValidator(validate: (actor: Db03Actor) => void) {
    if (this.a2aValidator) throw Failure.invalid()
    this.a2aValidator = validate
  }
  staff(tenant: string, space: string, principal: string, grantId: string): Db03Actor {
    if (!this.staffValidator || !space || !/^[a-zA-Z0-9_-]{1,96}$/.test(grantId)) throw Failure.forbidden()
    const row = this.db.one('access.current', tenant, principal)
    const relation = this.db.one('access.space', tenant, space, principal, Date.now())
    if (
      !row ||
      !relation ||
      row.number('node') !== 0 ||
      (row.text('issuer_key') !== 'staff' && !this.members.has(key(tenant, principal)))
    )
      throw Failure.forbidden()
    const grant = this.staffValidator(tenant, space, principal, grantId)
    if (!Number.isSafeInteger(grant) || grant < 1) throw Failure.forbidden()
    return {
      tenant,
      space,
      actor: principal,
      node: false,
      identityEpoch: row.number('identity_epoch'),
      sessionId: ['staff', grantId, grant, relation.number('membership_epoch')].join(':'),
    }
  }
  command<T extends object>(
    actor: Db03Actor,
    action: string,
    input: Json,
    work: () => T,
    permission = action,
    recheck?: (receipt: Json) => void,
  ): T {
    const request = id(input, 'requestId')
    return this.db.transaction(() => {
      this.require(actor, permission)
      const fingerprint = hash(
        String(actor.space),
        String(actor.identityEpoch),
        actor.space === null ? '-' : String(this.member(actor, actor.space)),
        digest(input),
      )
      const prior = this.db.one('access.receipt', actor.tenant, actor.actor, action, request)
      if (prior) {
        if (fingerprint !== prior.text('digest')) throw new Failure(409, 'SUBMISSION_CONFLICT')
        const scope = hash('command', actor.tenant, actor.actor, action, request, fingerprint)
        const receipt = this.config.secrets.open(scope, prior.bytes('receipt'), prior.text('receipt_hash'))
        recheck?.(receipt)
        return receipt as T
      }
      if (!['spaces.remove', 'spaces.mode.cancel', 'budget.correct'].includes(action))
        this.db.requireRecovery()
      const result = work()
      this.audit(actor.tenant, actor.actor, action, request, fingerprint, result)
      return result
    })
  }
  audit(tenant: string, actor: string, action: string, request: string, fingerprint: string, result: object) {
    const bytes = Buffer.from(JSON.stringify(asObject(result)))
    const scope = hash('command', tenant, actor, action, request, fingerprint)
    if (
      this.db.update(
        'access.audit',
        tenant,
        actor,
        action,
        request,
        fingerprint,
        this.config.secrets.seal(scope, bytes),
        sha256(bytes),
        Date.now(),
      ) !== 1
    )
      throw Failure.unavailable()
  }
  putContent(actor: Db03Actor, purpose: string, value: object) {
    return this.store(actor.tenant, purpose, value)
  }
  content(actor: Db03Actor, purpose: string, id: string) {
    return this.load(actor.tenant, purpose, id)
  }
  history(
    name:
      | 'access.auditList'
      | 'budget.ledger'
      | 'budget.alerts'
      | 'budget.baselines'
      | 'budget.requests'
      | 'budget.mine'
      | 'log.read',
    tenant: string,
    input: Json,
    reference: (row: Row) => string,
    ...filters: (string | number)[]
  ) {
    only(input, 'before', 'after')
    const before = Object.hasOwn(input, 'before') ? positive(input, 'before') : Number.MAX_SAFE_INTEGER
    if (!Object.hasOwn(input, 'after')) return this.db.all(name, tenant, ...filters, before)
    if (!Object.hasOwn(input, 'before')) throw Failure.invalid()
    const after = id(input, 'after')
    const same = this.db.all(name + 'At', tenant, ...filters, before)
    const index = same.findIndex((row) => reference(row) === after)
    if (index === -1) throw Failure.mismatch()
    const rows = same.slice(index + 1, index + 101)
    if (rows.length < 100)
      rows.push(...this.db.all(name, tenant, ...filters, before).slice(0, 100 - rows.length))
    return rows
  }
  store(tenant: string, purpose: string, value: object) {
    if (!purpose.trim()) throw Failure.invalid()
    const id = Database.id()
    const bytes = Buffer.from(JSON.stringify(asObject(value)))
    const payload = this.config.secrets.seal(hash('content', tenant, purpose, id), bytes)
    if (this.db.update('core.put', tenant, id, purpose, sha256(bytes), payload, Date.now()) !== 1)
      throw Failure.unavailable()
    return id
  }
  load(tenant: string, purpose: string, id: string) {
    const row = found(this.db.one('core.get', tenant, purpose, id))
    return this.config.secrets.open(
      hash('content', tenant, purpose, id),
      row.bytes('payload'),
      row.text('digest'),
    )
  }
  handover(
    actor: Db03Actor,
    kind: string,
    resourceId: string,
    from: string,
    to: string,
    revision: number,
    request: string,
  ) {
    if (!this.db.inTransaction() || revision <= 0 || !from || from === to) throw Failure.invalid()
    if (this.db.one('access.current', actor.tenant, to)?.number('node') !== 0) throw Failure.forbidden()
    const id = Database.id()
    const scope = this.putContent(actor, 'handover.scope', { kind, resourceId, from, to, revision })
    changed(
      this.db.update(
        'access.handover',
        actor.tenant,
        id,
        kind,
        resourceId,
        from,
        to,
        revision,
        actor.actor,
        request,
        scope,
        Date.now(),
      ),
    )
    return id
  }
}
