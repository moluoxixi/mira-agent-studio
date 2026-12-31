import {
  Database,
  Failure,
  SealedContent,
  asObject,
  bool,
  changed,
  digest,
  envName,
  hash,
  id,
  ids,
  list,
  only,
  positive,
  sha256,
  string,
  type Actor,
  type ControlConfig,
  type Json,
} from '../core/public.ts'
import { Delivery, consume, type DeliveryProof } from './delivery.ts'
import { AccessStore } from './store.generated.ts'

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

export function cookie(headers: Headers, name: string) {
  const values = (headers.get('cookie') ?? '')
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x.startsWith(name + '='))
  if (values.length > 1) throw Failure.unauthorized()
  return values.length === 1 ? values[0].slice(name.length + 1) : null
}
export function sessionCookie(headers: Headers, rehearsal: boolean) {
  const secure = cookie(headers, '__Host-mira')
  const local = cookie(headers, 'mira_db03')
  if (local !== null && (secure !== null || !rehearsal)) throw Failure.unauthorized()
  return secure ?? local
}

export class AccessPolicy {
  readonly #accessStore: AccessStore
  readonly db: Database
  private readonly sealed: SealedContent
  readonly config: ControlConfig
  private readonly members = new Map<string, Member>()
  private readonly people = new Map<string, string>()
  private readonly workloads = new Map<string, Member>()
  private readonly events: Delivery
  private staffValidator?: StaffValidator
  private a2aValidator?: (actor: Actor) => void

