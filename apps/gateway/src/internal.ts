import { builtin, isToolBinding, type ToolBinding } from '@mira/contracts/tool-binding'
import { catalogBinding, checkWarehouseBinding } from './binding.ts'
import { gatewayQueries } from './repository.generated.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { basic, body, ensure, equal, id, key, reply, secret, seconds, sha } from '@mira/server/authority'
import {
  businessHash,
  managementRights,
  actions,
  owner,
  packages,
  packageHash,
  toolRules,
  tools,
  validate,
  validateTools,
  writes,
  type Principal,
  type Config,
} from './config.ts'
import { onboarding, invokeRead } from './onboarding.ts'
import { registration, registered, requireOrderReviews, scopedInput } from './onboarding-orders.ts'
import { fulfillment, purchasingTools } from './procurement.ts'
import { closeWaiting } from './first-cleanup.ts'
import { reference, type Journal } from './journal.ts'
import { probe, checkTarget } from './capabilities.ts'
import { request } from './provider.ts'
import type { Dispatch, Invocation } from './dispatch.ts'
import type { RemoteStock } from './remote.ts'

const context = z.strictObject({
  actor: id,
  tenant: id,
  session: key,
  team: id.optional(),
  space: id.optional(),
})
const invocation = context.extend({
  callId: id,
  execution: id,
  step: id,
  attempt: z.int().positive(),
  occurrence: z.int().positive(),
  chain: id,
  mode: z.enum(['user', 'position', 'delegated']),
  action: z.enum(actions),
  tool: id,
  registration: z.custom<ToolBinding>(isToolBinding).optional(),
  args: z.record(z.string(), z.unknown()),
  intentRef: id,
  intentRevision: z.int().nonnegative(),
  intentExpires: z.int(),
  permitId: id,
  expiresAt: z.int(),
  ref: reference.optional(),
  renew: z.literal(true).optional(),
})
const decision = z.object({
  permitId: id,
  callId: id,
  requestHash: key,
  dispatchEpoch: id,
  expiresAt: z.int(),
})
const managementInput = context.extend({
  op: z.enum([
    'status',
    'probe',
    'propose',
    'approve',
    'withdraw',
    'reject',
    'proposeTools',
    'approveTools',
    'withdrawTools',
    'rejectTools',
  ]),
  requestId: id.optional(),
  tools: z.unknown().optional(),
  rules: z.unknown().optional(),
  version: z.int().optional(),
  digest: key.optional(),
})
type Installation = Config['installations'][number]

