import { gatewayQueries } from './repository.generated.ts'
import { z } from 'zod'
import { basic, ensure, id, key, secret, sha } from '../../shared/src/authority.ts'
import type { Config, Opening, Principal } from './config.ts'
import type { Journal } from './journal.ts'
import { request } from './provider.ts'

type Installation = Config['installations'][number]
const step = z.enum(['purchase', 'reserve', 'ship'])
const args = z.strictObject({
  reference: id,
  destination: id,
  sku: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/),
  quantity: z.int().min(1).max(20),
})
const invocation = z.strictObject({
  tool: z.literal('purchase_fulfillment'),
  action: z.enum(['procurement.purchase', 'procurement.reserve', 'procurement.ship']),
  occurrence: z.literal(1),
  tenant: id,
  space: id,
  actor: id,
  session: key,
  jobId: id,
  attemptId: id,
  mode: z.enum(['user', 'position']),
  approver: id,
  staffId: id.optional(),
  callId: id,
  step,
  args,
  previousId: id.optional(),
  operationId: id.optional(),
  permitId: id,
  intentRef: id,
  intentRevision: z.int().positive(),
  intentExpiresMs: z.int().positive(),
  expiresMs: z.int().positive(),
  probe: z.boolean(),
})
const result = z.strictObject({
  operationId: id,
  step,
  reference: id,
  revision: z.int().positive(),
  status: z.enum(['pending', 'approved', 'done', 'not_delivered', 'rejected']),
})
const permit = z.strictObject({
  callId: id,
  permitId: id,
  requestHash: key,
  dispatchEpoch: key,
  expiresAt: z.int().positive(),
})
const predecessor = { purchase: undefined, reserve: 'purchase', ship: 'reserve' }
type Order = {
  operation: string
  owner: string
  job: string
  step: string
  arguments: string
  status: string
  call: string
  revision: number
  intent: number
}

export function purchasingTools(cfg: Config, opening: Opening[], installation: string, space: string) {
  const tool = opening.find(
    (t) =>
      t.mode === 'user' && t.tool === 'purchase_fulfillment' && t.enabled && t.clients.includes(installation),
  )
  if (!tool) return []
  const registration = cfg.procurement
  const lanes = registration?.lanes.filter(
    (l) => l.installation === installation && l.space === space && l.expiresMs > Date.now(),
  )
  if (!registration || !lanes?.length) return []
  // Only the non-secret registration revision and scope participate in release proof.
  return [
    {
      mode: 'user',
      tool: 'purchase_fulfillment',
      enabled: true,
      version: 1,
      fields: tool.fields,
      registration: registration.revision,
      scope: sha(JSON.stringify(lanes.map(({ client, ...lane }) => ({ ...lane, client: client.id })))),
    },
  ]
}

