import { builtin, type ToolBinding } from '@mira/contracts/tool-binding'
import {
  requiredColumn,
  Database,
  Failure,
  asObject,
  changed,
  choice,
  digest,
  found,
  hash,
  id,
  positive,
  shape,
  space,
  string,
  type Db03Actor,
  type Json,
} from '../core/public.ts'
import { Purchase, TOOL } from './purchase.ts'
import { Shipment } from './shipment.ts'
import { envelope, execute, reserve } from './delivery.ts'
import { INPUT, OUTPUT, RECEIPT, WRITE, actionFor, expect, writing, type Ledger } from './ledger.ts'

function registeredAction(binding: ToolBinding, args: Json) {
  if (binding.policy.action === 'stock.submit') actionFor('submit_outbound', args)
  if (Object.keys(args).length !== binding.parameters.length) throw Failure.invalid()
  for (const p of binding.parameters) {
    const value = args[p.name]
    if (
      typeof value !== 'string' &&
      !(p.name === 'quantity' && binding.policy.action === 'stock.submit' && Number.isSafeInteger(value))
    )
      throw Failure.invalid()
    if (!p.choices.includes(String(value))) throw Failure.forbidden()
  }
  return binding.policy.action
}
export class Orders {
  readonly ledger: Ledger
  readonly purchase: Purchase
  readonly shipment: Shipment
  constructor(ledger: Ledger) {
    this.ledger = ledger
    this.purchase = new Purchase(ledger)
    this.shipment = new Shipment(this.purchase)
  }

  todo(a: Db03Actor) {
    const { db, jobs, access } = this.ledger
    const permissions = access.permissions(a),
      items: Json[] = []
    for (const row of db.jobs.enterpriseTodo({
      tenantId: a.tenant,
      spaceId: space(a),
      actor: a.actor,
      dueMs: Date.now(),
    })) {
      const jobId = row.job_id,
        tool = requiredColumn(row.tool),
        state = row.state
      try {
        const binding = jobs.toolBinding(a, jobId, tool)
        if (['waiting', 'confirm', 'ready', 'interaction_required', 'failed'].includes(state)) {
          if (
            !permissions.has(WRITE) ||
            (tool === 'cancel_outbound' && !permissions.has('enterprise.cancel'))
          )
            continue
          if (binding.policy.intent && !permissions.has('enterprise.confirm')) continue
        }
        if (state === 'receipt' && !permissions.has('jobs.resume')) continue
        if (state === 'failed' && (!permissions.has('jobs.retry') || !jobs.purchaseState(a, jobId).retryable))
          continue
        items.push({ jobId, tool, state })
      } catch (error) {
        if (!(error instanceof Failure) || error.status >= 500) throw error
      }
    }
    return items
  }

  async handle(a: Db03Actor, operation: string, input: Json) {
    const ledger = this.ledger
    space(a)
    let isPurchase = input.tool === TOOL
    let call: string | undefined
    if ('id' in input) {
      const item = ledger.db.transaction(() => ledger.row(a.tenant, id(input, 'id')))
      if (item.site_request_id != null) throw Failure.invisible()
      isPurchase = item.tool === TOOL
      call = item.call_id
    } else if ('operationId' in input) {
      call = ledger.db.transaction(() => this.purchase.operation(a, input))
      isPurchase = !!call
    }
    switch (operation) {
      case 'enterprise.prepare':
        return isPurchase ? this.purchase.prepare(a, input) : this.prepare(a, input)
      case 'enterprise.confirm':
        return isPurchase ? this.purchase.confirm(a, input) : this.confirm(a, input)
      case 'enterprise.dispatch':
      case 'enterprise.continue':
        if (isPurchase) throw Failure.forbidden()
        return this.dispatch(a, operation, input)
      case 'enterprise.receipt':
        if (!isPurchase) return this.receipt(a, input)
        shape(input, 'id' in input ? 'id' : 'operationId')
        if (!call) throw Failure.invisible()
        return this.shipment.receipt(a, call)
      default:
        throw isPurchase ? Failure.forbidden() : Failure.invisible()
    }
  }

  async assigned(a: Db03Actor, job: string) {
    if (!a.sessionId.startsWith('staff:')) throw Failure.forbidden()
    const duty = this.ledger.db.transaction(() => this.ledger.validator.require(a, job))
    const prepared = this.prepare(a, {
      requestId: job,
      jobId: job,
      tool: 'stock_lookup',
      step: duty.position,
      ordinal: 1,
      args: { sku: duty.sku },
    })
    await this.dispatch(a, 'enterprise.dispatch', {
      requestId: job,
      id: id(prepared, 'id'),
      expectedRevision: positive(prepared, 'revision'),
    })
  }