async function administer(j: Journal, installation: Installation, input: unknown) {
  const p = managementInput.parse(input)
  ensure(installation.admins.includes(p.actor), 403, 'administrator_required')
  const management: readonly string[] = installation.administration
    ? (installation.administration.find((record) => record.actor === p.actor)?.rights ?? [])
    : managementRights
  const isTool = p.op.endsWith('Tools')
  const op = isTool ? p.op.slice(0, -5) : p.op
  const scope = isTool ? 'tools' : 'policy'
  const duty = op === 'approve' || op === 'reject' ? 'review' : 'manage'
  ensure(
    management.length && (op === 'status' || management.includes(scope + '.' + duty)),
    403,
    'administrator_required',
  )
  ensure(!('tools' in p && p.op !== 'proposeTools') && !('rules' in p && p.op !== 'propose'))
  const checks = p.op === 'probe' ? await probe(j.cfg) : undefined
  const needsEvidence = op === 'approve' || op === 'propose'
  const target = needsEvidence ? await checkTarget(j.cfg).catch(() => undefined) : undefined
  const verify = (raw: unknown) => {
    if (isTool) {
      const entries = validateTools(j.cfg, raw)
      if (entries.some((r) => r.enabled)) ensure(target?.warehouse, 409, 'target_unverified')
      return entries
    }
    const parsed = validate(j.cfg, raw)
    if (parsed.some((r) => r.enabled)) ensure(target?.warehouse, 409, 'target_unverified')
    if (parsed.some((r) => r.enabled && r.writeReuse))
      ensure(target?.writeReuse, 409, 'transaction_unverified')
    return parsed
  }
  if (op !== 'status' && op !== 'probe')
    j.write(() => {
      if (p.requestId) {
        const digest = sha(JSON.stringify([p.op, p.version, p.digest, p.rules, p.tools]))
        const prior = gatewayQueries(j.db).getAdminCommandsDigestByInstallationActorRequest({
          installation: installation.id,
          actor: p.actor,
          request: p.requestId,
        })
        ensure(!prior || prior.digest === digest, 409, 'command_conflict')
        if (prior) return
        gatewayQueries(j.db).addAdminCommands({
          installation: installation.id,
          actor: p.actor,
          request: p.requestId,
          digest,
        })
      }
      const current = isTool ? j.openings().toolVersion : j.published().version
      const next = current + 1
      if (op === 'propose') {
        ensure(!p.digest && (isTool ? !p.rules : !p.tools))
        const rules = JSON.stringify(verify(isTool ? p.tools : p.rules))
        ensure(p.version === current, 409, 'revision_conflict')
        ensure(
          (isTool
            ? gatewayQueries(j.db).addToolRevisionsForAdminister({
                version: next,
                rules,
                digest: sha(rules),
                author: p.actor,
                created: seconds(),
              })
            : gatewayQueries(j.db).addPoliciesForAdminister({
                version: next,
                rules,
                digest: sha(rules),
                author: p.actor,
                created: seconds(),
              })
          ).changes,
          409,
          'pending_review',
        )
      } else {
        ensure(!p.tools && !p.rules)
        ensure(p.version === next, 409, 'revision_conflict')
        const row = isTool
          ? gatewayQueries(j.db).getToolRevisionsByVersionApprover({ version: next })
          : gatewayQueries(j.db).getPoliciesByVersionApprover({ version: next })
        ensure(row && p.digest === row.digest && sha(String(row.rules)) === row.digest, 409, 'stale_review')
        ensure(
          op === 'withdraw' ? row.author === p.actor : row.author !== p.actor,
          403,
          'independent_reviewer_required',
        )
        if (op === 'approve') {
          verify(JSON.parse(String(row.rules)))
          ensure(
            (isTool
              ? gatewayQueries(j.db).updateToolRevisionsApproverByVersionApprover({
                  approver: p.actor,
                  version: next,
                })
              : gatewayQueries(j.db).updatePoliciesApproverByVersionApprover({
                  approver: p.actor,
                  version: next,
                })
            ).changes,
            409,
          )
        } else
          ensure(
            (isTool
              ? gatewayQueries(j.db).removeToolRevisionsByVersionApprover({ version: next })
              : gatewayQueries(j.db).removePoliciesByVersionApprover({ version: next })
            ).changes,
            409,
          )
      }
      j.audit(p.op, p.actor, String(next))
    })
  const answer: Record<string, unknown> = { management }
  if (management.some((right) => right.startsWith('tools.'))) {
    const candidate = gatewayQueries(j.db).getToolRevisionsByApproverForAdminister({})
    ensure(!candidate || candidate.digest === sha(String(candidate.rules)), 503, 'tools_unavailable')
    Object.assign(answer, {
      ...j.openings(),
      eligible: toolRules(j.cfg).map(({ mode, tool, clients, fields }) => ({ mode, tool, clients, fields })),
      pendingTools: candidate
        ? {
            digest: candidate.digest,
            version: candidate.version,
            author: candidate.author,
            tools: JSON.parse(String(candidate.rules)),
          }
        : null,
    })
  }
  if (!management.some((right) => right.startsWith('policy.'))) return answer
  const pending = gatewayQueries(j.db).getPoliciesByApproverForAdminister({})
  ensure(!pending || pending.digest === sha(String(pending.rules)), 503, 'policy_unavailable')
  return {
    ...answer,
    ...j.published(),
    checks,
    allowWriteReuse: j.cfg.allowWriteReuse,
    remoteStock: j.cfg.remoteStock?.origin,
    holderBound: !!j.cfg.dpop,
    rotateReads: !!j.cfg.sharedVault?.rotateReads,
    pending: pending
      ? {
          digest: pending.digest,
          version: pending.version,
          author: pending.author,
          rules: JSON.parse(String(pending.rules)),
        }
      : null,
    packages: packages.map((name) => ({
      name,
      digest: packageHash(name),
      installed: name === 'oauth' || name === 'machine' || !!j.cfg[name],
    })),
    resource: j.cfg.resource,
    issuer: j.cfg.issuer,
    client: j.cfg.downstream.id,
    // A committed send intent is not proof that the receiver executed a business action.
    usage: gatewayQueries(j.db).listDispatches({ at: Date.now() - 86400000 }),
    measurements: gatewayQueries(j.db).listAuditKindCountByKind({ at: Date.now() - 86400000 }),
    counts: gatewayQueries(j.db).listCallsStateCount({}),
  }
}

