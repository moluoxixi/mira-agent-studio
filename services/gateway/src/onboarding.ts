import { importTools, confirmImport, revalidateImport } from './onboarding-import.ts'
import type { ToolImport, SelectedImport } from '@mira/contracts/mcp'
import {
  sourceFor,
  resource,
  opened,
  publishedResource,
  type Row,
  type Service,
} from './onboarding-resources.ts'
import { attestBindings, checkUse } from './binding.ts'
import {
  reviewOrder,
  readReview,
  requireOrderReviews,
  registered,
  scopedInput,
  type Registration,
  type ReviewReceipt,
} from './onboarding-orders.ts'
import { checkTarget } from './capabilities.ts'
import { z } from 'zod'
import { Denied, ensure, id, key, secret, sha, seconds } from '../../shared/src/authority.ts'
import { owner, tools, type Config, type Principal } from './config.ts'
import type { Dispatch } from './dispatch.ts'
import type { Journal } from './journal.ts'
import { gatewayQueries } from './repository.generated.ts'
import { emitServiceEvent, serviceEvents } from './onboarding-events.ts'
import { onboardingQueries } from './onboarding-repository.generated.ts'
import { serviceName, toolName } from './onboarding-source.ts'
import {
  approvalReader,
  definition,
  metadata,
  proposal,
  querySource,
  route,
  type CheckedTool,
} from './onboarding-tools.ts'

const envelope = z.strictObject({
  tenant: id,
  space: id,
  actor: id,
  session: key,
  identityEpoch: z.int().positive(),
  membershipEpoch: z.int().positive(),
  op: z.enum([
    'importTools',
    'checkReviews',
    'readReview',
    'checkUse',
    'checkUses',
    'checkBindings',
    'reviewOrder',
    'events',
    'lookup',
    'verifyTools',
    'publishService',
    'readResult',
    'retireService',
  ]),
  input: z.record(z.string(), z.unknown()),
})
const verify = z.strictObject({
  requestId: id,
  connectionId: id,
  serviceId: serviceName,
  expectedRevision: z.int().nonnegative(),
  tools: z.array(proposal).min(1).max(8),
  imported: z.strictObject({ requestId: id, digest: key, selected: z.array(key).min(1).max(8) }).optional(),
})
const publish = z.strictObject({
  requestId: id,
  verifiedRequestId: id,
  digest: key,
  expectedRevision: z.int().nonnegative(),
  selected: z.array(toolName).min(1).max(8),
})
const service = z.strictObject({ serviceId: serviceName, version: z.int().positive() })
const retire = service.extend({ requestId: id, digest: key })
type Installation = Config['installations'][number]
type Scope = { tenant: string; space: string; installation: string }
type Owner = Scope & { actor: string; identityEpoch: number; membershipEpoch: number }
type ReceiptKey = Owner & { requestId: string }
type Verified = {
  imported?: SelectedImport
  state: 'verified' | 'blocked'
  serviceId: string
  expectedRevision: number
  connectionId: string
  requestId: string
  digest: string
  tools: CheckedTool[]
  checks: { name: string; state: string; reason?: string; rows?: number }[]
}
type Published = {
  state: 'published' | 'retired'
  serviceId: string
  version: number
  digest: string
  requestId: string
}
type Receipt = Published | Verified | ReviewReceipt | ToolImport
type Storage = ReturnType<typeof onboardingQueries>
function manager(i: Installation, actor: string) {
  return (
    i.admins.includes(actor) &&
    (!i.administration || !!i.administration.find((a) => a.actor === actor)?.rights.includes('tools.manage'))
  )
}
function describe(
  j: Journal,
  row: Row,
  scope: Scope,
  actor: string,
  own = false,
  approval = approvalReader(j),
) {
  const { source, version, digest } = opened(j, row, scope)
  ensure(own || source.readers.includes(actor), 404)
  const address = resource(j, version)
  const authorized = version.tools.every((tool) => tool.approvalRevision === approval(tool.action))
  return {
    state: 'published',
    serviceId: version.serviceId,
    version: version.version,
    connectionId: source.id,
    digest,
    address,
    canBind: authorized && source.binders.includes(actor),
    canUse: authorized && source.users.includes(actor),
    tools: version.tools.map((t) => ({ ...t, ...metadata(t) })),
    connection: { type: 'streamable-http', url: address },
    instructions:
      '在获准客户端中使用此版本地址，按资源发现结果申请本服务的访问资格。每次调用仅提交已登记参数。',
  }
}

