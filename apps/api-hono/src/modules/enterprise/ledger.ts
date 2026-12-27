import type { Db03Access } from '../access/public.ts'
import type { Db03Budget } from '../budget/public.ts'
import {
  Failure,
  changed,
  conflict,
  id,
  positive,
  shape,
  space,
  string,
  type Database,
  type Db03Actor,
  type Row,
  type Json,
} from '../core/public.ts'
import type { Gateway } from './gateway.ts'

export type EnterpriseJobs = {
  purchaseState(a: Db03Actor, job: string): Json
  requireTool(a: Db03Actor, job: string, tool: string): void
  requireReceipt(a: Db03Actor, job: string, tool: string): void
  toolResult(a: Db03Actor, job: string, call: string, status: string, operationId: string | null): void
}
export type InventoryDuty = {
  id: string
  mode: string
  position: string
  sku: string
  digest: string
  basis: string
}
export type InventoryValidator = {
  buyer(
    a: Db03Actor,
    job: string,
    write: boolean,
  ): { actor: Db03Actor; staffId: string; approver: string } | null
  require(a: Db03Actor, job: string): InventoryDuty
  refresh(a: Db03Actor, job: string): Promise<void>
}
export const READ = 'enterprise.read',
  WRITE = 'enterprise.write',
  RECEIPT = 'enterprise.receipt'
export const INPUT = 'enterprise-arguments',
  OUTPUT = 'enterprise-outcome',
  SESSION = 'enterprise-caller',
  ENVELOPE = 'enterprise-delivery'
export const statuses = new Set(['pending', 'approved', 'done', 'rejected', 'cancelled', 'denied'])
export const closed = new Set(['succeeded', 'rejected', 'cancelled', 'failed'])

export function optional(row: Row, column: string) {
  return row.fields[column] == null ? null : row.text(column)
}
export function expect(valid: boolean) {
  if (!valid) throw conflict()
}
export function writing(action: string) {
  return action === 'stock.submit' || action === 'stock.cancel'
}

export function actionFor(tool: string, args: Json) {
  switch (tool) {
    case 'submit_outbound':
      shape(args, 'sku', 'quantity')
      if (positive(args, 'quantity') > 20) throw Failure.invalid()
      break
    case 'stock_lookup':
    case 'stock_availability':
      shape(args, 'sku')
      break
    case 'cancel_outbound':
      shape(args, 'original')
      id(args, 'original')
      return 'stock.cancel'
    case 'get_outbound':
      shape(args, 'operationId')
      id(args, 'operationId')
      return 'stock.receipt'
    default:
      throw Failure.invalid()
  }
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(string(args, 'sku'))) throw Failure.invalid()
  return tool === 'submit_outbound' ? 'stock.submit' : 'stock.read'
}

export function stateFor(action: string, status: string) {
  if (action === 'stock.receipt' && statuses.has(status)) return 'succeeded'
  if (action === 'stock.cancel') {
    if (status === 'cancelled') return 'succeeded'
    if (status === 'done') throw Failure.malformed()
  }
  switch (status) {
    case 'approved':
    case 'pending':
      return 'enterprise_pending'
    case 'done':
      return 'succeeded'
    case 'denied':
      return 'failed'
    case 'rejected':
      return 'rejected'
    case 'cancelled':
      return 'cancelled'
    case 'unknown':
      return 'unknown'
    case 'unsent':
      return 'confirmation'
    default:
      throw Failure.malformed()
  }
}

export type Outcome = {
  state: string
  operation: string | null
  revision: number
  business: string | null
  interaction?: string | null
  round?: number
  current?: number
  receipt?: string | null
  intent?: number
}

export class Ledger {
  readonly db: Database
  readonly access: Db03Access
  readonly budget: Db03Budget
  readonly endpoint: Gateway
  readonly siteChecks = new Map<string, () => void>()
  private workflows?: EnterpriseJobs
  private assignments?: InventoryValidator

  constructor(db: Database, access: Db03Access, budget: Db03Budget, endpoint: Gateway) {
    this.db = db
    this.access = access
    this.budget = budget
    this.endpoint = endpoint
  }
  attach(jobs: EnterpriseJobs) {
    if (this.workflows) throw Failure.unavailable()
    this.workflows = jobs
  }
  inventory(validator: InventoryValidator) {
    if (this.assignments) throw Failure.unavailable()
    this.assignments = validator
  }
  get jobs() {
    if (!this.workflows) throw Failure.unavailable()
    return this.workflows
  }
  buyer(a: Db03Actor, job: string, write: boolean) {
    return this.assignments?.buyer(a, job, write) ?? null
  }
  get validator() {
    if (!this.assignments) throw Failure.forbidden()
    return this.assignments
  }

  row(tenant: string, call: string) {
    const item = this.db.one('enterprise.call', tenant, call)
    if (!item || this.endpoint.client !== item.text('installation_ref')) throw Failure.invisible()
    return item
  }

  owned(a: Db03Actor, call: string) {
    const item = this.row(a.tenant, call)
    if (a.actor !== item.text('member_id') || space(a) !== item.text('space_id')) throw Failure.invisible()
    if (
      a.identityEpoch !== item.number('identity_epoch') ||
      this.access.member(a, space(a)) !== item.number('membership_epoch')
    )
      throw Failure.forbidden()
    return item
  }