export async function installationRoute(
  req: IncomingMessage,
  res: ServerResponse,
  u: URL,
  dispatcher: Dispatch,
  remote: RemoteStock,
) {
  const { journal: j } = dispatcher.credentials
  const { cfg } = j
  ensure(
    req.method === 'POST' &&
      !req.headers.origin &&
      !u.search &&
      req.headersDistinct.authorization?.length === 1,
    403,
  )
  const install = cfg.installations.find((x) => equal(basic(x.id, x.secret), req.headers.authorization ?? ''))
  ensure(install, 401, 'unknown_installation')
  ensure(req.headers['content-type']?.split(';')[0] === 'application/json', 415)
  const raw = await body(req, u.pathname === '/gateway/v1/onboarding' ? 262144 : 32768)
  const data = JSON.parse(raw)
  const base = context.parse({
    tenant: data.tenant,
    team: data.team,
    space: data.space,
    actor: data.actor,
    session: data.session,
  })
  ensure(!!base.space !== !!base.team)
  const space = base.space ?? base.team!
  ensure(
    base.tenant === cfg.tenant && cfg.subjects.some((a) => a.actor === base.actor),
    403,
    'unmapped_subject',
  )
  if (u.pathname === '/gateway/v1/admin/policies') return reply(res, 200, await administer(j, install, data))
  const p: Principal = {
    channel: 'internal',
    mode: 'user',
    actor: base.actor,
    application: install.id,
    client: install.id,
    authority: sha(JSON.stringify([cfg.tenant, install.id, base.actor, base.session])),
    chain: space,
    actions: install.actions,
    display: 'Mira 工作台',
    redirect: install.origin,
    interactive: true,
    check: async () => j.valid(p, j.active().version),
  }
  if (u.pathname === '/gateway/v1/onboarding')
    return reply(res, 200, await onboarding(dispatcher, install, p, data))
  if (u.pathname === '/gateway/v1/operations/disclosure') {
    const { operationId } = context.extend({ operationId: id }).parse(data)
    const fields = j.receiptFields(p)
    const order = j.getOrder(operationId, p)
    j.write(() => j.audit('receipt_disclosure', order.operation, sha(p.authority)))
    return reply(res, 200, { operationId, fields, revision: order.revision })
  }
  if (u.pathname === '/gateway/v1/sessions/revoke') {
    context.parse(data)
    j.write(() => {
      const row = gatewayQueries(j.db).addBlockedForInstallationRoute({ id: p.authority, at: seconds() })
      if (row.changes) j.audit('session_revoked', p.authority, install.id)
      closeWaiting(j.db, 'session_revoked', owner(cfg, p), p.authority)
    })
    dispatcher.credentials.invalidate(p.actor, p.client, p.authority)
    return reply(res, 200, { ended: true })
  }
  if (u.pathname === '/gateway/v1/availability') {
    context.parse(data)
    const current = j.published()
    if (current.upgradeRequired) return reply(res, 200, { state: 'package_review_required', actions: [] })
    j.valid(p, current.version)
    const target = await checkTarget(cfg, p).catch(() => undefined)
    j.valid(p, current.version)
    if (!target?.warehouse) return reply(res, 200, { state: 'target_unverified', actions: [] })
    const allowed = current.rules.filter(
      (row) =>
        install.modes.includes('user') &&
        row.mode === 'user' &&
        install.actions.includes(row.action) &&
        row.enabled &&
        (!row.writeReuse || target.writeReuse),
    )
    const openings = j.openings()
    const available = openings.tools
      .filter(
        (x) =>
          x.mode === 'user' &&
          x.enabled &&
          x.clients.includes(install.id) &&
          allowed.some((row) => tools.some((t) => t.action === row.action && t.name === x.tool)),
      )
      .map(({ mode, tool, enabled, fields, version }) => ({ mode, tool, enabled, fields, version }))
    return reply(res, 200, {
      state: 'ready',
      actions: allowed
        .map((r) => r.action)
        .filter((action) =>
          available.some((x) => tools.some((t) => t.action === action && t.name === x.tool)),
        ),
      ...(base.space
        ? {
            tools: [...available, ...purchasingTools(cfg, openings.tools, install.id, space)].map((item) => ({
              ...item,
              binding: catalogBinding(j, p, space, item.tool, item.fields),
            })),
            toolVersion: openings.toolVersion,
            policyVersion: current.version,
          }
        : {}),
    })
  }
  j.valid(p, j.active().version)
  if (data.tool === 'purchase_fulfillment') {
    ensure(u.pathname === (data.probe ? '/gateway/v1/operations/resolve' : '/gateway/v1/invocations'))
    return reply(res, 200, await fulfillment(j, install, p, raw, data))
  }
  if (u.pathname === '/gateway/v1/interactions/resolve' || u.pathname === '/gateway/v1/interactions/cancel') {
    const info = context
      .extend({
        callId: id,
        interactionId: id.optional(),
        stateRevision: z.int().optional(),
        command: id.optional(),
      })
      .parse(data)
    const row = gatewayQueries(j.db).getInteractionsIdByCallOwnerAuthorization({
      call: info.callId,
      owner: owner(cfg, p),
      authorization: p.authority,
    })
    ensure(row && (!info.interactionId || info.interactionId === row.id), 404, 'not_found')
    let i = j.interaction(String(row.id))
    if (u.pathname.endsWith('/cancel')) {
      ensure(info.command && info.interactionId === i.id)
      const cmd = info.command
      if (i.state === 'cancelled')
        ensure(gatewayQueries(j.db).hasInteractionsByIdCommand({ id: i.id, command: sha(cmd) }), 409)
      else {
        ensure(
          info.stateRevision === i.revision && ['waiting', 'ready'].includes(i.state),
          409,
          'stale_interaction',
        )
        j.write(() => j.transition(i, 'cancelled', cmd))
      }
      i = j.interaction(i.id)
    }
    return reply(res, 200, {
      status: i.expires <= seconds() ? 'expired' : i.state,
      interactionId: i.id,
      interactionRevision: i.round,
      stateRevision: i.revision,
      expiresAt: i.expires,
      url: cfg.origin + '/gateway/v1/interactions/' + i.id + '/start',
      operationId: i.operation,
    })
  }
  const input = invocation.parse(data)
  ensure(
    input.expiresAt * 1000 > Date.now() &&
      input.expiresAt <= seconds() + 60 &&
      install.modes.includes(input.mode),
    403,
    'expired_or_disallowed',
  )
  const basis = { tenant: cfg.tenant, installation: install.id, space }
  const evidence = input.registration
  const visitor =
    input.chain === 'site' &&
    input.step === 'inventory' &&
    input.action === 'stock.read' &&
    input.tool === 'stock_availability'
  ensure(input.mode !== 'user' || visitor || evidence, 403, 'binding_required')
  if (evidence && builtin(evidence)) {
    const verify = () => {
      const tool = checkWarehouseBinding(j, p, evidence.scope, evidence)
      ensure(tool.name === input.tool && tool.policy.action === input.action, 403, 'binding_changed')
    }
    verify()
    p.checkRegistration = verify
  }
  const selected = evidence && !builtin(evidence) ? registration.parse(evidence) : undefined
  const checked = selected && registered(j, basis, p.actor, selected)
  if (selected && checked) {
    ensure(
      input.mode === 'user' &&
        input.action === checked.tool.action &&
        input.tool === checked.tool.name &&
        input.chain === input.execution,
      403,
      'registration_conflict',
    )
    scopedInput(selected, input.args)
    if (input.action === 'stock.submit' && u.pathname === '/gateway/v1/invocations') {
      const order = {
        actor: p.actor,
        callId: input.callId,
        execution: input.execution,
        step: input.step,
        occurrence: input.occurrence,
        registration: selected,
        args: input.args,
        intentRef: input.intentRef,
        intentRevision: input.intentRevision,
        intentExpires: input.intentExpires,
      }
      p.checkRegistration = () => requireOrderReviews(j, p, basis, order)
      p.checkRegistration()
    }
  }
  const tool = tools.find((t) => t.action === input.action && (checked || input.tool === t.name))
  ensure(tool, 403, 'not_authorized')
  const customRead = checked && selected && input.action === 'stock.read'
  const args = customRead ? {} : tool.schema.parse(input.args)
  const business = sha(JSON.stringify([install.id, input.execution, input.step, input.occurrence]))
  const hash = sha(raw)
  p.mode = input.mode
  p.chain = sha(JSON.stringify([space, input.chain]))
  if (!customRead) j.requireTool(p, input.action, tool.name)
  p.interactive = input.mode === 'user'
  if (input.mode !== 'user') {
    ensure(
      input.action === 'stock.read' &&
        !input.ref &&
        !input.renew &&
        input.chain === input.execution &&
        input.attempt === 1 &&
        (input.mode === 'position') === (input.actor === input.step),
      403,
      'invalid_assignment',
    )
    p.duty = {
      assignment: input.chain,
      position: input.step,
      team: space,
      mode: input.mode,
      sku: tools[0].schema.parse(args).sku,
    }
  }
  const recheck = async (op: string, operationId?: string, dispatchEpoch = secret(), intentRevision = 0) => {
    const check = {
      tenant: cfg.tenant,
      client: install.id,
      actor: p.actor,
      callId: input.callId,
      permitId: input.permitId,
      action: input.action,
      requestHash: hash,
      dispatchEpoch,
      operationId: operationId ?? '',
      intentRevision,
      interactionId: input.ref?.interactionId ?? '',
    }
    j.measure(op === 'consume' ? 'internal_consume' : 'internal_check')
    const result = decision.parse(
      await request(
        install.origin +
          (p.duty && input.team ? '/api/gateway/assignments/' : '/api/gateway/dispatch-authorizations/') +
          op,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: basic(install.id, install.callbackSecret),
          },
          body: JSON.stringify(check),
        },
      ),
    )
    ensure(
      result.requestHash === hash &&
        result.callId === input.callId &&
        result.permitId === input.permitId &&
        result.dispatchEpoch === dispatchEpoch &&
        result.expiresAt > Date.now() &&
        result.expiresAt <= Date.now() + cfg.maxPropagationSeconds * 1000,
      403,
      'invalid_permit',
    )
    return result.expiresAt
  }
  p.check = async () => {
    await recheck('check')
  }
  p.dispatch = (op, epoch, rev) => recheck('consume', op, epoch, rev)
  await p.check()
  if (u.pathname === '/gateway/v1/operations/resolve') {
    ensure(writes(input.action), 403)
    const order = j.resolveOrder(p, input.callId, business, businessHash(input.action, args))
    if (!order) return reply(res, 200, { status: 'unsent', intentRevision: 0 })
    ensure(order.action === input.action, 403)
    return reply(res, 200, {
      operationId: order.operation,
      status: order.status,
      revision: order.revision,
      intentRevision: order.intent,
      receiptId: j.receiptId(install.id, order),
    })
  }
  ensure(u.pathname === '/gateway/v1/invocations', 404)
  if (customRead && selected) {
    ensure(!input.ref && !input.renew && !res.destroyed, 403)
    const path = '/api/mcp/t/' + cfg.tenant + '/svc-' + selected.serviceId + '/v' + selected.version
    return reply(
      res,
      200,
      await invokeRead(dispatcher, p, path, selected.name, input.args, {
        registration: selected,
        scope: basis,
        callId: input.callId,
      }),
    )
  }
  const operation: Invocation = {
    projection: tool.name === 'stock_availability' ? tool.name : undefined,
    action: input.action,
    args,
    principal: p,
    ref: input.ref,
    requestId: input.callId,
    renew: input.renew,
    ...(writes(input.action)
      ? {
          business,
          intent: input.intentRef,
          approved: { expires: input.intentExpires, revision: input.intentRevision },
        }
      : {}),
    aborted: () => res.destroyed,
  }
  const result =
    cfg.remoteStock && !p.duty && input.action === 'stock.read'
      ? await remote.run(operation)
      : await dispatcher.invoke(operation)
  if (selected && result.status !== 'interaction_required') {
    return reply(
      res,
      200,
      Object.fromEntries(Object.entries(result).filter(([field]) => selected.fields.includes(field))),
    )
  }
  return reply(res, 200, result)
}