// A withdrawn grant hides just that version in a collection. A direct read still fails closed.
function visibleVersion(
  j: Journal,
  row: Row,
  scope: Scope,
  actor: string,
  approval: (action: string) => number,
) {
  const source = j.cfg.onboarding?.find(
    (s) => s.id === row.connection_id && s.installation === scope.installation && s.space === scope.space,
  )
  if (!source?.readers.includes(actor) || source.expiresMs <= Date.now()) return
  try {
    return describe(j, row, scope, actor, false, approval)
  } catch (error) {
    if (error instanceof Denied && error.status === 403 && error.message === 'route_changed') return
    throw error
  }
}

function readReceipt(q: Storage, ref: ReceiptKey) {
  const row = q.receipt(ref)
  if (!row) return
  return {
    payload: JSON.parse(row.receipt) as Receipt,
    operation: row.operation,
    inputDigest: row.input_digest,
  }
}
function output(j: Journal, q: Storage, scope: Owner, receipt: Receipt) {
  if (receipt.state === 'published') {
    const row = q.opened({ tenant: scope.tenant, serviceId: receipt.serviceId, version: receipt.version })
    ensure(row && row.definition_digest === receipt.digest, 404)
    if (row.retired_ms !== null) return { ...receipt, state: 'retired' }
    return { ...describe(j, row, scope, scope.actor, true), requestId: receipt.requestId }
  }
  if (receipt.state === 'imported') {
    const source = sourceFor(j, scope, receipt.connectionId!)
    revalidateImport(j, scope, source, receipt.items)
  }
  if (receipt.state === 'verified') {
    const source = sourceFor(j, scope, receipt.connectionId)
    for (const t of receipt.tools) route(source, t)
  }
  return receipt
}
function current(q: Storage, scope: Scope, serviceId: string, connectionId: string, expected: number) {
  const previous = q.latest({ tenant: scope.tenant, serviceId })
  ensure(
    !previous ||
      (previous.installation === scope.installation &&
        previous.space === scope.space &&
        previous.connection_id === connectionId),
    409,
    'service_conflict',
  )
  ensure((previous?.version ?? 0) === expected, 409, 'revision_conflict')
}
function sources(j: Journal, scope: Scope) {
  return {
    connections: (j.cfg.onboarding ?? [])
      .filter(
        (s) => s.installation === scope.installation && s.space === scope.space && s.expiresMs > Date.now(),
      )
      .map((source) => ({
        connectionId: source.id,
        title: source.title,
        expiresMs: source.expiresMs,
        operations: source.operations.map(
          ({ id, method, path, revision, title, effect, parameters, output }) => ({
            id,
            method,
            path,
            revision,
            title,
            effect,
            parameters,
            output,
          }),
        ),
      })),
  }
}

