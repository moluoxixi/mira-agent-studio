import { gatewayQueries } from './repository.generated.ts'
import { resourcePath } from './config.ts'
import { checkTarget } from './capabilities.ts'
import { sign } from 'node:crypto'
import { importSPKI, jwtVerify } from 'jose'
import { z } from 'zod'
import { Denied, ensure, id, secret, sha, seconds } from '../../shared/src/authority.ts'
import { Credentials, authorityError } from './credentials.ts'
import { type Principal, type Action, type Arguments, writes, businessHash } from './config.ts'
import { type Order, type Reference, terminal } from './journal.ts'

const response = z.object({
  sku: z.string(),
  name: z.string(),
  warehouse: z.string(),
  unit: z.string(),
  bin: z.string(),
  available: z.int(),
  updated: z.int(),
})
export const receipt = z
  .object({
    operationId: id,
    application: id,
    sku: z.string(),
    quantity: z.int().positive(),
    status: z.enum(['pending', 'approved', 'done', 'denied', 'rejected', 'cancelled']),
    before: z.int().nonnegative().optional(),
    after: z.int().nonnegative().optional(),
    receipt: id.optional(),
    original: id.optional(),
  })
  .refine((r) =>
    r.status === 'done' || r.status === 'denied'
      ? !!r.receipt &&
        r.before !== undefined &&
        r.after !== undefined &&
        r.before - r.after === (r.status === 'done' ? r.quantity : 0)
      : !r.receipt && r.before === undefined && r.after === undefined,
  )
export type Invocation = {
  projection?: 'stock_availability'
  action: Action
  args: Arguments
  principal: Principal
  ref?: Reference
  requestId?: string
  renew?: boolean
  business?: string
  intent?: string
  approved?: { expires: number; revision: number }
  aborted?: () => boolean
}
const summary = (o: Order) => ({
  operationId: o.operation,
  status: o.status,
  revision: o.revision,
  intentRevision: o.intent,
})

