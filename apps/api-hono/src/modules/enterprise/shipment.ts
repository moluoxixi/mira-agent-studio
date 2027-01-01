import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  changed,
  digest,
  found,
  id,
  positive,
  requiredColumn,
  shape,
  string,
  type Actor,
  type Json,
} from '../core/public.ts'
import { caller } from './callbacks.ts'
import { price, type Plan } from './delivery.ts'
import { wireDigest } from './gateway.ts'
import { ENVELOPE, OUTPUT, RECEIPT, SESSION, WRITE, expect, type Ledger } from './ledger.ts'
import { TOOL, type Buyer, type Purchase } from './purchase.ts'
import { EnterpriseStore } from './store.generated.ts'

// Only the original job execution can create a dispatch permit. A probe reads
// an already issued business number and has no dispatch capability or price.
export class Shipment {
  readonly #enterpriseStore: EnterpriseStore
  private readonly purchase: Purchase
  private readonly ledger: Ledger
  constructor(purchase: Purchase) {
    this.#enterpriseStore = new EnterpriseStore(purchase.ledger.db)
    this.purchase = purchase
    this.ledger = purchase.ledger
  }

  private evidence(item: Views['EnterpriseOriginalView']) {
    const proof = found(
      this.#enterpriseStore.enterpriseIntentEvidence({
        tenantId: item.tenant_id,
        callId: item.call_id,
        confirmationId: requiredColumn(item.intent_ref),
      }),
    )
    if (
      proof.decision !== 'confirm' ||
      proof.input_digest !== item.input_digest ||
      proof.expires_ms !== item.intent_expires_ms
    )
      throw Failure.forbidden()
    return proof
  }

  private signer(item: Views['EnterpriseOriginalView'], attempt: string) {
    const { access } = this.ledger
    const proof = this.evidence(item),
      tenant = item.tenant_id,
      scope = item.space_id
    const session = access.load(tenant, 'enterprise-confirmation', proof.confirmation_id)
    const a: Actor = {
      tenant,
      actor: proof.member_id,
      space: scope,
      sessionId: string(session, 'session'),
      identityEpoch: positive(session, 'epoch'),
      node: false,
    }
    access.require(a, 'enterprise.confirm')
    access.require(a, WRITE)
    if (
      proof.expires_ms <= Date.now() ||
      attempt !== session.attemptId ||
      access.member(a, scope) !== session.membership ||
      this.purchase.owner(a, item, true).approver !== a.actor
    )
      throw Failure.forbidden()
    return a
  }

  private prepare(
    buyer: Buyer,
    item: Views['EnterpriseOriginalView'],
    attempt: string,
    probe: boolean,
  ): Plan {
    const { access, budget, endpoint } = this.ledger,
      a = buyer.actor,
      proof = this.evidence(item)
    if (!probe) this.signer(item, attempt)
    const call = item.call_id,
      permit = Database.id()
    const now = Date.now(),
      expires = now + 45000,
      revision = item.revision + 1
    const data: Json = {
      ...endpoint.context(a),
      tool: TOOL,
      action: item.action,
      occurrence: 1,
      jobId: item.job_id,
      attemptId: attempt,
      mode: buyer.staffId ? 'position' : 'user',
      approver: buyer.approver,
      callId: call,
      step: item.step_id,
      permitId: permit,
      intentRef: proof.confirmation_id,
      intentRevision: proof.call_revision,
      intentExpiresMs: proof.expires_ms,
      expiresMs: expires,
      probe,
      ...(buyer.staffId ? { staffId: buyer.staffId } : {}),
      args: this.purchase.args(a, item),
    }
    const previous = this.purchase.previousId(a, item)
    if (previous) data.previousId = previous
    if (item.operation_id != null) data.operationId = item.operation_id
    const payload = JSON.stringify(data),
      cost = probe ? 0 : price(this.ledger, a, item)
    changed(
      this.#enterpriseStore.enterpriseSend({
        updatedMs: now,
        tenantId: a.tenant,
        callId: call,
        revision: item.revision,
        state: item.state,
      }),
    )
    changed(
      this.#enterpriseStore.enterprisePermit({
        tenantId: a.tenant,
        outboxId: permit,
        callId: call,
        callRevision: revision,
        requestHash: wireDigest(payload),
        sessionRef: access.putContent(a, SESSION, { session: a.sessionId }),
        interactionId: '',
        probe: probe ? 1 : 0,
        expiresMs: expires,
        priceE8: cost,
        envelopeRef: access.putContent(a, ENVELOPE, data),
        requestId: probe ? permit : attempt,
        command: probe ? 'purchase.status' : 'purchase.execute',
        createdMs: now,
      }),
    )
    changed(
      this.#enterpriseStore.enterpriseClaim({
        claimedMs: now,
        tenantId: a.tenant,
        outboxId: permit,
        expiresMs: now,
      }),
    )
    if (!probe) {
      budget.reserve(a, 'enterprise/' + permit, 'enterprise.purchase_fulfillment', cost, {
        basisId: this.ledger.sources.work.basis(a.tenant, requiredColumn(item.job_id)),
        jobId: requiredColumn(item.job_id),
      })
      budget.sent(a, 'enterprise/' + permit)
    }
    return { call, permit, revision, probe, payload }
  }

  async execute(a: Actor, job: string, attempt: string) {
    await this.ledger.access.refreshPrincipal(a)
    const plan = this.ledger.db.transaction(() => {
      const state = this.ledger.jobs.purchaseState(a, job)
      expect(state.state === 'running' && state.attemptId === attempt)
      const item = this.ledger.owned(a, id(state, 'callId')),
        buyer = this.purchase.owner(a, item, true)
      expect(job === item.job_id && item.state === 'ready')
      this.purchase.current(buyer, item)
      return this.prepare(buyer, item, attempt, false)
    })
    await this.deliver(a, plan)
  }

  async receipt(a: Actor, call: string) {
    const { db, access } = this.ledger
    const plan = db.transaction(() => {
      access.require(a, RECEIPT)
      let item = this.ledger.row(a.tenant, call)
      const buyer = this.purchase.owner(a, item, false)
      if (item.state === 'sending') {
        const pending = found(this.#enterpriseStore.enterpriseLatest({ tenantId: a.tenant, callId: call }))
        if (pending.expires_ms > Date.now()) return null
        this.finish(buyer.actor, item, pending, null)
        item = this.ledger.row(a.tenant, call)
      }
      if (!['enterprise_pending', 'unknown'].includes(item.state) || item.operation_id == null) return null
      return this.prepare(buyer, item, id(this.purchase.current(buyer, item), 'attemptId'), true)
    })
    if (plan) await this.deliver(a, plan)
    return db.transaction(() => {
      access.require(a, RECEIPT)
      const item = this.ledger.row(a.tenant, call)
      return this.purchase.view(this.purchase.owner(a, item, false).actor, item)
    })
  }

  private async deliver(a: Actor, plan: Plan) {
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
      if (item.revision !== plan.revision) return
      const ticket = found(
        this.#enterpriseStore.enterpriseLookup({
          tenantId: a.tenant,
          outboxId: plan.permit,
          callId: plan.call,
        }),
      )
      this.finish(caller(this.ledger, item, ticket), item, ticket, reply, denied)
    })
  }

  private finish(
    a: Actor,
    item: Views['EnterpriseOriginalView'],
    ticket: Views['EnterpriseOriginalEnvelopeView'],
    response: Json | null,
    denied = false,
  ) {
    const probe = ticket.probe === 1,
      consumed = ticket.consumed_ms != null
    const operation = consumed ? ticket.operation_id : item.operation_id
    let state = 'unknown',
      business = 'unknown',
      receipt: string | null = null,
      revision = item.operation_revision
    if (
      (consumed || probe) &&
      operation &&
      response &&
      operation === response.operationId &&
      item.step_id === response.step &&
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
    } else if (probe && ['pending', 'approved'].includes(item.operation_status ?? '')) {
      state = 'enterprise_pending'
      business = requiredColumn(item.operation_status)
    }
    changed(
      this.#enterpriseStore.enterpriseDelivered({
        delivery: response ? 'observed' : 'uncertain',
        tenantId: a.tenant,
        outboxId: ticket.outbox_id,
      }),
    )
    this.ledger.settle(a, ticket, consumed)
    this.ledger.outcome(item, {
      state,
      operation,
      revision,
      business,
      receipt,
      intent: this.evidence(item).call_revision,
    })
    this.ledger.jobs.toolResult(
      a,
      requiredColumn(item.job_id),
      item.call_id,
      business === 'not_delivered' ? business : state,
      operation,
    )
  }

  private validate(input: Json, consume: boolean, commit: boolean) {
    const { endpoint } = this.ledger
    const tenant = id(input, 'tenant'),
      call = id(input, 'callId'),
      permit = id(input, 'permitId')
    const item = this.ledger.row(tenant, call),
      ticket = found(
        this.#enterpriseStore.enterpriseLookup({ tenantId: tenant, outboxId: permit, callId: call }),
      )
    const operation = id(input, 'operationId')
    if (
      endpoint.client !== input.client ||
      input.action !== item.action ||
      input.actor !== item.member_id ||
      ticket.probe !== (consume ? 0 : 1) ||
      ticket.request_hash !== input.requestHash ||
      ticket.expires_ms <= Date.now() ||
      ticket.delivery !== 'sending' ||
      item.state !== 'sending' ||
      ticket.call_revision !== item.revision ||
      input.intentRevision !== this.evidence(item).call_revision ||
      (item.operation_id != null && item.operation_id !== operation)
    )
      throw Failure.forbidden()
    const actor = caller(this.ledger, item, ticket),
      buyer = this.purchase.owner(actor, item, consume)
    const state = this.purchase.current(buyer, item)
    if (!consume) return actor
    expect(state.state === 'running' && state.attemptId === ticket.request_id)
    const signer = this.signer(item, id(state, 'attemptId'))
    if (commit) {
      const now = Date.now()
      changed(
        this.#enterpriseStore.enterpriseConsume({
          consumedMs: now,
          dispatchEpoch: id(input, 'dispatchEpoch'),
          operationId: operation,
          intentRevision: positive(input, 'intentRevision'),
          tenantId: tenant,
          outboxId: permit,
          callId: call,
          callRevision: item.revision,
          expiresMs: now,
        }),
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