async function evaluate(
  dispatch: Dispatch,
  p: Principal,
  scope: Owner,
  input: z.infer<typeof verify>,
  check: () => void,
): Promise<Verified> {
  const j = dispatch.credentials.journal
  const source = sourceFor(j, scope, input.connectionId)
  ensure(
    new Set(input.tools.map((t) => t.name)).size === input.tools.length &&
      new Set(input.tools.map((t) => t.operation)).size === input.tools.length,
  )
  const approval = approvalReader(j)
  const checks = await Promise.all(
    input.tools.map(async (item) => {
      try {
        ensure(
          !tools.some((t) => t.name === item.name) && item.name !== 'purchase_fulfillment',
          409,
          'reserved_name',
        )
        const tool = definition(source, item, approval)
        if (tool.effect === 'write') {
          ensure(
            source.resource === j.cfg.resource && (await checkTarget(j.cfg, p)).warehouse,
            409,
            'receipt_unavailable',
          )
          check()
          j.requireTool(p, tool.action)
          j.rule(p, tool.action)
          j.receiptFields(p)
          return { name: item.name, state: 'verified', tool }
        }
        const result = await querySource(
          dispatch.credentials.authority,
          source,
          tool,
          item.sample,
          true,
          async () => {
            check()
            j.write(() => j.audit('onboarding_trial', input.requestId, tool.definitionDigest))
          },
        )
        return { name: item.name, state: 'verified', rows: result.rows.length, tool }
      } catch (error) {
        return {
          name: item.name,
          state: 'blocked',
          reason: error instanceof Denied ? error.message : 'invalid_definition',
        }
      }
    }),
  )
  const selected = checks.flatMap((c) => (c.tool ? [c.tool] : []))
  const { requestId, serviceId, connectionId, expectedRevision } = input
  const digest = sha(
    JSON.stringify([scope, serviceId, connectionId, expectedRevision, selected, input.imported]),
  )
  return {
    ...(input.imported ? { imported: input.imported } : {}),
    state: selected.length === checks.length ? 'verified' : 'blocked',
    requestId,
    serviceId,
    connectionId,
    expectedRevision,
    digest,
    tools: selected,
    checks: checks.map(({ tool, ...other }) => other),
  }
}
function release(j: Journal, q: Storage, scope: Owner, input: z.infer<typeof publish>): Published {
  const prior = readReceipt(q, { ...scope, requestId: input.verifiedRequestId })
  const review = prior?.payload
  ensure(
    review?.state === 'verified' &&
      review.digest === input.digest &&
      input.expectedRevision === review.expectedRevision &&
      input.selected.length === review.tools.length &&
      review.tools.every((t, i) => t.name === input.selected[i]),
    409,
    'verification_required',
  )
  const { serviceId, connectionId, tools } = review
  const source = sourceFor(j, scope, connectionId)
  const approval = approvalReader(j)
  for (const tool of tools) {
    route(source, tool)
    ensure(approval(tool.action) === tool.approvalRevision, 409, 'policy_changed')
  }
  if (review.imported) {
    const selected = review.imported
    const receipt = readReceipt(q, { ...scope, requestId: selected.requestId })?.payload
    ensure(receipt?.state === 'imported' && receipt.digest === selected.digest, 409, 'import_changed')
    revalidateImport(
      j,
      scope,
      source,
      receipt.items.filter((r) => selected.selected.includes(r.digest)),
    )
    const previous = q.latest({ tenant: scope.tenant, serviceId })
    if (previous && previous.version === input.expectedRevision) {
      const row = q.opened({ tenant: scope.tenant, serviceId, version: previous.version })
      if (row && row.retired_ms === null) {
        const active = opened(j, row, scope)
        ensure(
          active.version.tools
            .map((t) => t.definitionDigest)
            .sort()
            .join() !==
            tools
              .map((t) => t.definitionDigest)
              .sort()
              .join(),
          409,
          'unchanged_service',
        )
      }
    }
  }
  current(q, scope, serviceId, connectionId, input.expectedRevision)
  const { tenant, installation, space } = scope
  const version = input.expectedRevision + 1
  const record: Service = { serviceId, connectionId, version, tools }
  const definition = JSON.stringify(record)
  const digest = sha(definition)
  ensure(q.available({ tenant, installation, space }).length < 50, 409, 'active_service_limit')
  ensure(
    q.publish({
      tenant,
      installation,
      space,
      serviceId,
      version,
      connectionId,
      definition,
      definitionDigest: digest,
      publishedMs: Date.now(),
    }).changes === 1,
    409,
  )
  return { state: 'published', requestId: input.requestId, serviceId, version, digest }
}

