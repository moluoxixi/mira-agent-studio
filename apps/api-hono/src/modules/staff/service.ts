import type { Access } from '../access/public.ts'
import type { Budget } from '../budget/public.ts'
import {
  Failure,
  found,
  id,
  shape,
  space,
  type Actor,
  type Database,
  type Json,
  type Routes,
} from '../core/public.ts'
import type { Enterprise } from '../enterprise/public.ts'
import { StaffCases } from './cases.ts'
import { staffCosts, type CostSources } from './costs.ts'
import { StaffDirectory, summary, type StaffDeployments, type StaffJobs } from './directory.ts'
import { StaffInventory } from './inventory.ts'
import { lifecycle, preview, transfer } from './lifecycle.ts'
import { edit, memories, requireOwner } from './memory.ts'
import { StaffPlans } from './plans.ts'
import { StaffStore } from './store.generated.ts'

function permission(op: string) {
  switch (op) {
    case 'staff.create':
    case 'staff.hire':
    case 'staff.pause':
    case 'staff.resume':
    case 'staff.retire':
    case 'staff.handover':
      return 'staff.admin'
    case 'staff.assignments.bind':
    case 'staff.assignments.revoke':
      return 'staff.assign'
    case 'staff.plans.save':
    case 'staff.plans.toggle':
      return 'staff.plan'
    case 'staff.memories.save':
    case 'staff.memories.delete':
      return 'staff.memory'
    case 'staff.cases.retry':
    case 'staff.cases.receipt':
    case 'staff.cases.open':
    case 'staff.cases.supply':
    case 'staff.cases.continue':
    case 'staff.cases.verify':
    case 'staff.cases.close':
      return 'staff.read'
    default:
      throw Failure.invisible()
  }
}

export class Staff {
  private readonly costSources: CostSources
  readonly #staffStore: StaffStore
  static readonly ROUTES: Routes = {
    staff: [
      'list',
      'todo',
      'options',
      'create',
      'hire',
      'pause',
      'resume',
      'retire',
      'handoverPreview',
      'handover',
    ],
    'staff/assignments': ['bind', 'revoke'],
    'staff/costs': ['record', 'history', 'report'],
    'staff/cases': ['open', 'read', 'supply', 'continue', 'verify', 'close', 'retry', 'receipt'],
    'staff/memories': ['save', 'list', 'delete'],
    'staff/plans': ['save', 'toggle', 'triggerOnce'],
  }
  private readonly staff: StaffDirectory
  private readonly cases: StaffCases
  private readonly inventory: StaffInventory
  private readonly plans: StaffPlans
  private busy = false
  constructor(
    db: Database,
    access: Access,
    budget: Budget,
    deployments: StaffDeployments,
    jobs: StaffJobs,
    enterprise: Enterprise | null,
    costSources: CostSources,
  ) {
    this.costSources = costSources
    this.#staffStore = new StaffStore(db)
    this.staff = new StaffDirectory(db, access, deployments)
    this.inventory = new StaffInventory(this.staff, enterprise, jobs)
    this.cases = new StaffCases(this.staff, jobs, this.inventory)
    this.plans = new StaffPlans(this.staff, this.cases, this.inventory, budget)
  }

  async tick() {
    if (this.busy) return
    this.busy = true
    try {
      this.plans.tick()
      await this.inventory.tick()
    } finally {
      this.busy = false
    }
  }

  async handle(a: Actor, op: string, input: Json): Promise<object> {
    if (a.node || a.sessionId.startsWith('staff:')) throw Failure.forbidden()
    space(a)
    const { staff, cases, inventory, plans } = this,
      { db, access } = staff
    if (op.startsWith('staff.costs.')) return staffCosts(staff, a, op, input, this.costSources)
    if (
      [
        'staff.list',
        'staff.todo',
        'staff.options',
        'staff.cases.read',
        'staff.memories.list',
        'staff.handoverPreview',
      ].includes(op)
    )
      return db.transaction(() => {
        access.require(a, 'staff.read')
        switch (op) {
          case 'staff.list':
          case 'staff.todo':
            return this.list(a, input, op === 'staff.todo')
          case 'staff.options':
            return staff.options(a, input)
          case 'staff.cases.read':
            return cases.read(a, input)
          case 'staff.memories.list':
            return memories(staff, a, input)
          default:
            return preview(staff, a, input)
        }
      })
    if (op === 'staff.plans.triggerOnce') {
      const receipt = plans.trigger(a, input)
      if ('jobId' in receipt && !receipt.duplicate) await inventory.deliver(a.tenant, id(receipt, 'jobId'))
      return receipt
    }
    const proof = op === 'staff.plans.save' ? await inventory.authorizePlan(a, input) : null
    return access.command(
      a,
      op,
      input,
      () => {
        switch (op) {
          case 'staff.create':
            return staff.create(a, input)
          case 'staff.handover':
            return transfer(staff, a, input)
          case 'staff.assignments.bind':
            return staff.bind(a, input)
          case 'staff.assignments.revoke':
            return staff.revoke(a, input)
          case 'staff.plans.save':
          case 'staff.plans.toggle':
            return plans.change(a, op, input, proof)
          case 'staff.memories.save':
          case 'staff.memories.delete':
            return edit(staff, a, op, input)
          case 'staff.cases.retry':
          case 'staff.cases.receipt':
            return cases.purchase(a, op, input)
          case 'staff.cases.open':
            return cases.open(a, input)
          case 'staff.cases.supply':
          case 'staff.cases.continue':
          case 'staff.cases.verify':
          case 'staff.cases.close':
            return cases.advance(a, op, input)
          default:
            return lifecycle(staff, cases, a, op, input)
        }
      },
      permission(op),
      () => this.recheck(a, op, input),
    )
  }

