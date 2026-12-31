import type { Views } from '../core/public.ts'
import {
  Failure,
  asObject,
  choice,
  digest,
  found,
  hash,
  id,
  positive,
  requiredColumn,
  shape,
  space,
  string,
  type Actor,
  type Json,
} from '../core/public.ts'
import type { Enterprise, InventoryDuty, InventoryValidator } from '../enterprise/public.ts'
import { records, sameActor, type StaffDirectory, type StaffJobs } from './directory.ts'
import { StaffStore } from './store.generated.ts'

type Registration = { issuer: string; client: string; binding: string; duties: Map<string, Json> }
type Candidate = Omit<InventoryDuty, 'basis'> & { basis?: string }
export type Proof = { basis: string; digest: string; until: number }

function eligible(item: Json, role: Views['StaffAssignmentView']) {
  return (
    item.spaceId === role.space_id &&
    item.staffId === role.staff_id &&
    item.mode === role.mode &&
    item.actor === role.principal_id
  )
}

export class StaffInventory implements InventoryValidator {
  readonly #staffStore: StaffStore
  private readonly registrations = new Map<string, Registration>()
  private readonly staff: StaffDirectory
  private readonly jobs: StaffJobs
  private readonly enterprise: Enterprise | null
  private readonly inflight = new Set<string>()

  buyer(a: Actor, job: string, write: boolean) {
    const { staff } = this
    const link = this.#staffStore.staffSelected({ tenantId: a.tenant, jobId: job, spaceId: space(a) })
    if (!link) return null
    const role = staff.assignment(a, link.assignment_id),
      approver = role.supervisor
    if (
      link.trial !== 0 ||
      role.mode !== 'position' ||
      staff.access.content(a, 'staff.selection', link.memory_selection).tool !== 'purchase_fulfillment'
    )
      throw Failure.forbidden()
    const actor = staff.executor(role, write)
    if (!sameActor(a, actor)) {
      staff.requireSupervisor(a, staff.profile(a, link.staff_id))
      staff.access.require(a, 'staff.read')
      staff.access.require(a, 'jobs.read')
      if (!write) staff.access.require(a, 'enterprise.receipt')
    }
    if (
      write &&
      (!staff.canPurchase(role) ||
        link.state !== 'working' ||
        link.due_ms <= Date.now() ||
        !staff.access.eligible(a.tenant, approver, 'jobs.read') ||
        !staff.access.eligible(a.tenant, approver, 'enterprise.confirm') ||
        !staff.access.eligible(a.tenant, approver, 'enterprise.write'))
    )
      throw Failure.forbidden()
    return { actor, staffId: link.staff_id, approver }
  }

  constructor(staff: StaffDirectory, enterprise: Enterprise | null, jobs: StaffJobs) {
    this.#staffStore = new StaffStore(staff.db)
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

  choices(role: Views['StaffAssignmentView']) {
    const duties = this.registrations.get(role.tenant_id)?.duties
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

  private lookup(role: Views['StaffAssignmentView'], identifier: string): Candidate {
    const tenant = role.tenant_id,
      registration = this.registrations.get(tenant)
    const entry = registration?.duties.get(identifier)
    if (!entry || !registration || !eligible(entry, role)) throw Failure.forbidden()
    const employee = found(
      this.#staffStore.staffGet({ tenantId: tenant, spaceId: role.space_id, staffId: role.staff_id }),
    )
    if (employee.state !== 'active') throw Failure.forbidden()
    this.staff.requireInventory(role)
    return {
      id: identifier,
      mode: role.mode,
      position: employee.principal_id,
      sku: string(entry, 'sku'),
      digest: hash(registration.binding, digest(entry), role.assignment_id, role.contract_hash),
    }
  }

  private async resolve(a: Actor, duty: Candidate): Promise<Proof> {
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

  async authorizePlan(a: Actor, input: Json) {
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

  bind(spec: Json, role: Views['StaffAssignmentView'], identifier: string, proof: Proof | null) {
    const duty = this.lookup(role, identifier)
    if (!proof || proof.digest !== duty.digest || proof.until <= Date.now()) throw Failure.forbidden()
    Object.assign(spec, { inventoryId: duty.id, inventoryDigest: duty.digest, inventoryBasis: proof.basis })
  }

  check(spec: Json, role: Views['StaffAssignmentView']): InventoryDuty {
    const duty = this.lookup(role, id(spec, 'inventoryId'))
    if (duty.digest !== string(spec, 'inventoryDigest')) throw Failure.forbidden()
    return { ...duty, basis: id(spec, 'inventoryBasis') }
  }

  async refresh(a: Actor, job: string) {
    await this.resolve(
      a,
      this.staff.db.transaction(() => this.require(a, job)),
    )
  }

  require(a: Actor, job: string): InventoryDuty {
    const { staff } = this
    const link = found(this.#staffStore.staffSelected({ tenantId: a.tenant, jobId: job, spaceId: space(a) }))
    const role = staff.assignment(a, link.assignment_id)
    if (!sameActor(a, staff.executor(role, true)) || link.state !== 'working' || link.due_ms <= Date.now())
      throw Failure.forbidden()
    return this.check(staff.access.content(a, 'staff.selection', link.memory_selection), role)
  }

  async deliver(tenant: string, job: string) {
    const key = tenant + '/' + job
    if (!this.enterprise || this.inflight.has(key)) return
    this.inflight.add(key)
    const { staff } = this,
      { db } = staff
    try {
      const work = db.transaction(() => {
        const row = this.#staffStore.staffInventoryJob({ tenantId: tenant, jobId: job })
        if (!row) return null
        const role = found(
          this.#staffStore.staffAssignment({
            tenantId: tenant,
            assignmentId: row.assignment_id,
            spaceId: requiredColumn(row.space_id),
          }),
        )
        const actor = staff.executor(role, true)
        this.require(actor, job)
        return { actor, state: row.state }
      })
      if (!work) return
      if (work.state !== 'receipt') {
        await this.refresh(work.actor, job)
        await this.enterprise.assigned(work.actor, job)
      }
      db.transaction(() => {
        this.require(work.actor, job)
        if (this.#staffStore.staffInventoryJob({ tenantId: tenant, jobId: job })?.state === 'receipt')
          this.jobs.staffReceipt(work.actor, job)
      })
    } catch (error) {
      if (!(error instanceof Failure)) throw error
      if (error.status < 500 && error.status !== 409)
        db.transaction(() => {
          this.#staffStore.staffInventorySuspend({ tenantId: tenant, jobId: job })
          this.#staffStore.staffInventoryReview({ updatedMs: Date.now(), tenantId: tenant, jobId: job })
        })
    } finally {
      this.inflight.delete(key)
    }
  }

  async tick() {
    if (!this.enterprise) return
    for (const tenant of this.registrations.keys()) {
      const rows = this.staff.db.transaction(() => this.#staffStore.staffInventoryDue({ tenantId: tenant }))
      for (const row of rows) await this.deliver(tenant, row.job_id)
    }
  }
}
