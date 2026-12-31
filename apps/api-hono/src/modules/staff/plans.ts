import type { Budget } from '../budget/public.ts'
import type { Views } from '../core/public.ts'
import {
  Failure,
  amount,
  bool,
  changed,
  choice,
  conflict,
  found,
  hash,
  id,
  positive,
  requiredColumn,
  revision,
  shape,
  space,
  string,
  text,
  write,
  type Actor,
  type Json,
} from '../core/public.ts'
import type { StaffCases } from './cases.ts'
import type { StaffDirectory } from './directory.ts'
import type { Proof, StaffInventory } from './inventory.ts'
import { StaffSchedule } from './schedule.ts'
import { StaffStore } from './store.generated.ts'

const body = 'staff.schedule'
function enabled(row: Views['StaffGetView']) {
  if (row.state !== 'active') throw Failure.forbidden()
}
function summary(plan: Views['StaffPlanView']): Json {
  const result: Json = {
    planId: plan.plan_id,
    staffId: plan.staff_id,
    assignmentId: plan.assignment_id,
    revision: plan.revision,
    kind: plan.kind,
    enabled: plan.enabled === 1,
    effectiveMs: plan.effective_ms,
  }
  if (plan.next_due != null) result.nextDue = plan.next_due
  if (plan.last_slot != null) result.lastSlot = plan.last_slot
  if (plan.last_decision != null) result.lastDecision = plan.last_decision
  return result
}
function clock(kind: string, spec: Json) {
  const weekday = 'weekday' in spec ? positive(spec, 'weekday') : 0
  return new StaffSchedule(kind, string(spec, 'time'), weekday)
}
function receipt(row: Views['StaffReceiptView'], duplicate: boolean): Json {
  return {
    caseId: row.case_id,
    jobId: row.job_id,
    operationKey: row.operation_key,
    duplicate,
    planId: row.plan_id,
    planRevision: row.plan_revision,
  }
}
function details(input: Json): Json {
  const hours = positive(input, 'hours')
  if (hours > 744) throw Failure.invalid()
  const spec: Json = {
    text: text(input, 'text', 16000),
    hours,
    useMemory: 'useMemory' in input && bool(input, 'useMemory'),
    catchup: 'catchup' in input && bool(input, 'catchup'),
  }
  if ('weekday' in input) spec.weekday = positive(input, 'weekday')
  if ('time' in input) spec.time = string(input, 'time')
  if ('source' in input) spec.source = id(input, 'source')
  return spec
}

export class StaffPlans {
  readonly #staffStore: StaffStore
  private readonly staff: StaffDirectory
  private readonly cases: StaffCases
  private readonly inventory: StaffInventory
  private readonly budget: Budget
  constructor(staff: StaffDirectory, cases: StaffCases, inventory: StaffInventory, budget: Budget) {
    this.#staffStore = new StaffStore(staff.db)
    this.staff = staff
    this.cases = cases
    this.inventory = inventory
    this.budget = budget
  }

  visible(a: Actor, row: Views['StaffGetView'], supervisor: boolean) {
    const { staff } = this
    const items: Json[] = []
    for (const plan of this.#staffStore.staffPlans({ tenantId: a.tenant, staffId: row.staff_id })) {
      const role = staff.assignment(a, plan.assignment_id)
      if (role.mode === 'position' ? !supervisor : a.actor !== plan.recipient) continue
      const value = summary(plan)
      try {
        staff.authorize(a, row, role)
        staff.executor(role, true)
        const spec = staff.access.content(a, body, plan.body_id)
        const skips = found(
          this.#staffStore.staffSkips({ tenantId: a.tenant, staffId: row.staff_id, planId: plan.plan_id }),
        )
        if (skips.skippedCount > 0) {
          value.skippedCount = skips.skippedCount
          value.lastSkippedMs = skips.lastSkippedMs
        }
        for (const key of [
          'text',
          'time',
          'source',
          'weekday',
          'hours',
          'useMemory',
          'catchup',
          'inventoryId',
        ])
          if (key in spec) value[key] = spec[key]
      } catch (error) {
        if (!(error instanceof Failure) || error.status >= 500) throw error
        delete value.assignmentId
        delete value.nextDue
        value.enabled = false
        value.lastDecision = 'review_required'
      }
      items.push(value)
    }
    return items
  }

  private lookup(a: Actor, plan: string) {
    return this.#staffStore.staffPlan({ tenantId: a.tenant, spaceId: space(a), planId: plan })
  }