  private recheck(a: Actor, op: string, input: Json) {
    const { staff } = this
    if (op === 'staff.cases.open' || op === 'staff.plans.save') {
      const role = staff.assignment(a, id(input, 'assignmentId'))
      staff.authorize(a, staff.profile(a, id(input, 'staffId')), role)
      staff.executor(role, false)
      if ('tool' in input) staff.access.require(a, 'enterprise.write')
    } else if (op === 'staff.cases.retry' || op === 'staff.cases.receipt') {
      this.cases.purchase(a, op, input, true)
    } else if (op.startsWith('staff.cases.')) {
      this.cases.authorize(a, id(input, 'caseId'))
    } else if (op.startsWith('staff.memories.')) {
      const employee = staff.profile(a, id(input, 'staffId'))
      const note = found(
        this.#staffStore.staffMemory({
          tenantId: a.tenant,
          staffId: employee.staff_id,
          memoryId: id(input, 'memoryId'),
        }),
      )
      requireOwner(staff, a, employee, note)
    } else if (op === 'staff.plans.toggle') {
      const plan = found(
        this.#staffStore.staffPlan({ tenantId: a.tenant, spaceId: space(a), planId: id(input, 'planId') }),
      )
      const role = staff.assignment(a, plan.assignment_id)
      staff.authorize(a, staff.profile(a, plan.staff_id), role)
      staff.executor(role, false)
    } else if (op === 'staff.assignments.bind') {
      const employee = staff.profile(a, id(input, 'staffId'))
      if (id(input, 'mode') === 'position') staff.requireSupervisor(a, employee)
      else staff.personalGrant(a, employee)
    }
  }

  private list(a: Actor, input: Json, pending: boolean) {
    shape(input)
    const { staff } = this,
      { access } = staff
    const items: Json[] = []
    const permissions = access.permissions(a)
    const manager = permissions.has('staff.admin')
    const canConfirm = ['enterprise.write', 'enterprise.confirm', 'enterprise.receipt'].every((p) =>
      permissions.has(p),
    )
    for (const row of this.#staffStore.staffList({ tenantId: a.tenant, spaceId: space(a) })) {
      let supervisor = false
      if (a.actor === row.supervisor) {
        try {
          staff.requireSupervisor(a, row)
          supervisor = true
        } catch (error) {
          if (!(error instanceof Failure) || error.status >= 500) throw error
        }
      }
      const active = row.state === 'active'
      if (!supervisor && !manager && !active) continue
      const assignments: Json[] = [],
        cases: Json[] = []
      const item: Json = {
        ...summary(row),
        assignments,
        cases,
        plans: pending ? [] : this.plans.visible(a, row, supervisor),
      }
      if (!pending)
        for (const role of this.#staffStore.staffAssignments({
          tenantId: a.tenant,
          staffId: row.staff_id,
          expiresMs: Date.now(),
        })) {
          const position = role.mode === 'position'
          if (position ? supervisor || manager : a.actor === role.principal_id) {
            const grant: Json = {
              assignmentId: role.assignment_id,
              agentId: role.agent_id,
              version: role.version,
              mode: role.mode,
              expiresMs: role.expires_ms,
            }
            if (position && supervisor && active && canConfirm && staff.canPurchase(role))
              grant.purchase = true
            if ((!position || supervisor) && active) grant.inventory = this.inventory.choices(role)
            assignments.push(grant)
          }
        }
      for (const entry of this.#staffStore.staffCases({
        tenantId: a.tenant,
        staffId: row.staff_id,
        privateOwner: a.actor,
      })) {
        if (
          manager &&
          row.state === 'trial' &&
          entry.trial === 1 &&
          entry.state === 'closed' &&
          entry.verified_digest != null &&
          row.supervisor === entry.verified_by &&
          !('verifiedCaseId' in item)
        )
          item.verifiedCaseId = entry.case_id
        if (entry.private_owner == null && !supervisor) continue
        if (pending && ['closed', 'cancelled'].includes(entry.state)) continue
        let state: string
        try {
          if (entry.private_owner != null) staff.executor(staff.assignment(a, entry.assignment_id), false)
          state = this.cases.projected(a, entry)
        } catch (error) {
          if (!(error instanceof Failure) || error.status >= 500) throw error
          continue
        }
        if (pending) {
          if (state === 'working' || (state !== 'human' && !permissions.has('jobs.read'))) continue
          if (['waiting', 'confirm', 'ready', 'interaction_required'].includes(state) && !canConfirm) continue
          if (state === 'receipt' && !permissions.has('jobs.resume')) continue
          items.push({
            staffId: row.staff_id,
            caseId: entry.case_id,
            state,
            ...(state === 'human' ? {} : { dueMs: entry.due_ms }),
          })
          continue
        }
        cases.push({
          caseId: entry.case_id,
          state,
          trial: entry.trial === 1,
          revision: entry.revision,
        })
      }
      if (!pending) items.push(item)
    }
    return { items }
  }
}