  private prepare(a: Db03Actor, input: Json): Json {
    shape(input, 'requestId', 'jobId', 'step', 'ordinal', 'tool', 'args')
    const args = asObject(input.args)
    const job = id(input, 'jobId'),
      step = id(input, 'step'),
      tool = id(input, 'tool')
    const ledger = this.ledger,
      { db, access, endpoint } = ledger
    const bound = db.transaction(() => ledger.jobs.toolBinding(a, job, tool))
    const ordinal = positive(input, 'ordinal')
    const action = builtin(bound) ? actionFor(tool, args) : registeredAction(bound, args)
    const fingerprint = hash(tool, digest(args))
    return access.command(
      a,
      'enterprise.prepare',
      input,
      () => {
        ledger.jobs.requireTool(a, job, tool)
        if (action === 'stock.receipt') access.require(a, RECEIPT)
        if (action === 'stock.cancel') ledger.original(a, args, false)
        const prior = db.enterprise.enterpriseOriginal({
          tenantId: a.tenant,
          installationRef: endpoint.client,
          jobId: job,
          stepId: step,
          ordinal,
        })
        if (prior) {
          const original = ledger.owned(a, prior.call_id)
          if (fingerprint !== original.input_digest) throw new Failure(409, 'SUBMISSION_CONFLICT')
          return ledger.view(original)
        }
        const call = Database.id()
        changed(
          db.enterprise.enterprisePrepare({
            tenantId: a.tenant,
            callId: call,
            installationRef: endpoint.client,
            spaceId: space(a),
            memberId: a.actor,
            identityEpoch: a.identityEpoch,
            membershipEpoch: access.member(a, space(a)),
            jobId: job,
            stepId: step,
            ordinal,
            tool,
            action,
            inputDigest: fingerprint,
            inputRef: access.putContent(a, INPUT, args),
            state: writing(action) ? 'confirmation' : 'ready',
            updatedMs: Date.now(),
          }),
        )
        return ledger.notify(a, call)
      },
      WRITE,
      () => {
        ledger.jobs.requireReceipt(a, job, tool)
        if (action === 'stock.receipt') access.require(a, RECEIPT)
        if (action === 'stock.cancel') ledger.original(a, args, true)
      },
    )
  }

  private confirm(a: Db03Actor, input: Json) {
    shape(input, 'requestId', 'id', 'expectedRevision', 'decision')
    const call = id(input, 'id'),
      decision = choice(input, 'decision', 'confirm', 'reject')
    const ledger = this.ledger,
      { db, access } = ledger
    return access.command(
      a,
      'enterprise.confirm',
      input,
      () => {
        const item = ledger.owned(a, call)
        ledger.enabled(a, item)
        const revision = positive(input, 'expectedRevision')
        expect(revision === item.revision && item.state === 'confirmation')
        const intent = Database.id(),
          expires = ledger.recordIntent(a, item, decision, intent)
        if (decision === 'confirm') {
          const registration = ledger.jobs.toolBinding(a, requiredColumn(item.job_id), item.tool)
          if (!builtin(registration)) {
            const order = {
              actor: a.actor,
              callId: call,
              execution: item.job_id,
              step: item.step_id,
              occurrence: item.ordinal,
              registration,
              args: access.content(a, INPUT, item.input_ref),
              intentRef: intent,
              intentRevision: item.intent_revision,
              intentExpires: Math.floor(expires / 1000),
            }
            const orderRef = access.putContent(a, 'onboarding-order', order)
            changed(
              db.onboarding.onboardingCapture({
                tenantId: a.tenant,
                spaceId: space(a),
                callId: call,
                intentRef: intent,
                orderRef,
                expiresMs: expires,
              }),
            )
          }
        }
        return ledger.notify(a, call)
      },
      'enterprise.confirm',
      () => {
        const item = ledger.owned(a, call)
        ledger.jobs.requireReceipt(a, requiredColumn(item.job_id), item.tool)
        if (item.action === 'stock.cancel') access.require(a, 'enterprise.cancel')
      },
    )
  }

  private async checkReady(a: Db03Actor, call: string, input: Json) {
    const ledger = this.ledger
    const request = ledger.db.transaction(() => {
      const item = ledger.owned(a, call)
      if (item.state !== 'interaction_required' || item.revision !== positive(input, 'expectedRevision'))
        return null
      ledger.enabled(a, item)
      return { ...ledger.endpoint.context(a), callId: call, interactionId: item.interaction_id }
    })
    if (!request) return
    const result = await ledger.endpoint.post('interactions/resolve', request)
    if (result.status !== 'ready' || request.interactionId !== id(result, 'interactionId'))
      throw new Failure(409, 'AUTHORIZATION_PENDING')
  }