  change(a: Actor, op: string, input: Json, proof: Proof | null) {
    const { staff } = this,
      { access } = staff
    const toggle = op.endsWith('toggle')
    if (toggle) write(input, 'planId', 'enabled')
    else
      write(
        input,
        'staffId',
        'planId',
        'assignmentId',
        'kind',
        'time',
        'weekday',
        'source',
        'text',
        'hours',
        'catchup',
        'useMemory',
        'inventoryId',
      )
    const plan = id(input, 'planId'),
      previous = this.lookup(a, plan)
    if (toggle) found(previous)
    const next = revision(input, previous?.revision ?? 0)
    const employee = toggle ? found(previous).staff_id : id(input, 'staffId')
    const row = staff.profile(a, employee)
    enabled(row)
    if (previous) {
      if (employee !== previous.staff_id) throw conflict()
      staff.authorize(a, row, staff.assignment(a, previous.assignment_id))
    }
    const role = staff.assignment(a, toggle ? found(previous).assignment_id : id(input, 'assignmentId'))
    staff.authorize(a, row, role)
    const assignee = staff.executor(role, true)
    const recipient = role.mode === 'position' ? row.supervisor : role.principal_id
    const kind = toggle ? found(previous).kind : choice(input, 'kind', 'daily', 'weekdays', 'weekly', 'event')
    const active = !toggle || bool(input, 'enabled')
    if (toggle && active === (found(previous).enabled === 1)) throw conflict()
    if (!previous && this.#staffStore.staffPlans({ tenantId: a.tenant, staffId: employee }).length >= 24)
      throw new Failure(409, 'PLAN_LIMIT')
    const now = Date.now()
    const spec = toggle ? access.content(a, body, found(previous).body_id) : details(input)
    let source = 'clock',
      due: number | null = null
    if (kind === 'event') {
      if ('time' in spec || 'weekday' in spec || spec.catchup) throw Failure.invalid()
      source = id(spec, 'source')
      staff.source(a.tenant, space(a), source)
      if (source === 'clock') throw Failure.invalid()
    } else {
      if ('source' in spec) throw Failure.invalid()
      due = clock(kind, spec).next(now)
    }
    if (!toggle && 'inventoryId' in input) {
      if (spec.useMemory) throw Failure.invalid()
      this.inventory.bind(spec, role, id(input, 'inventoryId'), proof)
    }
    if (active && 'inventoryId' in spec) this.inventory.check(spec, role)
    spec.budgetRevision = this.budget.balance(assignee).ruleRevision
    if (previous)
      changed(
        this.#staffStore.staffEndPlan({
          supersededMs: now,
          tenantId: a.tenant,
          planId: plan,
          revision: next - 1,
        }),
      )
    changed(
      this.#staffStore.staffBeginPlan({
        tenantId: a.tenant,
        spaceId: space(a),
        staffId: employee,
        planId: plan,
        revision: next,
        assignmentId: role.assignment_id,
        author: a.actor,
        recipient,
        kind,
        source,
        enabled: active ? 1 : 0,
        effectiveMs: now,
        nextDue: due,
        bodyId: access.putContent(a, body, spec),
      }),
    )
    return summary(found(this.lookup(a, plan)))
  }

  trigger(a: Actor, input: Json): Json {
    const event = 'eventId' in input
    if (event) shape(input, 'requestId', 'planId', 'eventId', 'businessId', 'source')
    else shape(input, 'requestId', 'planId')
    const { staff } = this
    const authorized = () => {
      const plan = found(this.lookup(a, id(input, 'planId')))
      if (event !== (plan.kind === 'event') || plan.enabled === 0) throw Failure.forbidden()
      const employee = staff.profile(a, plan.staff_id)
      enabled(employee)
      if (event) {
        if (plan.source !== id(input, 'source') || a.actor !== staff.source(a.tenant, space(a), plan.source))
          throw Failure.forbidden()
      } else staff.authorize(a, employee, staff.assignment(a, plan.assignment_id))
      return { plan, employee }
    }
    return staff.access.command(
      a,
      'staff.plans.triggerOnce',
      input,
      () => {
        const { plan, employee } = authorized()
        if (event) {
          const key = id(input, 'eventId'),
            business = id(input, 'businessId')
          const digest = hash(a.tenant, plan.source, key, business)
          return this.accept(plan, employee, key, digest, Date.now(), a.actor)
        }
        return this.due(plan, employee, Date.now())
      },
      event ? 'staff.event' : 'staff.trigger',
      authorized,
    )
  }

  private original(plan: Views['StaffPlanView'], key: string) {
    return this.#staffStore.staffReceipt({
      tenantId: plan.tenant_id,
      staffId: plan.staff_id,
      planId: plan.plan_id,
      source: plan.source,
      eventRef: key,
    })
  }

  private accept(
    plan: Views['StaffPlanView'],
    employee: Views['StaffGetView'],
    key: string,
    digest: string,
    slot: number,
    initiator: string,
  ) {
    const { staff } = this,
      { access } = staff
    const tenant = plan.tenant_id,
      scope = plan.space_id
    const old = this.original(plan, key)
    if (old) {
      if (old.input_digest !== digest) throw new Failure(409, 'SUBMISSION_CONFLICT')
      return receipt(old, true)
    }
    const role = found(
      this.#staffStore.staffAssignment({
        tenantId: tenant,
        assignmentId: plan.assignment_id,
        spaceId: scope,
      }),
    )
    const executor = staff.executor(role, true)
    if (plan.recipient !== (role.mode === 'position' ? employee.supervisor : role.principal_id))
      throw Failure.forbidden()
    const spec = access.load(tenant, body, plan.body_id)
    const balance = this.budget.balance(executor)
    if (
      balance.ruleRevision !== spec.budgetRevision ||
      amount(balance, 'limitE8') - amount(balance, 'spentE8') <= amount(balance, 'heldE8')
    )
      throw new Failure(409, 'BUDGET_REVIEW')
    const deadline = slot + positive(spec, 'hours') * 3_600_000
    if (slot < role.valid_from || slot >= role.expires_ms || slot < plan.effective_ms)
      throw Failure.forbidden()
    const task = this.cases.create(
      employee,
      role,
      executor,
      initiator,
      string(spec, 'text'),
      bool(spec, 'useMemory'),
      deadline,
      spec,
    )
    changed(
      this.#staffStore.staffAccept({
        tenantId: tenant,
        staffId: plan.staff_id,
        planId: plan.plan_id,
        planRevision: plan.revision,
        source: plan.source,
        eventRef: key,
        operationKey: digest,
        inputDigest: digest,
        caseId: task.caseId,
        jobId: task.jobId,
        dueMs: slot,
        createdMs: Date.now(),
      }),
    )
    return receipt(found(this.original(plan, key)), false)
  }

  private due(plan: Views['StaffPlanView'], employee: Views['StaffGetView'], now: number): Json {
    enabled(employee)
    const tenant = plan.tenant_id,
      key = plan.plan_id
    const spec = this.staff.access.load(tenant, body, plan.body_id)
    const schedule = clock(plan.kind, spec)
    const slot = schedule.latest(now)
    const prior = this.original(plan, String(slot))
    if (prior) return receipt(prior, true)
    if (slot < requiredColumn(plan.next_due)) {
      if (
        this.#staffStore.staffPriorSkip({
          tenantId: tenant,
          staffId: plan.staff_id,
          planId: key,
          dueMs: slot,
        }) ||
        this.#staffStore.staffSkipped({
          tenantId: tenant,
          staffId: plan.staff_id,
          planId: key,
          lastSlot: slot,
        })
      )
        return { state: 'skipped', planId: key, slot }
      throw new Failure(409, 'NOT_DUE')
    }
    const late = now - slot >= 60_000,
      eligible = !late || (bool(spec, 'catchup') && now - slot < positive(spec, 'hours') * 3_600_000)
    const decision = !eligible ? 'skipped' : late ? 'caught_up' : 'accepted'
    const skip = (time: number, reason: string) =>
      this.#staffStore.staffSkipSlot({
        tenantId: tenant,
        staffId: plan.staff_id,
        planId: key,
        planRevision: plan.revision,
        dueMs: time,
        recordedMs: now,
        reason,
      })
    for (const earlier of schedule.earlier(requiredColumn(plan.next_due), slot)) skip(earlier, 'earlier_slot')
    if (!eligible) skip(slot, bool(spec, 'catchup') ? 'deadline_elapsed' : 'catchup_disabled')
    changed(
      this.#staffStore.staffCursor({
        lastSlot: slot,
        nextDue: schedule.next(now),
        lastDecision: decision,
        tenantId: tenant,
        planId: key,
        revision: plan.revision,
      }),
    )
    if (!eligible) return { state: decision, planId: key, slot }
    return this.accept(plan, employee, String(slot), hash(tenant, key, String(slot)), slot, plan.recipient)
  }

  tick() {
    const { db, access } = this.staff
    for (const entry of access.config.tenants) {
      const tenant = id(entry, 'tenant'),
        now = Date.now()
      const ready = db.transaction(() => {
        this.#staffStore.staffExpirePlans({ tenantId: tenant, expiresMs: now })
        this.#staffStore.staffExpireCases({ updatedMs: now, tenantId: tenant, expiresMs: now })
        this.#staffStore.staffOverdueCases({ updatedMs: now, tenantId: tenant, dueMs: now })
        return this.#staffStore.staffDue({ tenantId: tenant, nextDue: now })
      })
      for (const row of ready) {
        const plan = row.plan_id
        try {
          db.transaction(() => {
            const current = this.#staffStore.staffPlan({
              tenantId: tenant,
              spaceId: row.space_id,
              planId: plan,
            })
            if (
              !current ||
              current.enabled === 0 ||
              current.revision !== row.revision ||
              requiredColumn(current.next_due) > now
            )
              return
            const employee = found(
              this.#staffStore.staffGet({
                tenantId: tenant,
                spaceId: row.space_id,
                staffId: current.staff_id,
              }),
            )
            this.due(current, employee, now)
          })
        } catch (error) {
          if (!(error instanceof Failure)) throw error
          if (error.status < 500)
            db.transaction(() =>
              this.#staffStore.staffSuspendPlan({
                lastDecision: 'review_required',
                tenantId: tenant,
                planId: plan,
                revision: row.revision,
              }),
            )
        }
      }
    }
  }
}