export async function onboarding(dispatch: Dispatch, install: Installation, p: Principal, raw: unknown) {
  const { journal: j } = dispatch.credentials
  const { tenant, space, actor, op, input, identityEpoch, membershipEpoch } = envelope.parse(raw)
  const scope = { tenant, installation: install.id, space }
  const owner = { ...scope, actor, identityEpoch, membershipEpoch }
  const q = onboardingQueries(j.db)
  const policy = j.active().version
  const check = () => j.valid(p, policy)
  check()
  if (op === 'readReview') return readReview(j, owner, input)
  if (op === 'checkReviews') {
    requireOrderReviews(j, p, scope, input)
    return { state: 'verified' }
  }
  if (op === 'checkUse') return checkUse(j, p, space, input)
  if (op === 'checkUses') {
    const { bindings } = z.strictObject({ bindings: z.array(z.unknown()).min(1).max(32) }).parse(input)
    const decisions = bindings.map(binding => {
      try {
        return checkUse(j, p, space, binding).definitionDigest
      } catch (error) {
        if (error instanceof Denied && [403, 404].includes(error.status)) return null
        throw error
      }
    })
    return { state: 'verified', decisions }
  }
  if (op === 'checkBindings') {
    const { author, bindings } = z
      .strictObject({ author: id, bindings: z.array(z.unknown()).min(1).max(32) })
      .parse(input)
    return attestBindings(j, p, space, author, bindings)
  }
  if (op === 'lookup') {
    const { references } = z.strictObject({ references: z.array(service).min(1).max(100) }).parse(input)
    ensure(new Set(references.map((ref) => ref.serviceId + ':' + ref.version)).size === references.length)
    const approval = approvalReader(j)
    const items = references.flatMap((ref) => {
      const row = q.opened({ tenant, ...ref })
      if (!row || row.space !== space || row.installation !== install.id || row.retired_ms !== null) return []
      const result = visibleVersion(j, row, scope, actor, approval)
      if (!result) return []
      // No endpoints, route specifications, request parameters or grants leave this projection.
      return [
        {
          ...ref,
          state: result.state,
          digest: result.digest,
          canBind: result.canBind,
          tools: result.tools.map(
            ({ name, title, toolVersion, definitionDigest, action, effect, fields }) => ({
              name,
              title,
              toolVersion,
              definitionDigest,
              action,
              effect,
              fields: fields.map(({ name }) => ({ name })),
            }),
          ),
        },
      ]
    })
    check()
    return { items }
  }
  if (op === 'events') return j.write(() => serviceEvents(q, scope, input))
  if (op === 'readResult' && !('sources' in input) && !('requestId' in input)) {
    if ('serviceId' in input) {
      const row = q.opened({ tenant, ...service.parse(input) })
      ensure(row, 404)
      return describe(j, row, scope, actor)
    }
    ensure(!Object.keys(input).length)
    const approval = approvalReader(j)
    return {
      items: q.available(scope).flatMap((row) => {
        const result = visibleVersion(j, row, scope, actor, approval)
        return result ? [result] : []
      }),
    }
  }
  const reviewing =
    op === 'reviewOrder' ||
    (op === 'readResult' &&
      typeof input.requestId === 'string' &&
      readReceipt(q, { ...owner, requestId: input.requestId })?.operation === 'reviewOrder')
  if (!reviewing) ensure(manager(install, actor), 403, 'administrator_required')
  if (op === 'readResult' && 'sources' in input) {
    z.strictObject({ sources: z.literal(true) }).parse(input)
    return sources(j, scope)
  }
  const requestId = id.parse(input.requestId)
  const ref = { ...owner, requestId }
  const inputDigest = sha(JSON.stringify(input))
  const previous = readReceipt(q, ref)
  if (op === 'readResult') {
    z.strictObject({ requestId: id }).parse(input)
    return previous ? output(j, q, owner, previous.payload) : { requestId, state: 'unknown' }
  }
  if (previous) {
    ensure(previous.operation === op && previous.inputDigest === inputDigest, 409, 'request_conflict')
    return output(j, q, owner, previous.payload)
  }
  let result: Verified | undefined
  if (op === 'verifyTools') {
    const spec = verify.parse(input)
    current(q, scope, spec.serviceId, spec.connectionId, spec.expectedRevision)
    if (spec.imported) {
      const prior = readReceipt(q, { ...owner, requestId: spec.imported.requestId })?.payload
      ensure(prior?.state === 'imported', 409, 'import_changed')
      confirmImport(j, owner, prior, spec)
    }
    result = await evaluate(dispatch, p, owner, spec, check)
  }
  return j.write(() => {
    check()
    const other = readReceipt(q, ref)
    if (other) {
      ensure(other.operation === op && other.inputDigest === inputDigest, 409, 'request_conflict')
      return output(j, q, owner, other.payload)
    }
    let receipt: Receipt
    if (op === 'importTools') {
      receipt = importTools(j, owner, input)
      if (receipt.connectionId)
        current(q, scope, receipt.serviceId, receipt.connectionId, receipt.expectedRevision)
    } else if (op === 'reviewOrder') receipt = reviewOrder(j, owner, input)
    else if (op === 'verifyTools' && result) {
      current(q, scope, result.serviceId, result.connectionId, result.expectedRevision)
      receipt = result
    } else if (op === 'publishService') receipt = release(j, q, owner, publish.parse(input))
    else {
      const { serviceId, version, digest } = retire.parse(input)
      ensure(
        q.retire({ ...scope, serviceId, version, definitionDigest: digest, retiredMs: Date.now() })
          .changes === 1,
        409,
      )
      receipt = { state: 'retired', serviceId, version, digest, requestId }
    }
    if (receipt.state === 'published' || receipt.state === 'retired') emitServiceEvent(q, scope, receipt)
    ensure(
      q.record({
        ...ref,
        operation: op,
        inputDigest,
        receipt: JSON.stringify(receipt),
        createdMs: Date.now(),
      }).changes === 1,
      409,
    )
    j.audit('onboarding_' + receipt.state, requestId, inputDigest)
    return output(j, q, owner, receipt)
  })
}

