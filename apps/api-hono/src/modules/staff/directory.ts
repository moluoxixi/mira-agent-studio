import type { Db03Access } from '../access/public.ts'
import {
  Database,
  Failure,
  asObject,
  changed,
  choice,
  conflict,
  found,
  hash,
  id,
  list,
  positive,
  revision,
  shape,
  space,
  text,
  write,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'

export type StaffJobs = {
  submit(a: Db03Actor, input: Json, channel: 'staff'): Json
  requireJob(a: Db03Actor, jobId: string): Row
  answer(a: Db03Actor, jobId: string): Json
  staffResult(requester: Db03Actor, assignee: Db03Actor, jobId: string): Json
  staffReceipt(a: Db03Actor, jobId: string): void
  purchaseState(a: Db03Actor, jobId: string): Json
  retryStaff(a: Db03Actor, jobId: string, expectedRevision: number, requestId: string): Json
  staffEvidence(check: (a: Db03Actor, jobId: string) => void): void
}
export type StaffDeployments = {
  current(
    a: Db03Actor,
    basisId: string,
    purpose: 'staff',
    continuing: boolean,
  ): { agent: string; version: number; id: string; basis: Row; config: Json }
  visible(a: Db03Actor, agent: string | null, purpose: 'staff'): { basis: Row; summary: () => Json }[]
}
export function records(config: Json, key: string) {
  return key in config ? list(config, key, 100000).map(asObject) : []
}
export function sameActor(a: Db03Actor, b: Db03Actor) {
  return (
    a.tenant === b.tenant &&
    a.space === b.space &&
    a.actor === b.actor &&
    a.identityEpoch === b.identityEpoch &&
    a.node === b.node &&
    a.sessionId === b.sessionId
  )
}
export function summary(staff: Row) {
  return {
    staffId: staff.text('staff_id'),
    title: staff.text('title'),
    state: staff.text('state'),
    revision: staff.number('revision'),
    supervisor: staff.text('supervisor'),
  }
}

function contract(basis: Row) {
  return hash(
    basis.text('basis_id'),
    basis.text('agent_id'),
    String(basis.number('version')),
    basis.text('target_id'),
    basis.text('accepted_fields'),
    basis.text('payer'),
    String(basis.number('grant_rev')),
  )
}
function location(tenant: string, space: string, key: string) {
  return tenant + '/' + space + '/' + key
}

export class StaffDirectory {
  readonly db: Database
  readonly access: Db03Access
  readonly deployments: StaffDeployments
  private readonly principals = new Map<string, string>()
  private readonly sources = new Map<string, string>()

  constructor(db: Database, access: Db03Access, deployments: StaffDeployments) {
    this.db = db
    this.access = access
    this.deployments = deployments
    for (const entry of access.config.tenants) {
      const tenant = id(entry, 'tenant'),
        seen = new Set<string>()
      for (const registration of records(entry, 'staffPrincipals')) {
        shape(registration, 'spaceId', 'staffId', 'principal')
        const principal = id(registration, 'principal')
        const key = location(tenant, id(registration, 'spaceId'), id(registration, 'staffId'))
        if (this.principals.has(key) || seen.has(principal)) throw Failure.invalid()
        this.principals.set(key, principal)
        seen.add(principal)
      }
      for (const registration of records(entry, 'staffEventSources')) {
        shape(registration, 'spaceId', 'source', 'actor')
        const key = location(tenant, id(registration, 'spaceId'), id(registration, 'source'))
        if (this.sources.has(key)) throw Failure.invalid()
        this.sources.set(key, id(registration, 'actor'))
      }
    }
    access.registerStaffValidator((tenant, scope, actor, assignment) =>
      this.validateGrant(tenant, scope, actor, assignment),
    )
  }

  profile(a: Db03Actor, staff: string) {
    return found(this.db.one('staff.get', a.tenant, space(a), staff))
  }
  assignment(a: Db03Actor, key: string) {
    return found(this.db.one('staff.assignment', a.tenant, key, space(a)))
  }

  private member(tenant: string, scope: string, member: string) {
    const person = this.db.one('access.current', tenant, member)
    const registration = this.db.one('access.space', tenant, scope, member, Date.now())
    if (!person || person.number('node') !== 0 || !registration) throw Failure.forbidden()
    return { epoch: person.number('identity_epoch'), membership: registration.number('membership_epoch') }
  }
  supervisor(tenant: string, scope: string, member: string) {
    if (!this.access.eligible(tenant, member, 'staff.supervise')) throw Failure.forbidden()
    return this.member(tenant, scope, member)
  }

  activeSupervisor(staff: Row) {
    const person = this.supervisor(staff.text('tenant_id'), staff.text('space_id'), staff.text('supervisor'))
    if (
      person.epoch !== staff.number('supervisor_epoch') ||
      person.membership !== staff.number('supervisor_membership')
    )
      throw Failure.forbidden()
  }

  requireSupervisor(a: Db03Actor, staff: Row) {
    this.access.require(a, 'staff.supervise')
    if (a.actor !== staff.text('supervisor')) throw Failure.forbidden()
    this.activeSupervisor(staff)
  }

  source(tenant: string, scope: string, code: string) {
    const actor = this.sources.get(location(tenant, scope, code))
    if (!actor || !this.access.eligible(tenant, actor, 'staff.event')) throw Failure.forbidden()
    this.member(tenant, scope, actor)
    return actor
  }

  options(a: Db03Actor, input: Json) {
    shape(input)
    const allowed = this.access.permissions(a)
    const staffIds: string[] = [],
      supervisors: string[] = [],
      sources: string[] = [],
      releases: Json[] = []
    const scope = space(a),
      prefix = location(a.tenant, scope, '')
    if (allowed.has('staff.admin')) {
      for (const key of this.principals.keys()) {
        if (!key.startsWith(prefix)) continue
        const code = key.slice(prefix.length)
        if (!this.db.one('staff.get', a.tenant, scope, code)) staffIds.push(code)
      }
      for (const tenant of this.access.config.tenants) {
        if (tenant.tenant !== a.tenant) continue
        for (const person of records(tenant, 'members')) {
          const member = id(person, 'actor')
          if (
            this.access.eligible(a.tenant, member, 'staff.supervise') &&
            this.db.one('access.space', a.tenant, scope, member, Date.now())
          )
            supervisors.push(member)
        }
      }
    }
    if (allowed.has('staff.assign')) {
      for (const deployment of this.deployments.visible(a, null, 'staff'))
        if (deployment.basis.text('target_kind') !== 'member') releases.push(deployment.summary())
    }
    if (allowed.has('staff.plan')) {
      for (const [key, actor] of this.sources)
        if (key.startsWith(prefix) && this.access.eligible(a.tenant, actor, 'staff.event'))
          sources.push(key.slice(prefix.length))
    }
    return { staffIds: staffIds.sort(), supervisors: supervisors.sort(), sources: sources.sort(), releases }
  }

  create(a: Db03Actor, input: Json) {
    write(input, 'staffId', 'supervisor', 'title')
    revision(input, 0)
    const tenant = a.tenant,
      scope = space(a),
      staff = id(input, 'staffId'),
      boss = id(input, 'supervisor')
    const principal = this.principals.get(location(tenant, scope, staff))
    if (!principal || principal === boss) throw Failure.forbidden()
    const person = this.supervisor(tenant, scope, boss)
    if (this.db.one('staff.get', tenant, scope, staff)) throw conflict()
    changed(this.db.update('access.memberInit', tenant, principal, 'staff', staff, 0))
    changed(this.db.update('access.principalInit', tenant, principal, principal))
    changed(this.db.update('access.seedMembership', tenant, scope, principal, 'member'))
    const now = Date.now()
    changed(
      this.db.update(
        'staff.create',
        tenant,
        scope,
        staff,
        principal,
        text(input, 'title', 100),
        boss,
        person.epoch,
        person.membership,
        now,
        now,
      ),
    )
    return summary(this.profile(a, staff))
  }

  state(row: Row, next: string, verified: string | null) {
    changed(
      this.db.update(
        'staff.state',
        next,
        verified,
        Date.now(),
        row.text('tenant_id'),
        row.text('staff_id'),
        row.number('revision'),
      ),
    )
  }

  bind(a: Db03Actor, input: Json) {
    write(input, 'staffId', 'mode', 'agentId', 'version', 'basisId', 'expiresMs')
    const staff = id(input, 'staffId'),
      mode = choice(input, 'mode', 'position', 'delegated')
    const row = this.profile(a, staff)
    revision(input, row.number('revision'))
    this.activeSupervisor(row)
    const personal = mode === 'delegated'
    if (personal ? row.text('state') !== 'active' : !['trial', 'active'].includes(row.text('state')))
      throw Failure.forbidden()
    if (!personal) this.requireSupervisor(a, row)
    const actor = personal ? a.actor : row.text('principal_id')
    const person = this.member(a.tenant, space(a), actor)
    const selection = this.deployments.current(a, id(input, 'basisId'), 'staff', false),
      basis = selection.basis
    if (
      row.text('state') === 'trial' &&
      Array.isArray(selection.config.collaborators) &&
      selection.config.collaborators.length
    )
      throw Failure.forbidden()
    if (
      basis.text('target_kind') === 'member' ||
      selection.agent !== id(input, 'agentId') ||
      selection.version !== positive(input, 'version')
    )
      throw Failure.forbidden()
    const expires = positive(input, 'expiresMs'),
      now = Date.now()
    if (expires <= now || expires > basis.number('expires_ms')) throw Failure.invalid()
    this.db.update('staff.replace', a.tenant, staff, mode, actor, selection.agent)
    const assignment = Database.id()
    changed(
      this.db.update(
        'staff.assign',
        a.tenant,
        assignment,
        staff,
        a.space,
        mode,
        actor,
        person.epoch,
        person.membership,
        row.text('supervisor'),
        selection.id,
        selection.agent,
        selection.version,
        basis.number('grant_rev'),
        contract(basis),
        a.actor,
        now,
        expires,
      ),
    )
    this.executor(this.assignment(a, assignment), true)
    this.state(row, row.text('state'), null)
    return {
      ...summary(this.profile(a, staff)),
      assignmentId: assignment,
      mode,
      version: selection.version,
      basisId: selection.id,
      expiresMs: expires,
    }
  }

  revoke(a: Db03Actor, input: Json) {
    write(input, 'assignmentId')
    const role = this.assignment(a, id(input, 'assignmentId')),
      row = this.profile(a, role.text('staff_id'))
    revision(input, row.number('revision'))
    this.authorize(a, row, role)
    changed(this.db.update('staff.revoke', a.tenant, role.text('assignment_id')))
    this.db.update('staff.stopPlan', a.tenant, role.text('assignment_id'))
    const now = Date.now()
    this.db.update('staff.expireCases', now, a.tenant, now)
    this.state(row, row.text('state'), null)
    return summary(this.profile(a, role.text('staff_id')))
  }

  authorize(a: Db03Actor, row: Row, role: Row) {
    if (row.text('staff_id') !== role.text('staff_id')) throw Failure.forbidden()
    if (role.text('mode') === 'position') this.requireSupervisor(a, row)
    else if (a.actor !== role.text('principal_id')) throw Failure.forbidden()
  }

  personalGrant(a: Db03Actor, row: Row) {
    for (const role of this.db.all('staff.assignments', a.tenant, row.text('staff_id'), Date.now())) {
      if (role.text('mode') === 'delegated' && role.text('principal_id') === a.actor) {
        this.executor(role, true)
        return
      }
    }
    throw Failure.forbidden()
  }

  // Both initial dispatch and recovery revalidate the current human and
  // position epochs. Never substitute a scheduler's or supervisor's login.
  private validateGrant(tenant: string, scope: string, actor: string, assignment: string) {
    const role = found(this.db.one('staff.assignment', tenant, assignment, scope))
    const row = found(this.db.one('staff.get', tenant, scope, role.text('staff_id')))
    this.activeSupervisor(row)
    const now = Date.now(),
      identity = this.member(tenant, scope, actor)
    const registration = location(tenant, scope, row.text('staff_id'))
    const basis = found(this.db.one('grant.get', tenant, role.text('basis_id')))
    const position = role.text('mode') === 'position'
    if (
      this.principals.get(registration) !== row.text('principal_id') ||
      actor !== role.text('principal_id') ||
      role.text('supervisor') !== row.text('supervisor') ||
      position !== (actor === row.text('principal_id')) ||
      (!position && !this.access.eligible(tenant, actor, 'staff.assign')) ||
      identity.epoch !== role.number('identity_epoch') ||
      identity.membership !== role.number('membership_epoch') ||
      now < role.number('valid_from') ||
      now >= role.number('expires_ms') ||
      role.text('state') === 'revoked' ||
      !(row.text('state') === 'active' || (position && row.text('state') === 'trial')) ||
      contract(basis) !== role.text('contract_hash')
    )
      throw Failure.forbidden()
    return role.number('revision')
  }

  canPurchase(role: Row) {
    if (role.text('mode') !== 'position') return false
    try {
      this.requireInventory(role, 'purchase_fulfillment')
      return true
    } catch (err) {
      if (!(err instanceof Failure) || err.status >= 500) throw err
      return false
    }
  }

  requireInventory(role: Row, tool = 'stock_lookup') {
    const who = this.executor(role, true)
    const route = this.deployments.current(who, role.text('basis_id'), 'staff', false)
    this.access.require(who, 'enterprise.write')
    this.access.require(who, 'enterprise.receipt')
    const fields = route.basis.text(
      route.basis.fields.accepted_fields == null ? 'allowed_fields' : 'accepted_fields',
    )
    if (
      !fields.split(',').includes('tools') ||
      !Array.isArray(route.config.tools) ||
      !route.config.tools.includes(tool)
    )
      throw Failure.forbidden()
  }

  executor(role: Row, fresh: boolean) {
    if (fresh && role.text('state') !== 'current') throw Failure.forbidden()
    const actor = this.access.staff(
      role.text('tenant_id'),
      role.text('space_id'),
      role.text('principal_id'),
      role.text('assignment_id'),
    )
    const selection = this.deployments.current(actor, role.text('basis_id'), 'staff', !fresh)
    if (selection.version !== role.number('version') || selection.agent !== role.text('agent_id'))
      throw Failure.forbidden()
    return actor
  }
}