  constructor(db: Database) {
    this.#accessStore = new AccessStore(db)
    this.sealed = new SealedContent(db, db.config)
    this.db = db
    this.config = db.config
    this.events = new Delivery(db.config)
    db.transaction(() => {
      for (const tenant of this.config.tenants) this.install(tenant)
    })
  }
  private install(company: Json) {
    const tenant = id(company, 'tenant')
    const oidc = company.oidc === undefined ? undefined : asObject(company.oidc)
    const issuer = oidc ? string(oidc, 'issuer') : 'unbound'
    this.#accessStore.accessSettingsInit({ tenantId: tenant })
    const previous = this.#accessStore.identityBinding({ tenantId: tenant })
    if (oidc) {
      const epoch = Object.hasOwn(oidc, 'epoch') ? positive(oidc, 'epoch') : 1
      const binding = hash(tenant, digest(oidc))
      if (previous && previous.binding_id !== binding) {
        if (epoch <= previous.epoch) throw Failure.invalid()
        this.#accessStore.identityRetire({ tenantId: tenant })
        this.#accessStore.identityExpire({ revokedMs: Date.now(), tenantId: tenant })
      }
      this.#accessStore.accessBindingInit({ tenantId: tenant, bindingId: binding, issuerKey: issuer, epoch })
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
      this.#accessStore.accessMemberInit({
        tenantId: tenant,
        memberId: actor,
        issuerKey: node ? 'node' : issuer,
        subjectKey: subject,
        node: Number(node),
      })
      this.#accessStore.accessPrincipalInit({ tenantId: tenant, principalId: actor, memberId: actor })
      const live = this.#accessStore.accessCurrent({ tenantId: tenant, memberId: actor })
      if (
        live &&
        (subject !== live.subject_key ||
          (node ? 'node' : issuer) !== live.issuer_key ||
          node !== (live.node === 1))
      )
        throw Failure.invalid()
    }
    for (const item of company.spaces === undefined ? [] : list(company, 'spaces', 100000)) {
      if (!this.rehearsal()) throw Failure.invalid()
      const seed = asObject(item)
      const space = id(seed, 'spaceId')
      if (
        !this.#accessStore.accessSeedSpace({ tenantId: tenant, spaceId: space, name: string(seed, 'name') })
      )
        continue
      const owner = id(seed, 'owner')
      if (!this.knownHuman(tenant, owner)) throw Failure.invalid()
      for (const actor of ids(seed, 'members', 100000)) {
        if (!this.members.has(key(tenant, actor))) throw Failure.invalid()
        this.#accessStore.accessSeedMembership({
          tenantId: tenant,
          spaceId: space,
          memberId: actor,
          role: owner === actor ? 'owner' : 'member',
        })
      }
      if (
        !this.#accessStore.accessSpace({
          tenantId: tenant,
          spaceId: space,
          memberId: owner,
          validUntil: Date.now(),
        })
      )
        throw Failure.invalid()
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
  authenticate(headers: Headers): Actor {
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
      const live = this.#accessStore.accessCurrent({ tenantId: member.tenant, memberId: member.actor })
      if (!live) throw Failure.forbidden()
      identityEpoch = live.identity_epoch
    } else {
      const row = this.#accessStore.accessSession({ tokenHash: hash(cookie!), expiresMs: Date.now() })
      if (!row) throw Failure.unauthorized()
      member = this.members.get(key(row.tenant_id, row.member_id))
      if (!member || member.node) throw Failure.unauthorized()
      sessionId = row.session_id
      identityEpoch = row.identity_epoch
    }
    const selected = headers.get('x-mira-space')
    let space = selected ?? member.space
    if (selected === '@personal') {
      if (member.node) throw Failure.forbidden()
      space = null
    }
    if (
      space !== null &&
      !this.#accessStore.accessSpace({
        tenantId: member.tenant,
        spaceId: space,
        memberId: member.actor,
        validUntil: Date.now(),
      })
    ) {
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

  permissions(actor: Actor): ReadonlySet<string> {
    const member = this.members.get(key(actor.tenant, actor.actor))
    if (actor.sessionId.startsWith('staff:')) {
      const parts = actor.sessionId.split(':')
      if (!actor.space || actor.node || parts.length !== 4) throw Failure.forbidden()
      const actual = this.staff(actor.tenant, actor.space, actor.actor, parts[1])
      if (actual.sessionId !== actor.sessionId || actual.identityEpoch !== actor.identityEpoch)
        throw Failure.forbidden()
      return new Set(staffActions.filter((action) => !member || member.permissions.has(action)))
    }
    const row = this.#accessStore.accessCurrent({ tenantId: actor.tenant, memberId: actor.actor })
    if (!member || actor.node !== member.node || !row || row.identity_epoch !== actor.identityEpoch)
      throw Failure.forbidden()
    let actions = new Set(member.permissions)
    if (actor.sessionId.startsWith('a2a:')) {
      if (!this.a2aValidator || actor.node) throw Failure.forbidden()
      this.a2aValidator(actor)
      actions = new Set(a2aActions.filter((action) => actions.has(action)))
    } else if (actor.sessionId.startsWith('w-')) {
      if (this.workloads.get(actor.sessionId.slice(2)) !== member) throw Failure.unauthorized()
    } else {
      const live = this.live(actor, Date.now())
      if (!live || live.rights_until <= Date.now()) throw Failure.unauthorized()
      actions = new Set(live.granted.split(',').filter((action) => actions.has(action)))
    }
    if (actor.space !== null) this.member(actor, actor.space)
    return actions
  }
  protected live(actor: Actor, expiresMs: number) {
    return this.#accessStore.accessLive({
      tenantId: actor.tenant,
      memberId: actor.actor,
      sessionId: actor.sessionId,
      identityEpoch: actor.identityEpoch,
      expiresMs,
    })
  }

  require(actor: Actor, permission: string) {
    if (!this.permissions(actor).has(permission)) throw Failure.forbidden()
  }
  member(actor: Actor, spaceId: string) {
    const row = this.#accessStore.accessSpace({
      tenantId: actor.tenant,
      spaceId,
      memberId: actor.actor,
      validUntil: Date.now(),
    })
    if (!row) throw Failure.forbidden()
    return row.membership_epoch
  }
  // Only after the caller verifies the live membership and identity in the same transaction.
  configuredForMember(tenant: string, member: string, rights: readonly string[]) {
    const account = this.members.get(key(tenant, member))
    return !!account && !account.node && rights.every((right) => account.permissions.has(right))
  }
  eligible(tenant: string, member: string, permission: string) {
    return (
      this.configuredForMember(tenant, member, [permission]) &&
      !!this.#accessStore.accessCurrent({ tenantId: tenant, memberId: member })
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
  registerStaffValidator(validate: StaffValidator) {
    if (this.staffValidator) throw Failure.invalid()
    this.staffValidator = validate
  }
  registerA2aValidator(validate: (actor: Actor) => void) {
    if (this.a2aValidator) throw Failure.invalid()
    this.a2aValidator = validate
  }
  staff(tenant: string, space: string, principal: string, grantId: string): Actor {
    if (!this.staffValidator || !space || !/^[a-zA-Z0-9_-]{1,96}$/.test(grantId)) throw Failure.forbidden()
    const row = this.#accessStore.accessCurrent({ tenantId: tenant, memberId: principal })
    const relation = this.#accessStore.accessSpace({
      tenantId: tenant,
      spaceId: space,
      memberId: principal,
      validUntil: Date.now(),
    })
    if (
      !row ||
      !relation ||
      row.node !== 0 ||
      (row.issuer_key !== 'staff' && !this.members.has(key(tenant, principal)))
    )
      throw Failure.forbidden()
    const grant = this.staffValidator(tenant, space, principal, grantId)
    if (!Number.isSafeInteger(grant) || grant < 1) throw Failure.forbidden()
    return {
      tenant,
      space,
      actor: principal,
      node: false,
      identityEpoch: row.identity_epoch,
      sessionId: ['staff', grantId, grant, relation.membership_epoch].join(':'),
    }
  }
  resourceCommand<T extends object>(
    actor: Actor,
    action: string,
    input: Json,
    work: (() => T) | null,
    permission = action,
    recheck?: (receipt: Json) => void,
  ): T {
    if (!('lookupOnly' in input)) return this.command(actor, action, input, work, permission, recheck)
    const { lookupOnly, ...original } = input
    if (lookupOnly !== true) throw Failure.invalid()
    return this.command<T>(actor, action, original, null, permission, recheck)
  }
  command<T extends object>(
    actor: Actor,
    action: string,
    input: Json,
    work: (() => T) | null,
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
      const prior = this.#accessStore.accessReceipt({
        tenantId: actor.tenant,
        actor: actor.actor,
        action,
        requestId: request,
      })
      if (prior) {
        if (fingerprint !== prior.digest) throw new Failure(409, 'SUBMISSION_CONFLICT')
        const scope = hash('command', actor.tenant, actor.actor, action, request, fingerprint)
        const receipt = this.config.secrets.open(scope, prior.receipt, prior.receipt_hash)
        recheck?.(receipt)
        return receipt as T
      }
      if (!work) throw new Failure(409, 'DELIVERY_UNKNOWN')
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
      this.#accessStore.accessAudit({
        tenantId: tenant,
        actor,
        action,
        requestId: request,
        digest: fingerprint,
        receipt: this.config.secrets.seal(scope, bytes),
        receiptHash: sha256(bytes),
        occurredMs: Date.now(),
      }) !== 1
    )
      throw Failure.unavailable()
  }
  putContent(actor: Actor, purpose: string, value: object) {
    return this.store(actor.tenant, purpose, value)
  }
  content(actor: Actor, purpose: string, id: string) {
    return this.load(actor.tenant, purpose, id)
  }
  history<T>(
    input: Json,
    earlier: (before: number) => T[],
    at: (before: number) => T[],
    reference: (row: T) => string,
  ) {
    only(input, 'before', 'after')
    const before = Object.hasOwn(input, 'before') ? positive(input, 'before') : Number.MAX_SAFE_INTEGER
    if (!Object.hasOwn(input, 'after')) return earlier(before)
    if (!Object.hasOwn(input, 'before')) throw Failure.invalid()
    const after = id(input, 'after')
    const same = at(before)
    const index = same.findIndex((row) => reference(row) === after)
    if (index === -1) throw Failure.mismatch()
    const rows = same.slice(index + 1, index + 101)
    if (rows.length < 100) rows.push(...earlier(before).slice(0, 100 - rows.length))
    return rows
  }
  store(tenant: string, purpose: string, value: object) {
    return this.sealed.store(tenant, purpose, value)
  }
  load(tenant: string, purpose: string, id: string) {
    return this.sealed.load(tenant, purpose, id)
  }
  handover(
    actor: Actor,
    kind: string,
    resourceId: string,
    from: string,
    to: string,
    revision: number,
    request: string,
  ) {
    if (!this.db.inTransaction() || revision <= 0 || !from || from === to) throw Failure.invalid()
    if (this.#accessStore.accessCurrent({ tenantId: actor.tenant, memberId: to })?.node !== 0)
      throw Failure.forbidden()
    const id = Database.id()
    const scope = this.putContent(actor, 'handover.scope', { kind, resourceId, from, to, revision })
    changed(
      this.#accessStore.accessHandover({
        tenantId: actor.tenant,
        handoverId: id,
        kind,
        resourceId,
        fromMember: from,
        toMember: to,
        revision,
        operator: actor.actor,
        requestId: request,
        contentId: scope,
        occurredMs: Date.now(),
      }),
    )
    return id
  }

  currentMember(q: Readonly<{ tenantId: string; memberId: string }>) {
    return this.#accessStore.accessCurrent(q)
  }
  membershipAt(q: Readonly<{ tenantId: string; spaceId: string; memberId: string; validUntil: number }>) {
    return this.#accessStore.accessSpace(q)
  }
  priorReceipt(q: Readonly<{ tenantId: string; actor: string; action: string; requestId: string }>) {
    return this.#accessStore.accessReceipt(q)
  }

  registerStaff(tenant: string, scope: string, principal: string, staff: string) {
    changed(
      this.#accessStore.accessMemberInit({
        tenantId: tenant,
        memberId: principal,
        issuerKey: 'staff',
        subjectKey: staff,
        node: 0,
      }),
    )
    changed(
      this.#accessStore.accessPrincipalInit({
        tenantId: tenant,
        principalId: principal,
        memberId: principal,
      }),
    )
    changed(
      this.#accessStore.accessSeedMembership({
        tenantId: tenant,
        spaceId: scope,
        memberId: principal,
        role: 'member',
      }),
    )
  }
}
