import type { Db03Budget } from '../budget/public.ts'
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
  revision,
  shape,
  space,
  string,
  text,
  write,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { StaffCases } from './cases.ts'
import type { StaffDirectory } from './directory.ts'
import type { StaffInventory, Proof } from './inventory.ts'
import { StaffSchedule } from './schedule.ts'

const body = 'staff.schedule'
function enabled(row: Row) {
  if (row.text('state') !== 'active') throw Failure.forbidden()
}
function summary(plan: Row): Json {
  const result: Json = {
    planId: plan.text('plan_id'),
    staffId: plan.text('staff_id'),
    assignmentId: plan.text('assignment_id'),
    revision: plan.number('revision'),
    kind: plan.text('kind'),
    enabled: plan.number('enabled') === 1,
    effectiveMs: plan.number('effective_ms'),
  }
  if (plan.fields.next_due != null) result.nextDue = plan.number('next_due')
  if (plan.fields.last_slot != null) result.lastSlot = plan.number('last_slot')
  if (plan.fields.last_decision != null) result.lastDecision = plan.text('last_decision')
  return result
}
function clock(kind: string, spec: Json) {
  const weekday = 'weekday' in spec ? positive(spec, 'weekday') : 0
  return new StaffSchedule(kind, string(spec, 'time'), weekday)
}
function receipt(row: Row, duplicate: boolean): Json {
  return {
    caseId: row.text('case_id'),
    jobId: row.text('job_id'),
    operationKey: row.text('operation_key'),
    duplicate,
    planId: row.text('plan_id'),
    planRevision: row.number('plan_revision'),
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
  private readonly staff: StaffDirectory
  private readonly cases: StaffCases
  private readonly inventory: StaffInventory
  private readonly budget: Db03Budget
  constructor(staff: StaffDirectory, cases: StaffCases, inventory: StaffInventory, budget: Db03Budget) {
    this.staff = staff
    this.cases = cases
    this.inventory = inventory
    this.budget = budget
  }

  visible(a: Db03Actor, row: Row, supervisor: boolean) {
    const { staff } = this
    const items: Json[] = []
    for (const plan of staff.db.all('staff.plans', a.tenant, row.text('staff_id'))) {
      const role = staff.assignment(a, plan.text('assignment_id'))
      if (role.text('mode') === 'position' ? !supervisor : a.actor !== plan.text('recipient')) continue
      const value = summary(plan)
      try {
        staff.authorize(a, row, role)
        staff.executor(role, true)
        const spec = staff.access.content(a, body, plan.text('body_id'))
        const skips = found(staff.db.one('staff.skips', a.tenant, row.text('staff_id'), plan.text('plan_id')))
        if (skips.number('skippedCount') > 0) {
          value.skippedCount = skips.number('skippedCount')
          value.lastSkippedMs = skips.number('lastSkippedMs')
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

  private lookup(a: Db03Actor, plan: string) {
    return this.staff.db.one('staff.plan', a.tenant, a.space, plan)
  }

  change(a: Db03Actor, op: string, input: Json, proof: Proof | null) {
    const { staff } = this,
      { db, access } = staff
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
    const next = revision(input, previous?.number('revision') ?? 0)
    const employee = toggle ? found(previous).text('staff_id') : id(input, 'staffId')
    const row = staff.profile(a, employee)
    enabled(row)
    if (previous) {
      if (employee !== previous.text('staff_id')) throw conflict()
      staff.authorize(a, row, staff.assignment(a, previous.text('assignment_id')))
    }
    const role = staff.assignment(
      a,
      toggle ? found(previous).text('assignment_id') : id(input, 'assignmentId'),
    )
    staff.authorize(a, row, role)
    const assignee = staff.executor(role, true)
    const recipient = role.text('mode') === 'position' ? row.text('supervisor') : role.text('principal_id')
    const kind = toggle
      ? found(previous).text('kind')
      : choice(input, 'kind', 'daily', 'weekdays', 'weekly', 'event')
    const active = !toggle || bool(input, 'enabled')
    if (toggle && active === (found(previous).number('enabled') === 1)) throw conflict()
    if (!previous && db.all('staff.plans', a.tenant, employee).length >= 24)
      throw new Failure(409, 'PLAN_LIMIT')
    const now = Date.now()
    const spec = toggle ? access.content(a, body, found(previous).text('body_id')) : details(input)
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
    if (previous) changed(db.update('staff.endPlan', now, a.tenant, plan, next - 1))
    changed(
      db.update(
        'staff.beginPlan',
        a.tenant,
        a.space,
        employee,
        plan,
        next,
        role.text('assignment_id'),
        a.actor,
        recipient,
        kind,
        source,
        active ? 1 : 0,
        now,
        due,
        access.putContent(a, body, spec),
      ),
    )
    return summary(found(this.lookup(a, plan)))
  }

  trigger(a: Db03Actor, input: Json): Json {
    const event = 'eventId' in input
    if (event) shape(input, 'requestId', 'planId', 'eventId', 'businessId', 'source')
    else shape(input, 'requestId', 'planId')
    const { staff } = this
    const authorized = () => {
      const plan = found(this.lookup(a, id(input, 'planId')))
      if (event !== (plan.text('kind') === 'event') || plan.number('enabled') === 0) throw Failure.forbidden()
      const employee = staff.profile(a, plan.text('staff_id'))
      enabled(employee)
      if (event) {
        if (
          plan.text('source') !== id(input, 'source') ||
          a.actor !== staff.source(a.tenant, space(a), plan.text('source'))
        )
          throw Failure.forbidden()
      } else staff.authorize(a, employee, staff.assignment(a, plan.text('assignment_id')))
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
          const digest = hash(a.tenant, plan.text('source'), key, business)
          return this.accept(plan, employee, key, digest, Date.now(), a.actor)
        }
        return this.due(plan, employee, Date.now())
      },
      event ? 'staff.event' : 'staff.trigger',
      authorized,
    )
  }

  private original(plan: Row, key: string) {
    return this.staff.db.one(
      'staff.receipt',
      plan.text('tenant_id'),
      plan.text('staff_id'),
      plan.text('plan_id'),
      plan.text('source'),
      key,
    )
  }

  private accept(plan: Row, employee: Row, key: string, digest: string, slot: number, initiator: string) {
    const { staff } = this,
      { db, access } = staff
    const tenant = plan.text('tenant_id'),
      scope = plan.text('space_id')
    const old = this.original(plan, key)
    if (old) {
      if (old.text('input_digest') !== digest) throw new Failure(409, 'SUBMISSION_CONFLICT')
      return receipt(old, true)
    }
    const role = found(db.one('staff.assignment', tenant, plan.text('assignment_id'), scope))
    const executor = staff.executor(role, true)
    if (
      plan.text('recipient') !==
      (role.text('mode') === 'position' ? employee.text('supervisor') : role.text('principal_id'))
    )
      throw Failure.forbidden()
    const spec = access.load(tenant, body, plan.text('body_id'))
    const balance = this.budget.balance(executor)
    if (
      balance.ruleRevision !== spec.budgetRevision ||
      amount(balance, 'limitE8') - amount(balance, 'spentE8') <= amount(balance, 'heldE8')
    )
      throw new Failure(409, 'BUDGET_REVIEW')
    const deadline = slot + positive(spec, 'hours') * 3_600_000
    if (
      slot < role.number('valid_from') ||
      slot >= role.number('expires_ms') ||
      slot < plan.number('effective_ms')
    )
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
      db.update(
        'staff.accept',
        tenant,
        plan.text('staff_id'),
        plan.text('plan_id'),
        plan.number('revision'),
        plan.text('source'),
        key,
        digest,
        digest,
        task.caseId,
        task.jobId,
        slot,
        Date.now(),
      ),
    )
    return receipt(found(this.original(plan, key)), false)
  }

  private due(plan: Row, employee: Row, now: number): Json {
    enabled(employee)
    const tenant = plan.text('tenant_id'),
      key = plan.text('plan_id')
    const spec = this.staff.access.load(tenant, body, plan.text('body_id'))
    const schedule = clock(plan.text('kind'), spec)
    const slot = schedule.latest(now)
    const prior = this.original(plan, String(slot))
    if (prior) return receipt(prior, true)
    if (slot < plan.number('next_due')) {
      if (
        this.staff.db.one('staff.priorSkip', tenant, plan.text('staff_id'), key, slot) ||
        this.staff.db.one('staff.skipped', tenant, plan.text('staff_id'), key, slot)
      )
        return { state: 'skipped', planId: key, slot }
      throw new Failure(409, 'NOT_DUE')
    }
    const late = now - slot >= 60_000,
      eligible = !late || (bool(spec, 'catchup') && now - slot < positive(spec, 'hours') * 3_600_000)
    const decision = !eligible ? 'skipped' : late ? 'caught_up' : 'accepted'
    const skip = (time: number, reason: string) =>
      this.staff.db.update(
        'staff.skipSlot',
        tenant,
        plan.text('staff_id'),
        key,
        plan.number('revision'),
        time,
        now,
        reason,
      )
    for (const earlier of schedule.earlier(plan.number('next_due'), slot)) skip(earlier, 'earlier_slot')
    if (!eligible) skip(slot, bool(spec, 'catchup') ? 'deadline_elapsed' : 'catchup_disabled')
    changed(
      this.staff.db.update(
        'staff.cursor',
        slot,
        schedule.next(now),
        decision,
        tenant,
        key,
        plan.number('revision'),
      ),
    )
    if (!eligible) return { state: decision, planId: key, slot }
    return this.accept(
      plan,
      employee,
      String(slot),
      hash(tenant, key, String(slot)),
      slot,
      plan.text('recipient'),
    )
  }

  tick() {
    const { db, access } = this.staff
    for (const entry of access.config.tenants) {
      const tenant = id(entry, 'tenant'),
        now = Date.now()
      const ready = db.transaction(() => {
        db.update('staff.expirePlans', tenant, now)
        db.update('staff.expireCases', now, tenant, now)
        db.update('staff.overdueCases', now, tenant, now)
        return db.all('staff.due', tenant, now)
      })
      for (const row of ready) {
        const plan = row.text('plan_id')
        try {
          db.transaction(() => {
            const current = db.one('staff.plan', tenant, row.text('space_id'), plan)
            if (
              !current ||
              current.number('enabled') === 0 ||
              current.number('revision') !== row.number('revision') ||
              current.number('next_due') > now
            )
              return
            const employee = found(
              db.one('staff.get', tenant, row.text('space_id'), current.text('staff_id')),
            )
            this.due(current, employee, now)
          })
        } catch (error) {
          if (!(error instanceof Failure)) throw error
          if (error.status < 500)
            db.transaction(() =>
              db.update('staff.suspendPlan', 'review_required', tenant, plan, row.number('revision')),
            )
        }
      }
    }
  }
}