export class Dispatch {
  readonly credentials: Credentials
  constructor(credentials: Credentials) {
    this.credentials = credentials
  }
  private async proof(input: Invocation, digest: string) {
    const { principal: p, business, intent } = input
    ensure(business && intent, 403, 'confirmed_intent_required')
    if (p.channel === 'internal' && input.approved)
      return { ...input.approved, proof: p.client + ':' + intent, occurrence: undefined }
    const { cfg } = this.credentials.journal
    const key = cfg.applications.find((x) => x.id === p.client)?.intentKey
    ensure(p.channel === 'external' && key, 403, 'unsupported_intent')
    try {
      const { payload } = await jwtVerify(intent, await importSPKI(key, 'EdDSA'), {
        algorithms: ['EdDSA'],
        audience: cfg.origin + resourcePath(cfg.tenant),
        issuer: p.client,
        subject: p.actor,
        typ: 'mira-intent+jwt',
        requiredClaims: ['exp', 'iat', 'jti'],
        maxTokenAge: 300,
      })
      ensure(
        payload.tenant === cfg.tenant &&
          payload.businessKey === business &&
          payload.businessHash === digest &&
          payload.exp! - payload.iat! <= 300 &&
          payload.application === p.application,
        403,
      )
      return {
        expires: payload.exp!,
        revision: z.int().nonnegative().parse(payload.revision),
        proof: p.client + ':' + id.parse(payload.jti),
        occurrence: payload.occurrence === undefined ? business : id.parse(payload.occurrence),
      }
    } catch {
      throw new Denied(403, 'invalid_intent')
    }
  }
  async invoke(input: Invocation): Promise<Record<string, unknown>> {
    const { principal: p, action, args, ref } = input
    const { journal: j } = this.credentials
    const { cfg } = j
    const { version, rule } = j.rule(p, action)
    const tool = j.requireTool(p, action, input.projection)
    p.boundAction = action
    const scope = j.scope(p, rule, tool.name)
    j.valid(p, version)
    const write = writes(action)
    const digest = write
      ? businessHash(action, args)
      : sha(JSON.stringify([input.projection ?? action, args]))
    const readKey = action === 'stock.read' && p.channel === 'external' && !ref ? input.requestId : undefined
    const replay = async (key: string) => {
      await p.check()
      j.valid(p, version)
      j.requireTool(p, action, tool.name)
      return j.readStatus(p, key, digest)
    }
    if (readKey && j.readStatus(p, readKey, digest)) return (await replay(readKey))!
    let order: Order | undefined, confirmation: string | undefined
    const visibleReceipt = (facts: Record<string, unknown>) => {
      const allowed = j.receiptFields(p)
      return Object.fromEntries(Object.entries(facts).filter(([key]) => allowed.includes(key)))
    }
    if (action === 'stock.receipt') {
      if (args.operationId) j.receiptFields(p)
      order = args.operationId
        ? j.getOrder(String(args.operationId), p.channel === 'reconcile' ? undefined : p)
        : j.find(p, String(args.businessKey), String(args.businessHash))
      ensure(order, 404, 'not_found')
      if (p.channel === 'reconcile')
        ensure(
          order.action === 'stock.submit' &&
            gatewayQueries(j.db).hasDispatchesByOperation({ operation: order.operation }),
          403,
        )
      if (!args.operationId || terminal(order.status) || order.status === 'unsent') {
        await p.check()
        j.valid(p, version)
        if (ref) throw new Denied(409, 'closed_interaction')
        // The read was authorized for this exact owner and original digest.
        // Recovering a known receipt must not issue a second warehouse request.
        if (!args.operationId)
          return { operationId: order.operation, status: order.status, revision: order.revision }
        return visibleReceipt({ ...(order.fact ? JSON.parse(order.fact) : {}), ...summary(order) })
      }
    }
    // A local replay may return its original status even if the receiver is
    // offline. New work must prove the exact receiver and caller before booking.
    const qualify = async () => {
      j.measure('target_capabilities_http')
      const target = await checkTarget(cfg, p).catch(() => undefined)
      ensure(target?.warehouse, 503, 'target_unverified')
      if (rule.writeReuse) ensure(target.writeReuse, 503, 'transaction_unverified')
      j.valid(p, version)
    }
    if (write) {
      const business = id.parse(input.business)
      if (action === 'stock.cancel')
        ensure(
          j.getOrder(String(args.original), p).status === 'pending' || j.find(p, business, digest),
          409,
          'not_pending',
        )
      const proof = await this.proof(input, digest)
      await p.check()
      j.valid(p, version)
      const existing = j.find(p, business, digest)
      if (!ref && existing && existing.status !== 'unsent') return summary(existing)
      await qualify()
      if (ref) {
        // Continuations cannot create an order or supersede a previous intent.
        order = j.find(p, business, digest)
        ensure(order && order.status === 'unsent', 409, 'stale_interaction')
        confirmation = proof.proof
      } else {
        order = j.order(
          p,
          business,
          digest,
          action,
          proof.proof,
          proof.expires,
          proof.revision,
          proof.occurrence,
        )
        if (order.status !== 'unsent') return summary(order)
      }
    } else await qualify()
    const generation = secret()
    let call: string
    try {
      call = ref
        ? j.claim(ref, scope, digest, order?.operation, confirmation, input.requestId, p, generation)
        : j.record(
            p,
            scope,
            digest,
            action,
            version,
            order?.operation,
            input.requestId,
            input.renew,
            tool.name,
            generation,
          )
    } catch (error) {
      if (readKey && error instanceof Denied && error.message === 'request_replay') {
        const prior = await replay(readKey)
        if (prior) return prior
      }
      throw error
    }
    try {
      j.write(() => j.audit('tool_decision', call, tool.name))
      const ticket = await this.credentials
        .resolve(p, rule, scope, version, ref?.interactionId, input.aborted, call, generation)
        .catch((e) => {
          // Keep only fixed reason codes in the private audit. Neither a
          // credential nor an upstream error body may reach the caller.
          const reason =
            e instanceof Denied &&
            [
              'invalid_token',
              'credential_mismatch',
              'credential_revoked',
              'custody_mismatch',
              'invalid_custody_response',
              'unexpected_token_type',
              'reuse_not_permitted',
              'authority_rejected',
              'authority_unavailable',
            ].includes(e.message)
              ? e.message
              : e instanceof z.ZodError
                ? 'invalid_credential_response'
                : 'unavailable'
          j.write(() => j.audit('credential_rejected', call, rule.adapter + ':' + reason))
          throw authorityError(e)
        })
      if (!ticket) {
        ensure(p.interactive, 403, 'user_authorization_required')
        const i = j.wait(call, p, scope, action, digest, order?.operation, generation)
        return {
          status: 'interaction_required',
          interactionId: i.id,
          interactionRevision: i.round,
          stateRevision: 1,
          url: cfg.origin + '/gateway/v1/interactions/' + i.id + '/start',
          expiresAt: i.expires,
          callId: call,
          ...(order ? { operationId: order.operation, intentRevision: order.intent } : {}),
        }
      }
      const epoch = secret(),
        jti = secret()
      const kind = action === 'stock.read' ? 'stock' : action.slice('stock.'.length)
      const payload = JSON.stringify(
        order ? { operationId: order.operation, ...(action === 'stock.receipt' ? {} : args) } : args,
      )
      const token = ticket.token
      const before = Date.now()
      const expires = await this.credentials
        .verify(token, p.actor, p.mode, action, p.application, rule.writeReuse, p.duty, {
          scope,
          seconds: rule.evidenceReuseSeconds,
        })
        .catch((e) => {
          // A failed introspection request does not prove that the credential was revoked.
          // Still refuse dispatch until an authoritative decision is available.
          if (e instanceof Denied && e.status === 401) this.credentials.reject(token)
          throw authorityError(e)
        })
      await p.check()
      ensure(!input.aborted?.(), 409, 'cancelled')
      const permit = p.dispatch ? await p.dispatch(order?.operation, epoch, order?.intent ?? 0) : Infinity
      const deadline = Math.min(
        permit,
        before + cfg.maxPropagationSeconds * 1000,
        ticket.expires * 1000,
        ticket.source === 'hit' ? ticket.until * 1000 : Infinity,
        expires * 1000,
      )
      const now = seconds()
      const actor =
        p.mode === 'machine' ? cfg.screen!.id : p.mode === 'reconcile' ? cfg.reconciler!.id : p.actor
      const client = p.mode === 'machine' || p.mode === 'reconcile' ? actor : p.application
      const dispatch = Buffer.from(
        JSON.stringify({
          iat: now,
          exp: now + 15,
          jti,
          ath: sha(token),
          action: kind,
          tenant: cfg.tenant,
          actor,
          client,
          aud: cfg.resource,
          digest: sha(payload),
          ...(p.duty ? { duty: p.duty } : {}),
          ...(rule.writeReuse
            ? {
                reuseSeconds: rule.writeReuseSeconds,
                epoch,
                intentRevision: order?.intent,
                transaction: order?.operation,
              }
            : {}),
        }),
      ).toString('base64url')
      const header = dispatch + '.' + sign(null, Buffer.from(dispatch), cfg.signer).toString('base64url')
      const endpoint = cfg.resource + '/' + kind
      const holder =
        cfg.dpop && p.mode !== 'machine' && p.mode !== 'reconcile'
          ? await this.credentials.authority.prove(endpoint, jti, now, token)
          : undefined
      ensure(!input.aborted?.(), 409, 'cancelled')
      j.send({
        call,
        generation,
        epoch,
        proof: jti,
        order,
        action,
        version,
        p,
        rule,
        token,
        deadline,
        source: ticket.source,
      })
      let data: Record<string, unknown>
      try {
        j.measure('warehouse_http')
        const target = await fetch(endpoint, {
          method: 'POST',
          headers: {
            authorization: (holder ? 'DPoP ' : 'Bearer ') + token,
            ...(holder ? { DPoP: holder } : {}),
            'X-Dispatch': header,
            'content-type': 'application/json',
          },
          body: payload,
          signal: AbortSignal.timeout(5000),
          redirect: 'error',
        })
        if (target.status === 401) this.credentials.reject(token)
        ensure(
          target.ok,
          target.status === 404 ? 404 : 502,
          target.status === 401 ? 'target_invalid_token' : 'target_rejected',
        )
        const raw = await target.json()
        data = order ? receipt.parse(raw) : response.parse(raw)
        if (order) {
          ensure(data.operationId === order.operation, 502, 'operation_mismatch')
          if (order.fact)
            ensure(JSON.parse(order.fact).application === data.application, 502, 'application_mismatch')
          if (order.action === 'stock.submit')
            ensure(
              order.digest ===
                businessHash('stock.submit', { sku: String(data.sku), quantity: Number(data.quantity) }),
              502,
              'receipt_mismatch',
            )
          if (order.action === 'stock.cancel')
            ensure(
              data.status === 'cancelled' &&
                typeof data.original === 'string' &&
                order.digest === businessHash('stock.cancel', { original: data.original }),
              502,
              'cancellation_mismatch',
            )
        }
        if (action === 'stock.read') ensure(data.sku === args.sku, 502, 'stock_mismatch')
      } catch (e) {
        j.write(() => {
          gatewayQueries(j.db).updateCallsStateByIdForInvoke({ id: call })
          j.audit('target_unknown', call)
        })
        if (write && order) {
          await p.check()
          j.valid(p, version)
          return summary(j.getOrder(order.operation))
        }
        throw e instanceof Denied ? e : new Denied(502, 'target_unavailable')
      }
      const refOrder = order
      j.write(() => {
        if (refOrder) j.fact(refOrder.operation, data, 'warehouse', p.channel !== 'reconcile')
        if (refOrder?.action === 'stock.cancel' && data.status === 'cancelled') {
          const original = String(data.original)
          j.fact(original, { ...data, operationId: original }, 'warehouse', p.channel !== 'reconcile')
        }
        gatewayQueries(j.db).updateDispatchesOutcomeElapsedByEpoch({ at: Date.now(), epoch })
        gatewayQueries(j.db).updateCallsStateByIdForInvokeFromDispatch({ id: call })
        j.audit('received', call)
      })
      await p.check()
      j.valid(p, version)
      j.checkBinding(call)
      if (ticket.renewal) this.credentials.rotation?.enable(scope, token, ticket.renewal, p, version)
      if (order) {
        const final = j.getOrder(order.operation)
        if (write) return { ...summary(final), application: data.application }
        return visibleReceipt({ ...(final.fact ? JSON.parse(final.fact) : data), ...summary(final) })
      }
      if (input.projection) return { sku: data.sku, available: data.available, unit: data.unit }
      return data
    } catch (error) {
      j.fail(call, generation, error instanceof Denied ? error.message : 'unavailable')
      throw error
    }
  }
}
