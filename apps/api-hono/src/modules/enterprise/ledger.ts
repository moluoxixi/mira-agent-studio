import { actionPolicy, warehouseAction, warehouseActions } from '@mira/contracts/tool-policy'
import type { Access } from '../access/public.ts'
import type { Budget } from '../budget/public.ts'
import type { Views } from '../core/public.ts'
import {
  Failure,
  changed,
  conflict,
  id,
  positive,
  requiredColumn,
  shape,
  space,
  string,
  type Actor,
  type Database,
  type Json,
} from '../core/public.ts'
import type { Gateway } from './gateway.ts'
import { type OrderSources } from './sources.ts'
import { EnterpriseStore } from './store.generated.ts'

export type EnterpriseJobs = {
  toolBinding(a: Actor, job: string, tool: string): import('@mira/contracts/tool-binding').ToolBinding
  purchaseState(a: Actor, job: string): Json
  requireTool(a: Actor, job: string, tool: string): void
  requireReceipt(a: Actor, job: string, tool: string): void
  toolResult(a: Actor, job: string, call: string, status: string, operationId: string | null): void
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
  buyer(a: Actor, job: string, write: boolean): { actor: Actor; staffId: string; approver: string } | null
  require(a: Actor, job: string): InventoryDuty
  refresh(a: Actor, job: string): Promise<void>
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

export function expect(valid: boolean) {
  if (!valid) throw conflict()
}
export function writing(action: string) {
  return actionPolicy(action).intent
}

export function actionFor(tool: string, args: Json) {
  if (!Object.hasOwn(warehouseActions, tool)) throw Failure.invalid()
  const action = warehouseAction(tool)
  switch (action) {
    case 'stock.submit':
      shape(args, 'sku', 'quantity')
      if (positive(args, 'quantity') > 20) throw Failure.invalid()
      break
    case 'stock.read':
      shape(args, 'sku')
      break
    case 'stock.cancel':
      shape(args, 'original')
      id(args, 'original')
      return 'stock.cancel'
    case 'stock.receipt':
      shape(args, 'operationId')
      id(args, 'operationId')
      return 'stock.receipt'
    default:
      throw Failure.invalid()
  }
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(string(args, 'sku'))) throw Failure.invalid()
  return action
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
  readonly sources: OrderSources
  readonly #enterpriseStore: EnterpriseStore
  readonly db: Database
  readonly access: Access
  readonly budget: Budget
  readonly endpoint: Gateway
  readonly siteChecks = new Map<string, () => void>()
  private workflows?: EnterpriseJobs
  private assignments?: InventoryValidator

  constructor(db: Database, access: Access, budget: Budget, endpoint: Gateway, sources: OrderSources) {
    this.sources = sources
    this.#enterpriseStore = new EnterpriseStore(db)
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
  buyer(a: Actor, job: string, write: boolean) {
    return this.assignments?.buyer(a, job, write) ?? null
  }
  get validator() {
    if (!this.assignments) throw Failure.forbidden()
    return this.assignments
  }

  row(tenant: string, call: string) {
    const item = this.#enterpriseStore.enterpriseCall({ tenantId: tenant, callId: call })
    if (!item || this.endpoint.client !== item.installation_ref) throw Failure.invisible()
    return item
  }

  owned(a: Actor, call: string) {
    const item = this.row(a.tenant, call)
    if (a.actor !== item.member_id || space(a) !== item.space_id) throw Failure.invisible()
    if (a.identityEpoch !== item.identity_epoch || this.access.member(a, space(a)) !== item.membership_epoch)
      throw Failure.forbidden()
    return item
  }

  recordIntent(a: Actor, item: Views['EnterpriseOriginalView'], decision: string, intent: string) {
    const now = Date.now(),
      expires = now + 300_000
    changed(
      this.#enterpriseStore.enterpriseIntent({
        tenantId: a.tenant,
        callId: item.call_id,
        callRevision: item.revision,
        confirmationId: intent,
        memberId: a.actor,
        inputDigest: item.input_digest,
        decision,
        confirmedMs: now,
        expiresMs: expires,
      }),
    )
    changed(
      this.#enterpriseStore.enterpriseConfirm({
        state: decision === 'confirm' ? 'ready' : 'cancelled',
        intentRef: intent,
        intentExpiresMs: expires,
        updatedMs: now,
        tenantId: a.tenant,
        callId: item.call_id,
        revision: item.revision,
      }),
    )
    return expires
  }

  duty(a: Actor, item: Views['EnterpriseOriginalView']) {
    if (item.tool !== 'stock_lookup') throw Failure.forbidden()
    const duty = this.validator.require(a, requiredColumn(item.job_id))
    if (duty.position !== item.step_id || duty.sku !== this.access.content(a, INPUT, item.input_ref).sku)
      throw Failure.forbidden()
    return duty
  }

  original(a: Actor, args: Json, consumed: boolean) {
    this.access.require(a, 'enterprise.cancel')
    this.access.require(a, RECEIPT)
    const source = this.#enterpriseStore.enterpriseByOperation({
      tenantId: a.tenant,
      installationRef: this.endpoint.client,
      spaceId: space(a),
      memberId: a.actor,
      operationId: id(args, 'original'),
    })
    if (!source) throw Failure.invisible()
    const original = this.owned(a, source.call_id)
    if (original.action !== 'stock.submit') throw Failure.invisible()
    this.jobs.requireReceipt(a, requiredColumn(original.job_id), original.tool)
    expect(consumed || (original.state === 'enterprise_pending' && original.operation_status === 'pending'))
  }

  enabled(a: Actor, item: Views['EnterpriseOriginalView']) {
    if (item.site_request_id != null) {
      this.access.require(a, READ)
      const check = this.siteChecks.get(item.call_id)
      if (!check) throw Failure.forbidden()
      check()
      return
    }
    this.access.require(a, WRITE)
    this.jobs.requireTool(a, requiredColumn(item.job_id), item.tool)
    if (a.sessionId.startsWith('staff:')) this.duty(a, item)
    if (item.action === 'stock.receipt') this.access.require(a, RECEIPT)
    if (item.action === 'stock.cancel') {
      const prior = this.#enterpriseStore.enterpriseConsumed({ tenantId: a.tenant, callId: item.call_id })
      this.original(a, this.access.content(a, INPUT, item.input_ref), !!prior)
    }
  }

  view(item: Views['EnterpriseOriginalView']): Json {
    const result: Json = {
      id: item.call_id,
      jobId: item.job_id,
      tool: item.tool,
      status: item.state,
      revision: item.revision,
    }
    if (item.operation_id != null) result.operationId = item.operation_id
    if (item.operation_status != null) result.businessStatus = item.operation_status
    if (result.status === 'interaction_required')
      result.url = this.endpoint.origin + '/gateway/v1/interactions/' + item.interaction_id + '/start'
    return result
  }

  notify(a: Actor, call: string) {
    const item = this.row(a.tenant, call)
    this.jobs.toolResult(a, requiredColumn(item.job_id), call, item.state, item.operation_id)
    return this.view(item)
  }

  response(a: Actor, call: string, permission: string, withArgs = false) {
    this.access.require(a, permission)
    const item = this.owned(a, call)
    if (item.site_request_id != null) throw Failure.invisible()
    if (permission === RECEIPT) this.jobs.requireReceipt(a, requiredColumn(item.job_id), item.tool)
    else this.jobs.requireTool(a, requiredColumn(item.job_id), item.tool)
    const result = this.view(item)
    if (withArgs && permission === RECEIPT) {
      result.args = this.access.content(a, INPUT, item.input_ref)
      const receipt = this.ticket(item)
      if (receipt) result.receiptId = receipt.receipt_id
    }
    if (
      item.receipt_ref != null &&
      (withArgs || item.action !== 'stock.receipt') &&
      this.access.permissions(a).has(RECEIPT)
    )
      result.result = this.access.content(a, OUTPUT, item.receipt_ref)
    return result
  }

  private ticket(item: Views['EnterpriseOriginalView']) {
    if (item.action !== 'stock.submit') return null
    return this.#enterpriseStore.enterpriseTicket({
      tenantId: item.tenant_id,
      installationRef: this.endpoint.client,
      callId: item.call_id,
    })
  }

  rememberTicket(
    item: Views['EnterpriseOriginalView'],
    operation: string,
    revision: number,
    status: string,
    receipt: string,
  ) {
    expect(item.action === 'stock.submit' && ['done', 'denied'].includes(status))
    this.#enterpriseStore.enterpriseStoreReceipt({
      tenantId: item.tenant_id,
      installationRef: this.endpoint.client,
      callId: item.call_id,
      operationId: operation,
      receiptId: receipt,
      operationRevision: revision,
      receivedMs: Date.now(),
    })
    const saved = this.ticket(item)
    expect(
      !!saved &&
        saved.receipt_id === receipt &&
        saved.operation_id === operation &&
        saved.operation_revision === revision,
    )
  }

  settle(a: Actor, permit: Views['EnterpriseOriginalEnvelopeView'] | null, sent: boolean) {
    if (!permit || permit.probe === 1 || permit.settled_ms != null) return
    this.budget.settle(a, 'enterprise/' + permit.outbox_id, sent ? permit.price_e8 : 0)
    changed(
      this.#enterpriseStore.enterpriseSettled({
        settledMs: Date.now(),
        tenantId: a.tenant,
        outboxId: permit.outbox_id,
      }),
    )
  }

  outcome(item: Views['EnterpriseOriginalView'], value: Outcome) {
    if (item.action === 'stock.submit' && value.business === 'done' && !this.ticket(item))
      value.state = 'unknown'
    changed(
      this.#enterpriseStore.enterpriseOutcome({
        state: value.state,
        operationId: value.operation,
        operationRevision: value.revision,
        operationStatus: value.business,
        interactionId: value.interaction ?? null,
        interactionRound: value.round ?? 0,
        interactionRevision: value.current ?? 0,
        receiptRef: value.receipt ?? null,
        intentRevision: value.intent ?? item.intent_revision,
        updatedMs: Date.now(),
        tenantId: item.tenant_id,
        callId: item.call_id,
        revision: item.revision,
      }),
    )
  }
}