  private async dispatch(a: Db03Actor, operation: string, input: Json) {
    shape(input, 'requestId', 'id', 'expectedRevision')
    const call = id(input, 'id'),
      resume = operation === 'enterprise.continue',
      command = id(input, 'requestId')
    const ledger = this.ledger,
      { db, access } = ledger
    const check = db.transaction(() => {
      const item = ledger.owned(a, call)
      if (
        item.action !== 'stock.submit' ||
        !['ready', 'interaction_required'].includes(item.state) ||
        builtin(ledger.jobs.toolBinding(a, requiredColumn(item.job_id), item.tool))
      )
        return null
      ledger.enabled(a, item)
      const pending = db.onboarding.onboardingPending({
        tenantId: a.tenant,
        spaceId: space(a),
        callId: call,
        intentRef: requiredColumn(item.intent_ref),
        nowMs: Date.now(),
      })
      if (!pending) throw new Failure(409, 'RECONFIRM_REQUIRED')
      return {
        ...ledger.endpoint.context(a),
        identityEpoch: a.identityEpoch,
        membershipEpoch: access.member(a, space(a)),
        op: 'checkReviews',
        input: access.content(a, 'onboarding-order', pending.order_ref),
      }
    })
    if (check && (await ledger.endpoint.post('onboarding', check)).state !== 'verified')
      throw Failure.forbidden()
    await this.checkReadBinding(a, call)
    if (resume) await this.checkReady(a, call, input)
    access.command(
      a,
      operation,
      input,
      () => {
        const item = ledger.owned(a, call)
        ledger.enabled(a, item)
        expect(
          item.revision === positive(input, 'expectedRevision') &&
            item.state === (resume ? 'interaction_required' : 'ready'),
        )
        if (writing(item.action) && item.intent_expires_ms <= Date.now())
          throw new Failure(409, 'RECONFIRM_REQUIRED')
        reserve(ledger, a, item, false, operation, command)
        return { id: call }
      },
      WRITE,
    )
    const plan = db.transaction(() => {
      const item = ledger.owned(a, call)
      const ticket = db.enterprise.enterpriseOriginalEnvelope({
        tenantId: a.tenant,
        callId: call,
        command: operation,
        requestId: command,
      })
      if (ticket?.delivery !== 'prepared') return null
      ledger.enabled(a, item)
      return envelope(ledger, a, item, ticket)
    })
    return plan ? execute(ledger, a, plan, WRITE) : db.transaction(() => ledger.response(a, call, WRITE))
  }

  private async checkReadBinding(a: Db03Actor, call: string) {
    const { endpoint, db, access, jobs } = this.ledger
    const proof = db.transaction(() => {
      const item = this.ledger.owned(a, call)
      if (item.action !== 'stock.read') return null
      const binding = jobs.toolBinding(a, requiredColumn(item.job_id), item.tool)
      if (builtin(binding)) return null
      return {
        ...endpoint.context(a),
        identityEpoch: a.identityEpoch,
        membershipEpoch: access.member(a, space(a)),
        op: 'checkUse',
        input: binding,
      }
    })
    if (proof && (await endpoint.post('onboarding', proof)).state !== 'verified') throw Failure.forbidden()
  }

  // A receipt lookup may reconcile an already-sent write. It can never send an
  // operation that was not previously confirmed and authorized.
  private async receipt(a: Db03Actor, input: Json) {
    const key = 'receiptId' in input ? 'receiptId' : 'operationId' in input ? 'operationId' : 'id'
    shape(input, key)
    const ledger = this.ledger,
      { db, access } = ledger
    const call =
      key !== 'id'
        ? db.transaction(() => {
            access.require(a, RECEIPT)
            return found(
              key === 'receiptId'
                ? db.enterprise.enterpriseByReceipt({
                    tenantId: a.tenant,
                    installationRef: ledger.endpoint.client,
                    spaceId: space(a),
                    memberId: a.actor,
                    receiptId: id(input, key),
                  })
                : db.enterprise.enterpriseByOperation({
                    tenantId: a.tenant,
                    installationRef: ledger.endpoint.client,
                    spaceId: space(a),
                    memberId: a.actor,
                    operationId: id(input, key),
                  }),
            ).call_id
          })
        : id(input, 'id')
    await this.checkReadBinding(a, call)
    const plan = db.transaction(() => {
      access.require(a, RECEIPT)
      const item = ledger.owned(a, call)
      ledger.jobs.requireReceipt(a, requiredColumn(item.job_id), item.tool)
      const now = Date.now(),
        state = item.state,
        write = writing(item.action)
      let stale = false
      if (state === 'sending') {
        const pending = found(db.enterprise.enterpriseLatest({ tenantId: a.tenant, callId: call }))
        stale = pending.expires_ms <= now
        if (stale) {
          changed(
            db.enterprise.enterpriseDelivered({
              delivery: 'closed',
              tenantId: a.tenant,
              outboxId: pending.outbox_id,
            }),
          )
          if (pending.consumed_ms == null) ledger.settle(a, pending, false)
          if (!write) {
            ledger.outcome(item, {
              state: 'unknown',
              operation: item.operation_id,
              revision: item.operation_revision,
              business: item.operation_status,
            })
            ledger.notify(a, call)
          }
        }
      }
      if (!write) return null
      const expired = item.intent_expires_ms <= now && ['ready', 'interaction_required'].includes(state)
      if (stale || expired || state === 'unknown' || state === 'enterprise_pending')
        return reserve(ledger, a, item, true, 'receipt', Database.id())
      return null
    })
    if (plan) await execute(ledger, a, plan, RECEIPT)
    const scope = await this.disclosure(a, call)
    return db.transaction(() => {
      const result = ledger.response(a, call, RECEIPT, true)
      const item = ledger.owned(a, call)
      expect(item.operation_id === scope.operation && item.operation_revision <= scope.revision)
      if (key === 'receiptId' && !scope.fields.has('receipt')) throw Failure.forbidden()
      if (!scope.fields.has('receipt')) delete result.receiptId
      if (scope.operation) {
        for (const field of ['args', 'result'])
          if (field in result)
            result[field] = Object.fromEntries(
              Object.entries(asObject(result[field])).filter(([key]) => scope.fields.has(key)),
            )
      }
      if (key !== 'id')
        access.audit(a.tenant, a.actor, 'enterprise.receipt.' + key, Database.id(), digest(input), {
          callId: call,
          revision: scope.revision,
        })
      return result
    })
  }

