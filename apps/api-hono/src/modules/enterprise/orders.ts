import {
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
import { envelope, execute, reserve } from './delivery.ts'
import { INPUT, OUTPUT, RECEIPT, WRITE, actionFor, expect, optional, writing, type Ledger } from './ledger.ts'

export class Orders {
  readonly ledger: Ledger
  constructor(ledger: Ledger) {
    this.ledger = ledger
  }

  todo(a: Db03Actor) {
    const { db, jobs, access } = this.ledger
    const permissions = access.permissions(a),
      items: Json[] = []
    for (const row of db.all('enterprise.todo', a.tenant, space(a), a.actor, Date.now())) {
      const jobId = row.text('job_id'),
        tool = row.text('tool'),
        state = row.text('state')
      try {
        jobs.requireReceipt(a, jobId, tool)
        if (['waiting', 'confirm', 'ready', 'interaction_required', 'failed'].includes(state)) {
          if (
            !permissions.has(WRITE) ||
            (tool === 'cancel_outbound' && !permissions.has('enterprise.cancel'))
          )
            continue
          if (
            ['submit_outbound', 'cancel_outbound', 'purchase_fulfillment'].includes(tool) &&
            !permissions.has('enterprise.confirm')
          )
            continue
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
    if (
      'id' in input &&
      ledger.db.transaction(() => ledger.row(a.tenant, id(input, 'id')).fields.site_request_id != null)
    )
      throw Failure.invisible()
    const purchase = new Purchase(ledger)
    if (purchase.handles(a, input)) return purchase.handle(a, operation, input)
    switch (operation) {
      case 'enterprise.prepare':
        return this.prepare(a, input)
      case 'enterprise.confirm':
        return this.confirm(a, input)
      case 'enterprise.dispatch':
      case 'enterprise.continue':
        return this.dispatch(a, operation, input)
      case 'enterprise.receipt':
        return this.receipt(a, input)
      default:
        throw Failure.invisible()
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
    const ordinal = positive(input, 'ordinal'),
      action = actionFor(tool, args)
    const fingerprint = hash(tool, digest(args))
    const ledger = this.ledger,
      { db, access, endpoint } = ledger
    return access.command(
      a,
      'enterprise.prepare',
      input,
      () => {
        ledger.jobs.requireTool(a, job, tool)
        if (action === 'stock.receipt') access.require(a, RECEIPT)
        if (action === 'stock.cancel') ledger.original(a, args, false)
        const prior = db.one('enterprise.original', a.tenant, endpoint.client, job, step, ordinal)
        if (prior) {
          const original = ledger.owned(a, prior.text('call_id'))
          if (fingerprint !== original.text('input_digest')) throw new Failure(409, 'SUBMISSION_CONFLICT')
          return ledger.view(original)
        }
        const call = Database.id()
        changed(
          db.update(
            'enterprise.prepare',
            a.tenant,
            call,
            endpoint.client,
            space(a),
            a.actor,
            a.identityEpoch,
            access.member(a, space(a)),
            job,
            step,
            ordinal,
            tool,
            action,
            fingerprint,
            access.putContent(a, INPUT, args),
            writing(action) ? 'confirmation' : 'ready',
            Date.now(),
          ),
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
        expect(revision === item.number('revision') && item.text('state') === 'confirmation')
        const now = Date.now(),
          expires = now + 300_000,
          intent = Database.id()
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
        return ledger.notify(a, call)
      },
      'enterprise.confirm',
      () => {
        const item = ledger.owned(a, call)
        ledger.jobs.requireReceipt(a, item.text('job_id'), item.text('tool'))
        if (item.text('action') === 'stock.cancel') access.require(a, 'enterprise.cancel')
      },
    )
  }

  private async checkReady(a: Db03Actor, call: string, input: Json) {
    const ledger = this.ledger
    const request = ledger.db.transaction(() => {
      const item = ledger.owned(a, call)
      if (
        item.text('state') !== 'interaction_required' ||
        item.number('revision') !== positive(input, 'expectedRevision')
      )
        return null
      ledger.enabled(a, item)
      return { ...ledger.endpoint.context(a), callId: call, interactionId: item.text('interaction_id') }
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
    if (resume) await this.checkReady(a, call, input)
    access.command(
      a,
      operation,
      input,
      () => {
        const item = ledger.owned(a, call)
        ledger.enabled(a, item)
        expect(
          item.number('revision') === positive(input, 'expectedRevision') &&
            item.text('state') === (resume ? 'interaction_required' : 'ready'),
        )
        if (writing(item.text('action')) && item.number('intent_expires_ms') <= Date.now())
          throw new Failure(409, 'RECONFIRM_REQUIRED')
        reserve(ledger, a, item, false, operation, command)
        return { id: call }
      },
      WRITE,
    )
    const plan = db.transaction(() => {
      const item = ledger.owned(a, call)
      const ticket = db.one('enterprise.originalEnvelope', a.tenant, call, operation, command)
      if (ticket?.text('delivery') !== 'prepared') return null
      ledger.enabled(a, item)
      return envelope(ledger, a, item, ticket)
    })
    return plan ? execute(ledger, a, plan, WRITE) : db.transaction(() => ledger.response(a, call, WRITE))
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
              db.one(
                key === 'receiptId' ? 'enterprise.byReceipt' : 'enterprise.byOperation',
                a.tenant,
                ledger.endpoint.client,
                space(a),
                a.actor,
                id(input, key),
              ),
            ).text('call_id')
          })
        : id(input, 'id')
    const plan = db.transaction(() => {
      access.require(a, RECEIPT)
      const item = ledger.owned(a, call)
      ledger.jobs.requireReceipt(a, item.text('job_id'), item.text('tool'))
      const now = Date.now(),
        state = item.text('state'),
        write = writing(item.text('action'))
      let stale = false
      if (state === 'sending') {
        const pending = found(db.one('enterprise.latest', a.tenant, call))
        stale = pending.number('expires_ms') <= now
        if (stale) {
          changed(db.update('enterprise.delivered', 'closed', a.tenant, pending.text('outbox_id')))
          if (pending.fields.consumed_ms == null) ledger.settle(a, pending, false)
          if (!write) {
            ledger.outcome(item, {
              state: 'unknown',
              operation: optional(item, 'operation_id'),
              revision: item.number('operation_revision'),
              business: optional(item, 'operation_status'),
            })
            ledger.notify(a, call)
          }
        }
      }
      if (!write) return null
      const expired =
        item.number('intent_expires_ms') <= now && ['ready', 'interaction_required'].includes(state)
      if (stale || expired || state === 'unknown' || state === 'enterprise_pending')
        return reserve(ledger, a, item, true, 'receipt', Database.id())
      return null
    })
    if (plan) await execute(ledger, a, plan, RECEIPT)
    const scope = await this.disclosure(a, call)
    return db.transaction(() => {
      const result = ledger.response(a, call, RECEIPT, true)
      const item = ledger.owned(a, call)
      expect(
        optional(item, 'operation_id') === scope.operation &&
          item.number('operation_revision') <= scope.revision,
      )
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
      jobs.requireReceipt(a, item.text('job_id'), item.text('tool'))
      return optional(item, 'operation_id')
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
    if (item.fields.job_id == null) throw Failure.invisible()
    ledger.jobs.requireReceipt(a, item.text('job_id'), item.text('tool'))
    expect(item.text('state') === 'succeeded')
    if (item.text('tool') === TOOL) return new Purchase(ledger).summary(a, item)
    const action = item.text('action')
    if (action === 'stock.read') {
      const facts = access.content(a, OUTPUT, item.text('receipt_ref'))
      const sku = string(access.content(a, INPUT, item.text('input_ref')), 'sku')
      if (sku !== facts.sku || !Number.isSafeInteger(facts.available)) throw Failure.malformed()
      return '商品 ' + sku + ' 的可用量为 ' + facts.available + '。'
    }
    const operation = item.text('operation_id'),
      status = item.text('operation_status')
    if (action === 'stock.receipt') {
      const labels = new Map([
        ['pending', '等待审批'],
        ['approved', '已批准，等待执行'],
        ['done', '已执行'],
        ['denied', '已拒绝'],
        ['rejected', '未通过'],
        ['cancelled', '已撤销'],
      ])
      if (!labels.has(status)) throw Failure.malformed()
      return '出库单 ' + operation + ' ' + labels.get(status) + '。'
    }
    if (action === 'stock.cancel') {
      expect(status === 'cancelled')
      const source = id(access.content(a, INPUT, item.text('input_ref')), 'original')
      return '出库单 ' + source + ' 已撤销。撤单号 ' + operation + '。'
    }
    expect(status === 'done')
    return '出库单 ' + operation + ' 已执行。'
  }
}