  duty(a: Db03Actor, item: Row) {
    if (item.text('tool') !== 'stock_lookup') throw Failure.forbidden()
    const duty = this.validator.require(a, item.text('job_id'))
    if (
      duty.position !== item.text('step_id') ||
      duty.sku !== this.access.content(a, INPUT, item.text('input_ref')).sku
    )
      throw Failure.forbidden()
    return duty
  }

  original(a: Db03Actor, args: Json, consumed: boolean) {
    this.access.require(a, 'enterprise.cancel')
    this.access.require(a, RECEIPT)
    const source = this.db.one(
      'enterprise.byOperation',
      a.tenant,
      this.endpoint.client,
      space(a),
      a.actor,
      id(args, 'original'),
    )
    if (!source) throw Failure.invisible()
    const original = this.owned(a, source.text('call_id'))
    if (original.text('action') !== 'stock.submit') throw Failure.invisible()
    this.jobs.requireReceipt(a, original.text('job_id'), original.text('tool'))
    expect(
      consumed ||
        (original.text('state') === 'enterprise_pending' && original.fields.operation_status === 'pending'),
    )
  }

  enabled(a: Db03Actor, item: Row) {
    if (item.fields.site_request_id != null) {
      this.access.require(a, READ)
      const check = this.siteChecks.get(item.text('call_id'))
      if (!check) throw Failure.forbidden()
      check()
      return
    }
    this.access.require(a, WRITE)
    this.jobs.requireTool(a, item.text('job_id'), item.text('tool'))
    if (a.sessionId.startsWith('staff:')) this.duty(a, item)
    if (item.text('action') === 'stock.receipt') this.access.require(a, RECEIPT)
    if (item.text('action') === 'stock.cancel') {
      const prior = this.db.one('enterprise.consumed', a.tenant, item.text('call_id'))
      this.original(a, this.access.content(a, INPUT, item.text('input_ref')), !!prior)
    }
  }

  view(item: Row): Json {
    const result: Json = {
      id: item.text('call_id'),
      jobId: optional(item, 'job_id'),
      tool: item.text('tool'),
      status: item.text('state'),
      revision: item.number('revision'),
    }
    if (item.fields.operation_id != null) result.operationId = item.text('operation_id')
    if (item.fields.operation_status != null) result.businessStatus = item.text('operation_status')
    if (result.status === 'interaction_required')
      result.url = this.endpoint.origin + '/gateway/v1/interactions/' + item.text('interaction_id') + '/start'
    return result
  }

  notify(a: Db03Actor, call: string) {
    const item = this.row(a.tenant, call)
    this.jobs.toolResult(a, item.text('job_id'), call, item.text('state'), optional(item, 'operation_id'))
    return this.view(item)
  }

  response(a: Db03Actor, call: string, permission: string, withArgs = false) {
    this.access.require(a, permission)
    const item = this.owned(a, call)
    if (item.fields.site_request_id != null) throw Failure.invisible()
    if (permission === RECEIPT) this.jobs.requireReceipt(a, item.text('job_id'), item.text('tool'))
    else this.jobs.requireTool(a, item.text('job_id'), item.text('tool'))
    const result = this.view(item)
    if (withArgs && permission === RECEIPT) {
      result.args = this.access.content(a, INPUT, item.text('input_ref'))
      const receipt = this.ticket(item)
      if (receipt) result.receiptId = receipt.text('receipt_id')
    }
    if (
      item.fields.receipt_ref != null &&
      (withArgs || item.text('action') !== 'stock.receipt') &&
      this.access.permissions(a).has(RECEIPT)
    )
      result.result = this.access.content(a, OUTPUT, item.text('receipt_ref'))
    return result
  }

  private ticket(item: Row) {
    if (item.text('action') !== 'stock.submit') return null
    return this.db.one(
      'enterprise.ticket',
      item.text('tenant_id'),
      this.endpoint.client,
      item.text('call_id'),
    )
  }

  rememberTicket(item: Row, operation: string, revision: number, status: string, receipt: string) {
    expect(item.text('action') === 'stock.submit' && ['done', 'denied'].includes(status))
    this.db.update(
      'enterprise.storeReceipt',
      item.text('tenant_id'),
      this.endpoint.client,
      item.text('call_id'),
      operation,
      receipt,
      revision,
      Date.now(),
    )
    const saved = this.ticket(item)
    expect(
      !!saved &&
        saved.text('receipt_id') === receipt &&
        saved.text('operation_id') === operation &&
        saved.number('operation_revision') === revision,
    )
  }

  settle(a: Db03Actor, permit: Row | null, sent: boolean) {
    if (!permit || permit.number('probe') === 1 || permit.fields.settled_ms != null) return
    this.budget.settle(a, 'enterprise/' + permit.text('outbox_id'), sent ? permit.number('price_e8') : 0)
    changed(this.db.update('enterprise.settled', Date.now(), a.tenant, permit.text('outbox_id')))
  }

  outcome(item: Row, value: Outcome) {
    if (item.text('action') === 'stock.submit' && value.business === 'done' && !this.ticket(item))
      value.state = 'unknown'
    changed(
      this.db.update(
        'enterprise.outcome',
        value.state,
        value.operation,
        value.revision,
        value.business,
        value.interaction ?? null,
        value.round ?? 0,
        value.current ?? 0,
        value.receipt ?? null,
        value.intent ?? item.number('intent_revision'),
        Date.now(),
        item.text('tenant_id'),
        item.text('call_id'),
        item.number('revision'),
      ),
    )
  }
}
