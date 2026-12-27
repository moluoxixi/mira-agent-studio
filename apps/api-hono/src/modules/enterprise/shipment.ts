import {
  Database,
  Failure,
  changed,
  digest,
  found,
  id,
  positive,
  shape,
  string,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import { caller } from './callbacks.ts'
import { price, type Plan } from './delivery.ts'
import { wireDigest } from './gateway.ts'
import { ENVELOPE, OUTPUT, RECEIPT, SESSION, WRITE, expect, optional, type Ledger } from './ledger.ts'
import type { Buyer, Purchase } from './purchase.ts'

// Only the original job execution can create a dispatch permit. A probe reads
// an already issued business number and has no dispatch capability or price.
export class Shipment {
  private readonly purchase: Purchase
  private readonly ledger: Ledger
  constructor(purchase: Purchase) {
    this.purchase = purchase
    this.ledger = purchase.ledger
  }

  private evidence(item: Row) {
    const proof = found(
      this.ledger.db.one(
        'enterprise.intentEvidence',
        item.text('tenant_id'),
        item.text('call_id'),
        item.text('intent_ref'),
      ),
    )
    if (
      proof.text('decision') !== 'confirm' ||
      proof.text('input_digest') !== item.text('input_digest') ||
      proof.number('expires_ms') !== item.number('intent_expires_ms')
    )
      throw Failure.forbidden()
    return proof
  }

  private signer(item: Row, attempt: string) {
    const { access } = this.ledger
    const proof = this.evidence(item),
      tenant = item.text('tenant_id'),
      scope = item.text('space_id')
    const session = access.load(tenant, 'enterprise-confirmation', proof.text('confirmation_id'))
    const a: Db03Actor = {
      tenant,
      actor: proof.text('member_id'),
      space: scope,
      sessionId: string(session, 'session'),
      identityEpoch: positive(session, 'epoch'),
      node: false,
    }
    access.require(a, 'enterprise.confirm')
    access.require(a, WRITE)
    if (
      proof.number('expires_ms') <= Date.now() ||
      attempt !== session.attemptId ||
      access.member(a, scope) !== session.membership ||
      this.purchase.owner(a, item, true).approver !== a.actor
    )
      throw Failure.forbidden()
    return a
  }

  private prepare(buyer: Buyer, item: Row, attempt: string, probe: boolean): Plan {
    const { db, access, budget, endpoint } = this.ledger,
      a = buyer.actor,
      proof = this.evidence(item)
    if (!probe) this.signer(item, attempt)
    const call = item.text('call_id'),
      permit = Database.id()
    const now = Date.now(),
      expires = now + 45000,
      revision = item.number('revision') + 1
    const data: Json = {
      ...endpoint.context(a),
      tool: 'purchase_fulfillment',
      action: item.text('action'),
      occurrence: 1,
      jobId: item.text('job_id'),
      attemptId: attempt,
      mode: buyer.staffId ? 'position' : 'user',
      approver: buyer.approver,
      callId: call,
      step: item.text('step_id'),
      permitId: permit,
      intentRef: proof.text('confirmation_id'),
      intentRevision: proof.number('call_revision'),
      intentExpiresMs: proof.number('expires_ms'),
      expiresMs: expires,
      probe,
      ...(buyer.staffId ? { staffId: buyer.staffId } : {}),
      args: this.purchase.args(a, item),
    }
    const previous = this.purchase.previousId(a, item)
    if (previous) data.previousId = previous
    if (item.fields.operation_id != null) data.operationId = item.text('operation_id')
    const payload = JSON.stringify(data),
      cost = probe ? 0 : price(this.ledger, a, item)
    changed(db.update('enterprise.send', now, a.tenant, call, item.number('revision'), item.text('state')))
    changed(
      db.update(
        'enterprise.permit',
        a.tenant,
        permit,
        call,
        revision,
        wireDigest(payload),
        access.putContent(a, SESSION, { session: a.sessionId }),
        '',
        probe ? 1 : 0,
        expires,
        cost,
        access.putContent(a, ENVELOPE, data),
        probe ? permit : attempt,
        probe ? 'purchase.status' : 'purchase.execute',
        now,
      ),
    )
    changed(db.update('enterprise.claim', now, a.tenant, permit, now))
    if (!probe) {
      budget.reserve(a, 'enterprise/' + permit, 'enterprise.purchase_fulfillment', cost, {
        basisId: found(db.one('job.get', a.tenant, item.text('job_id'))).text('basis_id'),
        jobId: item.text('job_id'),
      })
      budget.sent(a, 'enterprise/' + permit)
    }
    return { call, permit, revision, probe, payload }
  }

  async execute(a: Db03Actor, job: string, attempt: string) {
    const plan = this.ledger.db.transaction(() => {
      const state = this.ledger.jobs.purchaseState(a, job)
      expect(state.state === 'running' && state.attemptId === attempt)
      const item = this.ledger.owned(a, id(state, 'callId')),
        buyer = this.purchase.owner(a, item, true)
      expect(job === item.text('job_id') && item.text('state') === 'ready')
      this.purchase.current(buyer, item)
      return this.prepare(buyer, item, attempt, false)
    })
    await this.deliver(a, plan)
  }

  async receipt(a: Db03Actor, call: string) {
    const { db, access } = this.ledger
    const plan = db.transaction(() => {
      access.require(a, RECEIPT)
      let item = this.ledger.row(a.tenant, call)
      const buyer = this.purchase.owner(a, item, false)
      if (item.text('state') === 'sending') {
        const pending = found(db.one('enterprise.latest', a.tenant, call))
        if (pending.number('expires_ms') > Date.now()) return null
        this.finish(buyer.actor, item, pending, null)
        item = this.ledger.row(a.tenant, call)
      }
      if (!['enterprise_pending', 'unknown'].includes(item.text('state')) || item.fields.operation_id == null)
        return null
      return this.prepare(buyer, item, id(this.purchase.current(buyer, item), 'attemptId'), true)
    })
    if (plan) await this.deliver(a, plan)
    return db.transaction(() => {
      access.require(a, RECEIPT)
      const item = this.ledger.row(a.tenant, call)
      return this.purchase.view(this.purchase.owner(a, item, false).actor, item)
    })
  }

  private async deliver(a: Db03Actor, plan: Plan) {
    let reply: Json | null = null,
      denied = false
    try {
      reply = await this.ledger.endpoint.post(plan.probe ? 'operations/resolve' : 'invocations', plan.payload)
    } catch (error) {
      if (!(error instanceof Failure)) throw error
      denied = error.status === 403
    }
    this.ledger.db.transaction(() => {
      const item = this.ledger.row(a.tenant, plan.call)
      if (item.number('revision') !== plan.revision) return
      const ticket = found(this.ledger.db.one('enterprise.lookup', a.tenant, plan.permit, plan.call))
      this.finish(caller(this.ledger, item, ticket), item, ticket, reply, denied)
    })
  }

  private finish(a: Db03Actor, item: Row, ticket: Row, response: Json | null, denied = false) {
    const probe = ticket.number('probe') === 1,
      consumed = ticket.fields.consumed_ms != null
    const operation = consumed ? ticket.text('operation_id') : optional(item, 'operation_id')
    let state = 'unknown',
      business = 'unknown',
      receipt: string | null = null,
      revision = item.number('operation_revision')
    if (
      (consumed || probe) &&
      operation &&
      response &&
      operation === response.operationId &&
      item.text('step_id') === response.step &&
      this.purchase.args(a, item).reference === response.reference &&
      typeof response.revision === 'number' &&
      Number.isSafeInteger(response.revision) &&
      response.revision > revision &&
      typeof response.status === 'string' &&
      ['done', 'rejected', 'approved', 'pending', 'not_delivered'].includes(response.status)
    ) {
      business = response.status
      revision = response.revision
      state =
        business === 'done'
          ? 'succeeded'
          : ['not_delivered', 'rejected'].includes(business)
            ? 'failed'
            : 'enterprise_pending'
      receipt = this.ledger.access.putContent(a, OUTPUT, response)
    } else if (!probe && !consumed && denied) {
      state = 'failed'
      business = 'not_authorized'
    } else if (probe && ['pending', 'approved'].includes(optional(item, 'operation_status') ?? '')) {
      state = 'enterprise_pending'
      business = item.text('operation_status')
    }
    changed(
      this.ledger.db.update(
        'enterprise.delivered',
        response ? 'observed' : 'uncertain',
        a.tenant,
        ticket.text('outbox_id'),
      ),
    )
    this.ledger.settle(a, ticket, consumed)
    this.ledger.outcome(item, {
      state,
      operation,
      revision,
      business,
      receipt,
      intent: this.evidence(item).number('call_revision'),
    })
    this.ledger.jobs.toolResult(
      a,
      item.text('job_id'),
      item.text('call_id'),
      business === 'not_delivered' ? business : state,
      operation,
    )
  }

  private validate(input: Json, consume: boolean, commit: boolean) {
    const { db, endpoint } = this.ledger
    const tenant = id(input, 'tenant'),
      call = id(input, 'callId'),
      permit = id(input, 'permitId')
    const item = this.ledger.row(tenant, call),
      ticket = found(db.one('enterprise.lookup', tenant, permit, call))
    const operation = id(input, 'operationId')
    if (
      endpoint.client !== input.client ||
      input.action !== item.text('action') ||
      input.actor !== item.text('member_id') ||
      ticket.number('probe') !== (consume ? 0 : 1) ||
      ticket.text('request_hash') !== input.requestHash ||
      ticket.number('expires_ms') <= Date.now() ||
      ticket.text('delivery') !== 'sending' ||
      item.text('state') !== 'sending' ||
      ticket.number('call_revision') !== item.number('revision') ||
      input.intentRevision !== this.evidence(item).number('call_revision') ||
      (item.fields.operation_id != null && item.text('operation_id') !== operation)
    )
      throw Failure.forbidden()
    const actor = caller(this.ledger, item, ticket),
      buyer = this.purchase.owner(actor, item, consume)
    const state = this.purchase.current(buyer, item)
    if (!consume) return actor
    expect(state.state === 'running' && state.attemptId === ticket.text('request_id'))
    const signer = this.signer(item, id(state, 'attemptId'))
    if (commit) {
      const now = Date.now()
      changed(
        db.update(
          'enterprise.consume',
          now,
          id(input, 'dispatchEpoch'),
          operation,
          positive(input, 'intentRevision'),
          tenant,
          permit,
          call,
          item.number('revision'),
          now,
        ),
      )
    }
    return signer
  }

  async verify(path: string, input: Json) {
    const { db, access } = this.ledger
    const consume = path === '/api/gateway/dispatch-authorizations/consume'
    if (!consume && path !== '/api/gateway/dispatch-authorizations/check') throw Failure.invisible()
    shape(
      input,
      'tenant',
      'client',
      'actor',
      'callId',
      'permitId',
      'action',
      'requestHash',
      'dispatchEpoch',
      'operationId',
      'intentRevision',
    )
    const actor = db.transaction(() => this.validate(input, consume, false))
    await access.refreshPrincipal(actor)
    return db.transaction(() => {
      if (digest(actor) !== digest(this.validate(input, consume, true))) throw Failure.forbidden()
      return {
        callId: id(input, 'callId'),
        permitId: id(input, 'permitId'),
        requestHash: id(input, 'requestHash'),
        dispatchEpoch: id(input, 'dispatchEpoch'),
        expiresAt: Date.now() + 3000,
      }
    })
  }
}
