import { bindingKey, isToolSet } from '@mira/contracts/tool-binding'
import type { Views } from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import {
  requiredColumn,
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
} from '../core/public.ts'

export type StaffJobs = {
  submit(a: Db03Actor, input: Json, channel: 'staff'): Json
  requireJob(a: Db03Actor, jobId: string): Views['JobGetView']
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
  ): { agent: string; version: number; id: string; basis: Views['GrantGetView']; config: Json }
  visible(
    a: Db03Actor,
    agent: string | null,
    purpose: 'staff',
  ): { basis: Views['GrantGetView']; summary: () => Json }[]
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
export function summary(staff: Views['StaffGetView']) {
  return {
    staffId: staff.staff_id,
    title: staff.title,
    state: staff.state,
    revision: staff.revision,
    supervisor: staff.supervisor,
  }
}

function contract(basis: Views['GrantGetView']) {
  return hash(
    basis.basis_id,
    basis.agent_id,
    String(basis.version),
    basis.target_id,
    requiredColumn(basis.accepted_fields),
    basis.payer,
    String(basis.grant_rev),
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
    return found(this.db.staff.staffGet({ tenantId: a.tenant, spaceId: space(a), staffId: staff }))
  }
  assignment(a: Db03Actor, key: string) {
    return found(this.db.staff.staffAssignment({ tenantId: a.tenant, assignmentId: key, spaceId: space(a) }))
  }

  private member(tenant: string, scope: string, member: string) {
    const person = this.db.access.accessCurrent({ tenantId: tenant, memberId: member })
    const registration = this.db.access.accessSpace({
      tenantId: tenant,
      spaceId: scope,
      memberId: member,
      validUntil: Date.now(),
    })
    if (!person || person.node !== 0 || !registration) throw Failure.forbidden()
    return { epoch: person.identity_epoch, membership: registration.membership_epoch }
  }
  supervisor(tenant: string, scope: string, member: string) {
    if (!this.access.eligible(tenant, member, 'staff.supervise')) throw Failure.forbidden()
    return this.member(tenant, scope, member)
  }

  activeSupervisor(staff: Views['StaffGetView']) {
    const person = this.supervisor(staff.tenant_id, staff.space_id, staff.supervisor)
    if (person.epoch !== staff.supervisor_epoch || person.membership !== staff.supervisor_membership)
      throw Failure.forbidden()
  }

  requireSupervisor(a: Db03Actor, staff: Views['StaffGetView']) {
    this.access.require(a, 'staff.supervise')
    if (a.actor !== staff.supervisor) throw Failure.forbidden()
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
        if (!this.db.staff.staffGet({ tenantId: a.tenant, spaceId: scope, staffId: code }))
          staffIds.push(code)
      }
      for (const tenant of this.access.config.tenants) {
        if (tenant.tenant !== a.tenant) continue
        for (const person of records(tenant, 'members')) {
          const member = id(person, 'actor')
          if (
            this.access.eligible(a.tenant, member, 'staff.supervise') &&
            this.db.access.accessSpace({
              tenantId: a.tenant,
              spaceId: scope,
              memberId: member,
              validUntil: Date.now(),
            })
          )
            supervisors.push(member)
        }
      }
    }
    if (allowed.has('staff.assign')) {
      for (const deployment of this.deployments.visible(a, null, 'staff'))
        if (deployment.basis.target_kind !== 'member') releases.push(deployment.summary())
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
    if (this.db.staff.staffGet({ tenantId: tenant, spaceId: scope, staffId: staff })) throw conflict()
    changed(
      this.db.access.accessMemberInit({
        tenantId: tenant,
        memberId: principal,
        issuerKey: 'staff',
        subjectKey: staff,
        node: 0,
      }),
    )
    changed(
      this.db.access.accessPrincipalInit({ tenantId: tenant, principalId: principal, memberId: principal }),
    )
    changed(
      this.db.access.accessSeedMembership({
        tenantId: tenant,
        spaceId: scope,
        memberId: principal,
        role: 'member',
      }),
    )
    const now = Date.now()
    changed(
      this.db.staff.staffCreate({
        tenantId: tenant,
        spaceId: scope,
        staffId: staff,
        principalId: principal,
        title: text(input, 'title', 100),
        supervisor: boss,
        supervisorEpoch: person.epoch,
        supervisorMembership: person.membership,
        createdMs: now,
        updatedMs: now,
      }),
    )
    return summary(this.profile(a, staff))
  }

  state(row: Views['StaffGetView'], next: string, verified: string | null) {
    changed(
      this.db.staff.staffState({
        state: next,
        hiredCase: verified,
        updatedMs: Date.now(),
        tenantId: row.tenant_id,
        staffId: row.staff_id,
        revision: row.revision,
      }),
    )
  }

  bind(a: Db03Actor, input: Json) {
    write(input, 'staffId', 'mode', 'agentId', 'version', 'basisId', 'expiresMs')
    const staff = id(input, 'staffId'),
      mode = choice(input, 'mode', 'position', 'delegated')
    const row = this.profile(a, staff)
    revision(input, row.revision)
    this.activeSupervisor(row)
    const personal = mode === 'delegated'
    if (personal ? row.state !== 'active' : !['trial', 'active'].includes(row.state))
      throw Failure.forbidden()
    if (!personal) this.requireSupervisor(a, row)
    const actor = personal ? a.actor : row.principal_id
    const person = this.member(a.tenant, space(a), actor)
    const selection = this.deployments.current(a, id(input, 'basisId'), 'staff', false),
      basis = selection.basis
    if (
      row.state === 'trial' &&
      Array.isArray(selection.config.collaborators) &&
      selection.config.collaborators.length
    )
      throw Failure.forbidden()
    if (
      basis.target_kind === 'member' ||
      selection.agent !== id(input, 'agentId') ||
      selection.version !== positive(input, 'version')
    )
      throw Failure.forbidden()
    const expires = positive(input, 'expiresMs'),
      now = Date.now()
    if (expires <= now || expires > basis.expires_ms) throw Failure.invalid()
    this.db.staff.staffReplace({
      tenantId: a.tenant,
      staffId: staff,
      mode,
      principalId: actor,
      agentId: selection.agent,
    })
    const assignment = Database.id()
    changed(
      this.db.staff.staffAssign({
        tenantId: a.tenant,
        assignmentId: assignment,
        staffId: staff,
        spaceId: space(a),
        mode,
        principalId: actor,
        identityEpoch: person.epoch,
        membershipEpoch: person.membership,
        supervisor: row.supervisor,
        basisId: selection.id,
        agentId: selection.agent,
        version: selection.version,
        grantRev: basis.grant_rev,
        contractHash: contract(basis),
        creator: a.actor,
        validFrom: now,
        expiresMs: expires,
      }),
    )
    this.executor(this.assignment(a, assignment), true)
    this.state(row, row.state, null)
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
      row = this.profile(a, role.staff_id)
    revision(input, row.revision)
    this.authorize(a, row, role)
    changed(this.db.staff.staffRevoke({ tenantId: a.tenant, assignmentId: role.assignment_id }))
    this.db.staff.staffStopPlan({ tenantId: a.tenant, assignmentId: role.assignment_id })
    const now = Date.now()
    this.db.staff.staffExpireCases({ updatedMs: now, tenantId: a.tenant, expiresMs: now })
    this.state(row, row.state, null)
    return summary(this.profile(a, role.staff_id))
  }

  authorize(a: Db03Actor, row: Views['StaffGetView'], role: Views['StaffAssignmentView']) {
    if (row.staff_id !== role.staff_id) throw Failure.forbidden()
    if (role.mode === 'position') this.requireSupervisor(a, row)
    else if (a.actor !== role.principal_id) throw Failure.forbidden()
  }

  personalGrant(a: Db03Actor, row: Views['StaffGetView']) {
    for (const role of this.db.staff.staffAssignments({
      tenantId: a.tenant,
      staffId: row.staff_id,
      expiresMs: Date.now(),
    })) {
      if (role.mode === 'delegated' && role.principal_id === a.actor) {
        this.executor(role, true)
        return
      }
    }
    throw Failure.forbidden()
  }

  // Both initial dispatch and recovery revalidate the current human and
  // position epochs. Never substitute a scheduler's or supervisor's login.
  private validateGrant(tenant: string, scope: string, actor: string, assignment: string) {
    const role = found(
      this.db.staff.staffAssignment({ tenantId: tenant, assignmentId: assignment, spaceId: scope }),
    )
    const row = found(this.db.staff.staffGet({ tenantId: tenant, spaceId: scope, staffId: role.staff_id }))
    this.activeSupervisor(row)
    const now = Date.now(),
      identity = this.member(tenant, scope, actor)
    const registration = location(tenant, scope, row.staff_id)
    const basis = found(this.db.release.grantGet({ tenantId: tenant, basisId: role.basis_id }))
    const position = role.mode === 'position'
    if (
      this.principals.get(registration) !== row.principal_id ||
      actor !== role.principal_id ||
      role.supervisor !== row.supervisor ||
      position !== (actor === row.principal_id) ||
      (!position && !this.access.eligible(tenant, actor, 'staff.assign')) ||
      identity.epoch !== role.identity_epoch ||
      identity.membership !== role.membership_epoch ||
      now < role.valid_from ||
      now >= role.expires_ms ||
      role.state === 'revoked' ||
      !(row.state === 'active' || (position && row.state === 'trial')) ||
      contract(basis) !== role.contract_hash
    )
      throw Failure.forbidden()
    return role.revision
  }

  canPurchase(role: Views['StaffAssignmentView']) {
    if (role.mode !== 'position') return false
    try {
      this.requireInventory(role, 'purchase_fulfillment')
      return true
    } catch (err) {
      if (!(err instanceof Failure) || err.status >= 500) throw err
      return false
    }
  }

  requireInventory(role: Views['StaffAssignmentView'], tool = 'stock_lookup') {
    const who = this.executor(role, true)
    const route = this.deployments.current(who, role.basis_id, 'staff', false)
    this.access.require(who, 'enterprise.write')
    this.access.require(who, 'enterprise.receipt')
    const fields = route.basis.accepted_fields ?? route.basis.allowed_fields
    if (!fields.split(',').includes('tools') || !isToolSet(route.config.tools)) throw Failure.forbidden()
    const binding = route.config.tools.find((t) => bindingKey(t) === tool)
    if (!binding) throw Failure.forbidden()
    return binding
  }

  executor(role: Views['StaffAssignmentView'], fresh: boolean) {
    if (fresh && role.state !== 'current') throw Failure.forbidden()
    const actor = this.access.staff(role.tenant_id, role.space_id, role.principal_id, role.assignment_id)
    const selection = this.deployments.current(actor, role.basis_id, 'staff', !fresh)
    if (selection.version !== role.version || selection.agent !== role.agent_id) throw Failure.forbidden()
    return actor
  }
}
