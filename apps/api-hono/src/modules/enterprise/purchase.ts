import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  asObject,
  changed,
  digest,
  found,
  hash,
  id,
  positive,
  requiredColumn,
  shape,
  space,
  type Actor,
  type Json,
} from '../core/public.ts'
import { INPUT, OUTPUT, RECEIPT, WRITE, expect, type Ledger } from './ledger.ts'
import { EnterpriseStore } from './store.generated.ts'

export const TOOL = 'purchase_fulfillment'
export type Buyer = { actor: Actor; approver: string; staffId?: string }
const fingerprint = (step: string, args: Json) => hash(TOOL, step, digest(args))

// Each confirmation authorizes a single immutable step. The original job and
// registered assignment determine the buyer, never the submitted form.
export class Purchase {
  readonly #enterpriseStore: EnterpriseStore
  readonly ledger: Ledger
  constructor(ledger: Ledger) {
    this.#enterpriseStore = new EnterpriseStore(ledger.db)
    this.ledger = ledger
  }

  operation(a: Actor, input: Json) {
    const { endpoint } = this.ledger
    return this.#enterpriseStore.enterprisePurchaseOperation({
      tenantId: a.tenant,
      installationRef: endpoint.client,
      spaceId: space(a),
      operationId: id(input, 'operationId'),
    })?.call_id
  }

  private buyer(a: Actor, job: string, write: boolean): Buyer {
    const position = this.ledger.buyer(a, job, write)
    if (!position && a.sessionId.startsWith('staff:')) throw Failure.forbidden()
    const buyer = position ?? { actor: a, approver: a.actor }
    this.ledger.access.require(buyer.actor, write ? WRITE : RECEIPT)
    if (write) this.ledger.jobs.requireTool(buyer.actor, job, TOOL)
    else this.ledger.jobs.requireReceipt(buyer.actor, job, TOOL)
    return buyer
  }

  owner(a: Actor, item: Views['EnterpriseOriginalView'], write: boolean) {
    if (item.tool !== TOOL || item.space_id !== space(a)) throw Failure.forbidden()
    const buyer = this.buyer(a, requiredColumn(item.job_id), write)
    this.ledger.owned(buyer.actor, item.call_id)
    return buyer
  }

  current(buyer: Buyer, item: Views['EnterpriseOriginalView']) {
    const state = this.ledger.jobs.purchaseState(buyer.actor, requiredColumn(item.job_id))
    expect(state.purchaseStep === item.step_id && state.callId === item.call_id)
    return state
  }

  private previous(a: Actor, job: string, step: string) {
    if (step === 'purchase') return null
    const key = step === 'reserve' ? 'purchase' : step === 'ship' ? 'reserve' : null
    if (!key) throw Failure.invalid()
    const { endpoint, access } = this.ledger
    const prior = found(
      this.#enterpriseStore.enterpriseOriginal({
        tenantId: a.tenant,
        installationRef: endpoint.client,
        jobId: job,
        stepId: key,
        ordinal: 1,
      }),
    )
    this.ledger.owned(a, prior.call_id)
    expect(
      prior.tool === TOOL &&
        prior.state === 'succeeded' &&
        prior.operation_status === 'done' &&
        !!prior.operation_id &&
        !!prior.receipt_ref,
    )
    const receipt = access.content(a, OUTPUT, requiredColumn(prior.receipt_ref))
    expect(receipt.operationId === prior.operation_id && receipt.step === key && receipt.status === 'done')
    return prior
  }
  previousId(a: Actor, item: Views['EnterpriseOriginalView']) {
    const prior = this.previous(a, requiredColumn(item.job_id), item.step_id)
    if (!prior) return null
    expect(prior.input_ref === item.input_ref)
    return prior.operation_id
  }
  args(a: Actor, item: Views['EnterpriseOriginalView']) {
    const params = this.ledger.access.content(a, INPUT, item.input_ref)
    expect(fingerprint(item.step_id, params) === item.input_digest)
    return params
  }
  view(a: Actor, item: Views['EnterpriseOriginalView']): Json {
    return { ...this.ledger.view(item), step: item.step_id, args: this.args(a, item) }
  }

  private announce(a: Actor, call: string) {
    const item = this.ledger.row(a.tenant, call)
    this.ledger.jobs.toolResult(a, requiredColumn(item.job_id), call, item.state, item.operation_id)
    return this.view(a, item)
  }
  prepare(a: Actor, input: Json) {
    shape(input, 'requestId', 'jobId', 'step', 'ordinal', 'tool', 'args')
    const job = id(input, 'jobId'),
      step = id(input, 'step'),
      params = asObject(input.args)
    if (input.tool !== TOOL || positive(input, 'ordinal') !== 1) throw Failure.invalid()
    if (step === 'purchase') {
      shape(params, 'reference', 'sku', 'quantity', 'destination')
      id(params, 'reference')
      id(params, 'destination')
      if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(id(params, 'sku')) || positive(params, 'quantity') > 20)
        throw Failure.invalid()
    } else shape(params)
    const { access, jobs, endpoint } = this.ledger
    return access.command(
      a,
      'enterprise.prepare',
      input,
      () => {
        const who = this.buyer(a, job, true).actor,
          state = jobs.purchaseState(who, job)
        expect(state.purchaseStep === step)
        const prior = this.previous(who, job, step)
        const args = prior ? this.args(who, prior) : params
        const original = this.#enterpriseStore.enterpriseOriginal({
          tenantId: a.tenant,
          installationRef: endpoint.client,
          jobId: job,
          stepId: step,
          ordinal: 1,
        })
        const key = fingerprint(step, args)
        if (original) {
          this.ledger.owned(who, original.call_id)
          if (original.input_digest !== key) throw new Failure(409, 'SUBMISSION_CONFLICT')
          return this.view(who, original)
        }
        expect(state.state === 'waiting' && !state.callId)
        const call = Database.id()
        changed(
          this.#enterpriseStore.enterprisePrepare({
            tenantId: a.tenant,
            callId: call,
            installationRef: endpoint.client,
            spaceId: space(a),
            memberId: who.actor,
            identityEpoch: who.identityEpoch,
            membershipEpoch: access.member(who, space(who)),
            jobId: job,
            stepId: step,
            ordinal: 1,
            tool: TOOL,
            action: 'procurement.' + step,
            inputDigest: key,
            inputRef: prior ? prior.input_ref : access.putContent(who, INPUT, args),
            state: 'confirmation',
            updatedMs: Date.now(),
          }),
        )
        return this.announce(who, call)
      },
      WRITE,
      () => {
        this.buyer(a, job, false)
      },
    )
  }
  confirm(a: Actor, input: Json) {
    shape(input, 'requestId', 'id', 'expectedRevision', 'decision')
    const call = id(input, 'id'),
      decision = id(input, 'decision')
    if (!['confirm', 'reject'].includes(decision)) throw Failure.invalid()
    const { access } = this.ledger
    return access.command(
      a,
      'enterprise.confirm',
      input,
      () => {
        access.require(a, WRITE)
        const item = this.ledger.row(a.tenant, call),
          buyer = this.owner(a, item, true)
        if (buyer.approver !== a.actor) throw Failure.forbidden()
        const revision = positive(input, 'expectedRevision')
        expect(revision === item.revision && item.state === 'confirmation')
        const state = this.current(buyer, item)
        expect(state.state === 'waiting' || state.state === 'confirm')
        this.args(buyer.actor, item)
        this.previousId(buyer.actor, item)
        const intent = access.putContent(a, 'enterprise-confirmation', {
          session: a.sessionId,
          epoch: a.identityEpoch,
          membership: access.member(a, space(a)),
          attemptId: id(state, 'attemptId'),
        })
        this.ledger.recordIntent(a, item, decision, intent)
        return this.announce(buyer.actor, call)
      },
      'enterprise.confirm',
      () => {
        this.owner(a, this.ledger.row(a.tenant, call), false)
      },
    )
  }

  retry(a: Actor, job: string, call: string) {
    const item = this.ledger.owned(a, call),
      buyer = this.owner(a, item, true)
    expect(item.job_id === job && this.current(buyer, item).state === 'waiting' && !!item.receipt_ref)
    const evidence = this.ledger.access.content(a, OUTPUT, requiredColumn(item.receipt_ref))
    expect(
      evidence.status === 'not_delivered' &&
        evidence.operationId === item.operation_id &&
        evidence.revision === item.operation_revision &&
        evidence.step === item.step_id,
    )
    this.previousId(a, item)
    changed(
      this.#enterpriseStore.enterpriseRetry({
        updatedMs: Date.now(),
        tenantId: a.tenant,
        callId: call,
        revision: item.revision,
      }),
    )
    this.announce(a, call)
  }

  summary(a: Actor, item: Views['EnterpriseOriginalView']) {
    this.owner(a, item, false)
    const args = this.args(a, item)
    expect(item.step_id === 'ship' && item.operation_status === 'done' && !!this.previousId(a, item))
    const receipt = this.ledger.access.content(a, OUTPUT, requiredColumn(item.receipt_ref))
    expect(item.operation_id === receipt.operationId && receipt.status === 'done')
    return (
      '采购单 ' +
      args.reference +
      ' 已完成采购、预留和发货。商品 ' +
      args.sku +
      '，数量 ' +
      args.quantity +
      '，收货点 ' +
      args.destination +
      '。发货业务号 ' +
      receipt.operationId +
      '。'
    )
  }
}
