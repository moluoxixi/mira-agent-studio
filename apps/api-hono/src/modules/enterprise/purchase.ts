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
  shape,
  space,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import { INPUT, OUTPUT, RECEIPT, WRITE, expect, optional, type Ledger } from './ledger.ts'
import { Shipment } from './shipment.ts'

export const TOOL = 'purchase_fulfillment'
export type Buyer = { actor: Db03Actor; approver: string; staffId?: string }
const fingerprint = (step: string, args: Json) => hash(TOOL, step, digest(args))

// Each confirmation authorizes a single immutable step. The original job and
// registered assignment determine the buyer, never the submitted form.
export class Purchase {
  readonly ledger: Ledger
  readonly dispatch: Shipment
  constructor(ledger: Ledger) {
    this.ledger = ledger
    this.dispatch = new Shipment(this)
  }

  private operation(a: Db03Actor, input: Json) {
    const { db, endpoint } = this.ledger
    return db
      .one('enterprise.purchaseOperation', a.tenant, endpoint.client, space(a), id(input, 'operationId'))
      ?.text('call_id')
  }
  handles(a: Db03Actor, input: Json) {
    if ('id' in input)
      return this.ledger.db.transaction(
        () => this.ledger.row(a.tenant, id(input, 'id')).text('tool') === TOOL,
      )
    if ('operationId' in input) return this.ledger.db.transaction(() => !!this.operation(a, input))
    return input.tool === TOOL
  }

  handle(a: Db03Actor, operation: string, input: Json) {
    switch (operation) {
      case 'enterprise.prepare':
        return this.prepare(a, input)
      case 'enterprise.confirm':
        return this.confirm(a, input)
      case 'enterprise.receipt': {
        shape(input, 'id' in input ? 'id' : 'operationId')
        const call =
          'id' in input ? id(input, 'id') : this.ledger.db.transaction(() => this.operation(a, input))
        if (!call) throw Failure.invisible()
        return this.dispatch.receipt(a, call)
      }
      default:
        throw Failure.forbidden()
    }
  }

  private buyer(a: Db03Actor, job: string, write: boolean): Buyer {
    const position = this.ledger.buyer(a, job, write)
    if (!position && a.sessionId.startsWith('staff:')) throw Failure.forbidden()
    const buyer = position ?? { actor: a, approver: a.actor }
    this.ledger.access.require(buyer.actor, write ? WRITE : RECEIPT)
    if (write) this.ledger.jobs.requireTool(buyer.actor, job, TOOL)
    else this.ledger.jobs.requireReceipt(buyer.actor, job, TOOL)
    return buyer
  }

  owner(a: Db03Actor, item: Row, write: boolean) {
    if (item.text('tool') !== TOOL || item.text('space_id') !== space(a)) throw Failure.forbidden()
    const buyer = this.buyer(a, item.text('job_id'), write)
    this.ledger.owned(buyer.actor, item.text('call_id'))
    return buyer
  }

  current(buyer: Buyer, item: Row) {
    const state = this.ledger.jobs.purchaseState(buyer.actor, item.text('job_id'))
    expect(state.purchaseStep === item.text('step_id') && state.callId === item.text('call_id'))
    return state
  }

  private previous(a: Db03Actor, job: string, step: string) {
    if (step === 'purchase') return null
    const key = step === 'reserve' ? 'purchase' : step === 'ship' ? 'reserve' : null
    if (!key) throw Failure.invalid()
    const { db, endpoint, access } = this.ledger
    const prior = found(db.one('enterprise.original', a.tenant, endpoint.client, job, key, 1))
    this.ledger.owned(a, prior.text('call_id'))
    expect(
      prior.text('tool') === TOOL &&
        prior.text('state') === 'succeeded' &&
        prior.fields.operation_status === 'done' &&
        !!prior.fields.operation_id &&
        !!prior.fields.receipt_ref,
    )
    const receipt = access.content(a, OUTPUT, prior.text('receipt_ref'))
    expect(
      receipt.operationId === prior.text('operation_id') && receipt.step === key && receipt.status === 'done',
    )
    return prior
  }
  previousId(a: Db03Actor, item: Row) {
    const prior = this.previous(a, item.text('job_id'), item.text('step_id'))
    if (!prior) return null
    expect(prior.text('input_ref') === item.text('input_ref'))
    return prior.text('operation_id')
  }
  args(a: Db03Actor, item: Row) {
    const params = this.ledger.access.content(a, INPUT, item.text('input_ref'))
    expect(fingerprint(item.text('step_id'), params) === item.text('input_digest'))
    return params
  }
  view(a: Db03Actor, item: Row): Json {
    return { ...this.ledger.view(item), step: item.text('step_id'), args: this.args(a, item) }
  }