export async function fulfillment(
  j: Journal,
  install: Installation,
  p: Principal,
  raw: string,
  data: unknown,
) {
  const i = invocation.parse(data),
    cfg = j.cfg,
    registration = cfg.procurement
  const lane = registration?.lanes.find(
    (l) => l.installation === install.id && l.space === i.space && l.actor === i.actor,
  )
  ensure(
    i.action === 'procurement.' + i.step &&
      registration &&
      lane &&
      lane.mode === i.mode &&
      lane.staffId === i.staffId &&
      lane.approver === i.approver &&
      lane.sku === i.args.sku &&
      lane.destination === i.args.destination &&
      i.args.quantity <= lane.maxQuantity,
    403,
    'procurement_not_granted',
  )
  const version = j.active().version,
    generation = j.purchasingGeneration(install.id)
  const recheck = () => {
    j.valid(p, version)
    ensure(j.purchasingGeneration(install.id) === generation, 403, 'opening_changed')
    j.valid({ ...p, actor: lane.approver }, version)
    ensure(
      lane.expiresMs > Date.now() &&
        i.expiresMs > Date.now() &&
        i.expiresMs <= Date.now() + 45000 &&
        (i.probe || (i.intentExpiresMs > Date.now() && i.intentExpiresMs <= Date.now() + 300000)),
      403,
      'expired',
    )
  }
  recheck()
  const owner = sha(
    JSON.stringify([
      i.tenant,
      install.id,
      i.space,
      i.actor,
      i.mode,
      i.staffId,
      i.approver,
      registration.revision,
    ]),
  )
  const digest = sha(JSON.stringify(i.args)),
    requestHash = sha(raw)
  const read = (name: string) =>
    gatewayQueries(j.db).getProcurementOperationsByOriginJobStep({
      origin: install.id,
      job: i.jobId,
      step: name,
    }) as unknown as Order | undefined
  const order = j.write(() => {
    recheck()
    const before = predecessor[i.step]
    if (before) {
      const prior = read(before)
      ensure(
        prior &&
          prior.status === 'done' &&
          prior.operation === i.previousId &&
          prior.owner === owner &&
          prior.arguments === digest,
        409,
        'predecessor_required',
      )
    } else ensure(!i.previousId)
    let row = read(i.step)
    if (!row) {
      ensure(!i.operationId && !i.probe, 409, 'unknown_operation')
      ensure(
        !gatewayQueries(j.db).hasProcurementOperationsByReferenceStep({
          reference: sha(i.args.reference),
          step: i.step,
        }),
        409,
        'reference_conflict',
      )
      gatewayQueries(j.db).addProcurementOperations({
        operation: secret(),
        origin: install.id,
        owner,
        job: i.jobId,
        step: i.step,
        reference: sha(i.args.reference),
        arguments: digest,
        call: i.callId,
      })
      row = read(i.step)!
    }
    ensure(
      row.owner === owner &&
        row.call === i.callId &&
        row.arguments === digest &&
        (!i.operationId || row.operation === i.operationId),
      409,
      'operation_conflict',
    )
    ensure(
      i.probe ||
        ((row.status === 'prepared' || (row.status === 'not_delivered' && i.operationId === row.operation)) &&
          i.intentRevision > row.intent),
      409,
      'already_dispatched',
    )
    return row
  })
  const dispatchEpoch = secret()
  const payload = {
    tenant: i.tenant,
    client: install.id,
    actor: i.actor,
    callId: i.callId,
    permitId: i.permitId,
    action: 'procurement.' + i.step,
    requestHash,
    dispatchEpoch,
    operationId: order.operation,
    intentRevision: i.intentRevision,
  }
  j.measure(i.probe ? 'internal_check' : 'internal_consume')
  const decision = permit.parse(
    await request(
      install.origin + '/api/gateway/dispatch-authorizations/' + (i.probe ? 'check' : 'consume'),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: basic(install.id, install.callbackSecret),
        },
        body: JSON.stringify(payload),
      },
    ),
  )
  const valid = () => {
    recheck()
    ensure(
      decision.requestHash === requestHash &&
        decision.callId === i.callId &&
        decision.permitId === i.permitId &&
        decision.dispatchEpoch === dispatchEpoch &&
        decision.expiresAt > Date.now() &&
        decision.expiresAt <= Date.now() + 5000,
      403,
      'invalid_permit',
    )
  }
  valid()
  const view = (row: Order) => ({
    operationId: row.operation,
    step: i.step,
    reference: i.args.reference,
    revision: row.revision,
    status: ['sending', 'prepared'].includes(row.status) ? 'unknown' : row.status,
  })
  if (i.probe && ['done', 'rejected', 'not_delivered'].includes(order.status)) return view(order)
  if (!i.probe)
    j.write(() => {
      valid()
      const transition = gatewayQueries(j.db).updateProcurementOperationsStatusIntentByOperationIntentStatus({
        intent: i.intentRevision,
        operation: order.operation,
        previousIntent: order.intent,
        status: order.status,
      })
      ensure(transition.changes === 1, 409, 'already_dispatched')
      gatewayQueries(j.db).addProcurementDispatches({
        permit: i.permitId,
        operation: order.operation,
        attempt: i.attemptId,
        intent: i.intentRef,
        revision: i.intentRevision,
        digest: requestHash,
        sentMs: Date.now(),
      })
      j.audit('procurement_send', order.operation, i.step)
    })
  valid()
  let response: z.infer<typeof result>
  try {
    response = result.parse(
      await request(registration.origin + '/purchasing/v1/' + (i.probe ? 'status' : 'execute'), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: basic(lane.client.id, lane.client.secret),
        },
        body: JSON.stringify({
          tenant: i.tenant,
          space: i.space,
          actor: i.actor,
          mode: i.mode,
          staffId: i.staffId,
          approver: i.approver,
          operationId: order.operation,
          previousId: i.previousId,
          step: i.step,
          args: i.args,
        }),
      }),
    )
  } catch {
    recheck()
    return view(read(i.step)!)
  }
  return j.write(() => {
    recheck()
    const current = read(i.step)!
    ensure(
      response.operationId === order.operation &&
        response.reference === i.args.reference &&
        response.step === i.step,
      409,
      'operation_conflict',
    )
    // A stale non-delivery from the previous attempt cannot authorize another shipment.
    if (
      current.intent === (i.probe ? order.intent : i.intentRevision) &&
      response.revision > current.revision &&
      !['done', 'rejected', 'not_delivered'].includes(current.status)
    ) {
      gatewayQueries(j.db).updateProcurementOperationsStatusRevisionByOperation({
        status: response.status,
        revision: response.revision,
        operation: order.operation,
      })
      j.audit('procurement_receipt', order.operation, response.status)
    }
    return view(read(i.step)!)
  })
}