type Version = ReturnType<typeof publishedResource>

export function admitted(service: Version, p: Principal, active: ReturnType<Journal['active']>) {
  const tools = service.version.tools.filter(
    (t) =>
      t.effect === 'read' &&
      p.mode === 'machine' &&
      p.actions.includes(t.action) &&
      active.rules.some((rule) => rule.mode === p.mode && rule.action === t.action && rule.enabled) &&
      route(service.source, t).clients.includes(p.client),
  )
  ensure(tools.length, 403, 'insufficient_scope')
  return tools
}

export async function invokeRead(
  dispatch: Dispatch,
  p: Principal,
  path: string,
  toolName: string,
  args: unknown,
  binding?: { registration: Registration; scope: Scope; callId: string },
) {
  const { journal: j, authority } = dispatch.credentials
  const current = publishedResource(j, path)
  const resolve = () =>
    binding
      ? registered(j, binding.scope, p.actor, binding.registration).tool
      : admitted(publishedResource(j, path), p, j.active()).find((t) => t.name === toolName)
  const tool = resolve()
  ensure(
    tool && tool.name === toolName && tool.effect === 'read' && tool.policy.reviews === 1,
    403,
    'not_authorized',
  )
  if (binding) {
    ensure(p.channel === 'internal' && p.mode === 'user' && p.dispatch, 403)
    scopedInput(binding.registration, args as Record<string, unknown>)
  }
  const { version, source } = current
  const { version: policy } = j.rule(p, tool.action)
  const check = () => {
    j.valid(p, policy)
    const same = publishedResource(j, path)
    ensure(same.digest === current.digest && resolve()?.definitionDigest === tool.definitionDigest, 403)
  }
  const q = onboardingQueries(j.db)
  const ledger = gatewayQueries(j.db)
  const callId = binding?.callId ?? secret()
  const row = {
    tenant: j.cfg.tenant,
    installation: source.installation,
    space: source.space,
    serviceId: version.serviceId,
    version: version.version,
    tool: tool.name,
    application: p.application,
    callId,
  }
  const selected = binding
    ? { ...tool, fields: tool.fields.filter((f) => binding.registration.fields.includes(f.name)) }
    : tool
  const result = await querySource(authority, source, selected, args, false, async (input) => {
    await p.check()
    const until = binding ? await p.dispatch!(undefined, secret(), 0) : Infinity
    j.write(() => {
      check()
      ensure(until > Date.now(), 403, 'permit_expired')
      const inputDigest = sha(JSON.stringify(input))
      ensure(
        ledger.addCalls({
          id: callId,
          origin: p.channel,
          domain: current.digest,
          owner: owner(j.cfg, p),
          action: tool.action,
          digest: inputDigest,
          operation: null,
          policy,
          created: seconds(),
        }).changes === 1,
        409,
      )
      j.reserve(callId, p)
      j.charge(callId, p)
      ensure(q.sendRead({ ...row, inputDigest, sentMs: Date.now() }).changes === 1, 409)
      ensure(ledger.updateCallsStateByIdForInvoke({ id: callId }).changes === 1, 409)
      j.audit('measurement', 'decision')
      j.audit('measurement', 'warehouse_http')
    })
  })
  if (!binding) await p.check()
  j.write(() => {
    check()
    ensure(ledger.updateCallsStateByIdForInvokeFromDispatch({ id: callId }).changes === 1, 409)
    ensure(
      q.receiveRead({ ...row, receivedMs: Date.now(), outputDigest: sha(JSON.stringify(result)) }).changes ===
        1,
      409,
    )
  })
  return result
}