  private announce(a: Db03Actor, call: string) {
    const item = this.ledger.row(a.tenant, call)
    this.ledger.jobs.toolResult(
      a,
      item.text('job_id'),
      call,
      item.text('state'),
      optional(item, 'operation_id'),
    )
    return this.view(a, item)
  }
  private prepare(a: Db03Actor, input: Json) {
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
    const { db, access, jobs, endpoint } = this.ledger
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
        const original = db.one('enterprise.original', a.tenant, endpoint.client, job, step, 1)
        const key = fingerprint(step, args)
        if (original) {
          this.ledger.owned(who, original.text('call_id'))
          if (original.text('input_digest') !== key) throw new Failure(409, 'SUBMISSION_CONFLICT')
          return this.view(who, original)
        }
        expect(state.state === 'waiting' && !state.callId)
        const call = Database.id()
        changed(
          db.update(
            'enterprise.prepare',
            a.tenant,
            call,
            endpoint.client,
            space(a),
            who.actor,
            who.identityEpoch,
            access.member(who, space(who)),
            job,
            step,
            1,
            TOOL,
            'procurement.' + step,
            key,
            prior ? prior.text('input_ref') : access.putContent(who, INPUT, args),
            'confirmation',
            Date.now(),
          ),
        )
        return this.announce(who, call)
      },
      WRITE,
      () => {
        this.buyer(a, job, false)
      },
    )
  }
  private confirm(a: Db03Actor, input: Json) {
    shape(input, 'requestId', 'id', 'expectedRevision', 'decision')
    const call = id(input, 'id'),
      decision = id(input, 'decision')
    if (!['confirm', 'reject'].includes(decision)) throw Failure.invalid()
    const { db, access } = this.ledger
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
        expect(revision === item.number('revision') && item.text('state') === 'confirmation')
        const state = this.current(buyer, item)
        expect(state.state === 'waiting' || state.state === 'confirm')
        this.args(buyer.actor, item)
        this.previousId(buyer.actor, item)
        const now = Date.now(),
          expires = now + 300000
        const intent = access.putContent(a, 'enterprise-confirmation', {
          session: a.sessionId,
          epoch: a.identityEpoch,
          membership: access.member(a, space(a)),
          attemptId: id(state, 'attemptId'),
        })
        changed(
          db.update(
            'enterprise.intent',
            a.tenant,
            call,
            revision,
            intent,
            a.actor,
            item.text('input_digest'),
            decision,
            now,
            expires,
          ),
        )
        changed(
          db.update(
            'enterprise.confirm',
            decision === 'confirm' ? 'ready' : 'cancelled',
            intent,
            expires,
            now,
            a.tenant,
            call,
            revision,
          ),
        )
        return this.announce(buyer.actor, call)
      },
      'enterprise.confirm',
      () => {
        this.owner(a, this.ledger.row(a.tenant, call), false)
      },
    )
  }

  retry(a: Db03Actor, job: string, call: string) {
    const item = this.ledger.owned(a, call),
      buyer = this.owner(a, item, true)
    expect(
      item.text('job_id') === job &&
        this.current(buyer, item).state === 'waiting' &&
        !!item.fields.receipt_ref,
    )
    const evidence = this.ledger.access.content(a, OUTPUT, item.text('receipt_ref'))
    expect(
      evidence.status === 'not_delivered' &&
        evidence.operationId === item.fields.operation_id &&
        evidence.revision === item.number('operation_revision') &&
        evidence.step === item.text('step_id'),
    )
    this.previousId(a, item)
    changed(this.ledger.db.update('enterprise.retry', Date.now(), a.tenant, call, item.number('revision')))
    this.announce(a, call)
  }

  async execute(a: Db03Actor, job: string, attempt: string) {
    await this.ledger.access.refreshPrincipal(a)
    await this.dispatch.execute(a, job, attempt)
  }

  summary(a: Db03Actor, item: Row) {
    this.owner(a, item, false)
    const args = this.args(a, item)
    expect(
      item.text('step_id') === 'ship' &&
        item.fields.operation_status === 'done' &&
        !!this.previousId(a, item),
    )
    const receipt = this.ledger.access.content(a, OUTPUT, item.text('receipt_ref'))
    expect(item.fields.operation_id === receipt.operationId && receipt.status === 'done')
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
