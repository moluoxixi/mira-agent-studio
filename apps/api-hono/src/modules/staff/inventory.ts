import {
  Failure,
  asObject,
  choice,
  digest,
  found,
  hash,
  id,
  positive,
  shape,
  space,
  string,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { Db03Enterprise, InventoryDuty, InventoryValidator } from '../enterprise/public.ts'
import { records, sameActor, type StaffDirectory, type StaffJobs } from './directory.ts'

type Registration = { issuer: string; client: string; binding: string; duties: Map<string, Json> }
type Candidate = Omit<InventoryDuty, 'basis'> & { basis?: string }
export type Proof = { basis: string; digest: string; until: number }

function eligible(item: Json, role: Row) {
  return (
    item.spaceId === role.text('space_id') &&
    item.staffId === role.text('staff_id') &&
    item.mode === role.text('mode') &&
    item.actor === role.text('principal_id')
  )
}

export class StaffInventory implements InventoryValidator {
  private readonly registrations = new Map<string, Registration>()
  private readonly staff: StaffDirectory
  private readonly jobs: StaffJobs
  private readonly enterprise: Db03Enterprise | null
  private readonly inflight = new Set<string>()

  buyer(a: Db03Actor, job: string, write: boolean) {
    const { staff } = this
    const link = staff.db.one('staff.selected', a.tenant, job, a.space)
    if (!link) return null
    const role = staff.assignment(a, link.text('assignment_id')),
      approver = role.text('supervisor')
    if (
      link.number('trial') !== 0 ||
      role.text('mode') !== 'position' ||
      staff.access.content(a, 'staff.selection', link.text('memory_selection')).tool !==
        'purchase_fulfillment'
    )
      throw Failure.forbidden()
    const actor = staff.executor(role, write)
    if (!sameActor(a, actor)) {
      staff.requireSupervisor(a, staff.profile(a, link.text('staff_id')))
      staff.access.require(a, 'staff.read')
      staff.access.require(a, 'jobs.read')
      if (!write) staff.access.require(a, 'enterprise.receipt')
    }
    if (
      write &&
      (!staff.canPurchase(role) ||
        link.text('state') !== 'working' ||
        link.number('due_ms') <= Date.now() ||
        !staff.access.eligible(a.tenant, approver, 'jobs.read') ||
        !staff.access.eligible(a.tenant, approver, 'enterprise.confirm') ||
        !staff.access.eligible(a.tenant, approver, 'enterprise.write'))
    )
      throw Failure.forbidden()
    return { actor, staffId: link.text('staff_id'), approver }
  }

  constructor(staff: StaffDirectory, enterprise: Db03Enterprise | null, jobs: StaffJobs) {
    this.staff = staff
    this.enterprise = enterprise
    this.jobs = jobs
    enterprise?.inventory(this)
    for (const entry of staff.access.config.tenants) {
      const tenant = id(entry, 'tenant')
      const registrations = records(entry, 'staffInventory')
      if (!registrations.length) continue
      if (!enterprise) throw Failure.invalid()
      const oidc = asObject(entry.oidc)
      const duties = new Map<string, Json>()
      const binding = hash(tenant, digest(oidc))
      this.registrations.set(tenant, {
        issuer: string(oidc, 'issuer'),
        client: id(oidc, 'client'),
        binding,
        duties,
      })
      for (const item of registrations) {
        shape(item, 'id', 'mode', 'spaceId', 'staffId', 'actor', 'sku')
        id(item, 'spaceId')
        id(item, 'staffId')
        id(item, 'actor')
        choice(item, 'mode', 'position', 'delegated')
        const key = id(item, 'id')
        if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(string(item, 'sku')) || duties.has(key))
          throw Failure.invalid()
        duties.set(key, item)
      }
    }
  }

  choices(role: Row) {
    const duties = this.registrations.get(role.text('tenant_id'))?.duties
    if (!duties) return []
    try {
      this.staff.requireInventory(role)
      return [...duties.keys()]
        .sort()
        .filter((key) => eligible(found(duties.get(key)), role))
        .map((key) => ({ id: key, sku: string(found(duties.get(key)), 'sku') }))
    } catch (error) {
      if (!(error instanceof Failure) || error.status >= 500) throw error
      return []
    }
  }

  private lookup(role: Row, identifier: string): Candidate {
    const tenant = role.text('tenant_id'),
      registration = this.registrations.get(tenant)
    const entry = registration?.duties.get(identifier)
    if (!entry || !registration || !eligible(entry, role)) throw Failure.forbidden()
    const employee = found(
      this.staff.db.one('staff.get', tenant, role.text('space_id'), role.text('staff_id')),
    )
    if (employee.text('state') !== 'active') throw Failure.forbidden()
    this.staff.requireInventory(role)
    return {
      id: identifier,
      mode: role.text('mode'),
      position: employee.text('principal_id'),
      sku: string(entry, 'sku'),
      digest: hash(
        registration.binding,
        digest(entry),
        role.text('assignment_id'),
        role.text('contract_hash'),
      ),
    }
  }

  private async resolve(a: Db03Actor, duty: Candidate): Promise<Proof> {
    const issuer = this.registrations.get(a.tenant)
    if (!issuer || this.staff.db.inTransaction()) throw Failure.forbidden()
    const decision = await this.staff.access.assignment(a.tenant, space(a), duty.id)
    if (decision.state !== 'authorized') throw Failure.forbidden()
    shape(
      decision,
      'state',
      'tenant',
      'team',
      'actor',
      'client',
      'issuer',
      'assignment',
      'mode',
      'position',
      'sku',
      'basis',
      'issuedAt',
      'expiresAt',
    )
    const now = Math.floor(Date.now() / 1000),
      issued = positive(decision, 'issuedAt'),
      until = positive(decision, 'expiresAt')
    const basis = id(decision, 'basis')
    if (
      issued > now + 1 ||
      until <= now ||
      until <= issued ||
      until - issued > 5 ||
      basis.length !== 43 ||
      a.tenant !== id(decision, 'tenant') ||
      a.space !== id(decision, 'team') ||
      a.actor !== id(decision, 'actor') ||
      issuer.client !== id(decision, 'client') ||
      issuer.issuer !== string(decision, 'issuer') ||
      duty.id !== id(decision, 'assignment') ||
      duty.mode !== id(decision, 'mode') ||
      duty.position !== id(decision, 'position') ||
      duty.sku !== id(decision, 'sku') ||
      (duty.basis != null && duty.basis !== basis)
    )
      throw Failure.forbidden()
    return { digest: duty.digest, basis, until: until * 1000 }
  }

  async authorizePlan(a: Db03Actor, input: Json) {
    if (!('inventoryId' in input)) return null
    const { staff } = this
    const target = staff.db.transaction(() => {
      staff.access.require(a, 'staff.plan')
      const role = staff.assignment(a, id(input, 'assignmentId'))
      staff.authorize(a, staff.profile(a, id(input, 'staffId')), role)
      return { assignee: staff.executor(role, true), duty: this.lookup(role, id(input, 'inventoryId')) }
    })
    return this.resolve(target.assignee, target.duty)
  }

  bind(spec: Json, role: Row, identifier: string, proof: Proof | null) {
    const duty = this.lookup(role, identifier)
    if (!proof || proof.digest !== duty.digest || proof.until <= Date.now()) throw Failure.forbidden()
    Object.assign(spec, { inventoryId: duty.id, inventoryDigest: duty.digest, inventoryBasis: proof.basis })
  }

  check(spec: Json, role: Row): InventoryDuty {
    const duty = this.lookup(role, id(spec, 'inventoryId'))
    if (duty.digest !== string(spec, 'inventoryDigest')) throw Failure.forbidden()
    return { ...duty, basis: id(spec, 'inventoryBasis') }
  }

  async refresh(a: Db03Actor, job: string) {
    await this.resolve(
      a,
      this.staff.db.transaction(() => this.require(a, job)),
    )
  }

  require(a: Db03Actor, job: string): InventoryDuty {
    const { staff } = this
    const link = found(staff.db.one('staff.selected', a.tenant, job, a.space))
    const role = staff.assignment(a, link.text('assignment_id'))
    if (
      !sameActor(a, staff.executor(role, true)) ||
      link.text('state') !== 'working' ||
      link.number('due_ms') <= Date.now()
    )
      throw Failure.forbidden()
    return this.check(staff.access.content(a, 'staff.selection', link.text('memory_selection')), role)
  }

  async deliver(tenant: string, job: string) {
    const key = tenant + '/' + job
    if (!this.enterprise || this.inflight.has(key)) return
    this.inflight.add(key)
    const { staff } = this,
      { db } = staff
    try {
      const work = db.transaction(() => {
        const row = db.one('staff.inventoryJob', tenant, job)
        if (!row) return null
        const role = found(
          db.one('staff.assignment', tenant, row.text('assignment_id'), row.text('space_id')),
        )
        const actor = staff.executor(role, true)
        this.require(actor, job)
        return { actor, state: row.text('state') }
      })
      if (!work) return
      if (work.state !== 'receipt') {
        await this.refresh(work.actor, job)
        await this.enterprise.assigned(work.actor, job)
      }
      db.transaction(() => {
        this.require(work.actor, job)
        if (db.one('staff.inventoryJob', tenant, job)?.text('state') === 'receipt')
          this.jobs.staffReceipt(work.actor, job)
      })
    } catch (error) {
      if (!(error instanceof Failure)) throw error
      if (error.status < 500 && error.status !== 409)
        db.transaction(() => {
          db.update('staff.inventorySuspend', tenant, job)
          db.update('staff.inventoryReview', Date.now(), tenant, job)
        })
    } finally {
      this.inflight.delete(key)
    }
  }

  async tick() {
    if (!this.enterprise) return
    for (const tenant of this.registrations.keys()) {
      const rows = this.staff.db.transaction(() => this.staff.db.all('staff.inventoryDue', tenant))
      for (const row of rows) await this.deliver(tenant, row.text('job_id'))
    }
  }
}