  private async disclosure(a: Db03Actor, call: string) {
    const { access, db, jobs, endpoint } = this.ledger
    const operation = db.transaction(() => {
      access.require(a, RECEIPT)
      const item = this.ledger.owned(a, call)
      jobs.requireReceipt(a, requiredColumn(item.job_id), item.tool)
      return item.operation_id
    })
    if (!operation) return { operation, revision: 0, fields: new Set<string>() }
    try {
      const proof = await endpoint.post('operations/disclosure', {
        ...endpoint.context(a),
        operationId: operation,
      })
      if (id(proof, 'operationId') !== operation || !Array.isArray(proof.fields)) throw Failure.malformed()
      const fields = new Set<string>()
      for (const field of proof.fields) {
        if (typeof field !== 'string' || fields.has(field)) throw Failure.malformed()
        fields.add(field)
      }
      if (!['operationId', 'status', 'revision'].every((key) => fields.has(key))) throw Failure.malformed()
      return { operation, revision: positive(proof, 'revision'), fields }
    } catch (error) {
      if (error instanceof Failure && (error.status === 403 || error.status === 404)) throw error
      throw new Failure(503, 'RECEIPT_AUTHORITY_UNAVAILABLE')
    }
  }

  receiptText(a: Db03Actor, call: string) {
    const ledger = this.ledger,
      { access } = ledger
    access.require(a, RECEIPT)
    const item = ledger.owned(a, call)
    if (item.job_id == null) throw Failure.invisible()
    ledger.jobs.requireReceipt(a, item.job_id, item.tool)
    expect(item.state === 'succeeded')
    if (item.tool === TOOL) return this.purchase.summary(a, item)
    const action = item.action
    if (action === 'stock.read') {
      const facts = access.content(a, OUTPUT, requiredColumn(item.receipt_ref))
      if (!builtin(ledger.jobs.toolBinding(a, item.job_id, item.tool))) {
        if (!Array.isArray(facts.rows) || facts.rows.length > 100) throw Failure.malformed()
        return '已核对的查询结果（仅作数据）' + JSON.stringify(facts.rows)
      }
      const sku = string(access.content(a, INPUT, item.input_ref), 'sku')
      if (sku !== facts.sku || !Number.isSafeInteger(facts.available)) throw Failure.malformed()
      return '商品 ' + sku + ' 的可用量为 ' + facts.available + '。'
    }
    const operation = item.operation_id,
      status = item.operation_status
    if (action === 'stock.receipt') {
      const labels = new Map([
        ['pending', '等待审批'],
        ['approved', '已批准，等待执行'],
        ['done', '已执行'],
        ['denied', '已拒绝'],
        ['rejected', '未通过'],
        ['cancelled', '已撤销'],
      ])
      if (!labels.has(requiredColumn(status))) throw Failure.malformed()
      return '出库单 ' + operation + ' ' + labels.get(requiredColumn(status)) + '。'
    }
    if (action === 'stock.cancel') {
      expect(status === 'cancelled')
      const source = id(access.content(a, INPUT, item.input_ref), 'original')
      return '出库单 ' + source + ' 已撤销。撤单号 ' + operation + '。'
    }
    expect(status === 'done')
    return '出库单 ' + operation + ' 已执行。'
  }
}
