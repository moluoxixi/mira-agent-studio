import { gatewayQueries } from './repository.generated.ts'
import { resourcePath } from './config.ts'
import { publishedResource } from './onboarding-resources.ts'
import { admitted, invokeRead } from './onboarding.ts'
import { metadata as toolDescription } from './onboarding-tools.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { Denied, ensure, id, json, reply, sha, seconds, secret } from '@mira/server/authority'
import { reference } from './journal.ts'
import { tools, writes, owner, findByKey } from './config.ts'
import type { Dispatch } from './dispatch.ts'

const version = '2025-11-25'
const rpc = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
})
const initialize = z.object({
  protocolVersion: z.string(),
  capabilities: z.object({ elicitation: z.object({ url: z.object({}).optional() }).optional() }),
  clientInfo: z.object({ name: z.string(), version: z.string() }),
})
const parameters = z.strictObject({
  name: z.string(),
  arguments: z.unknown(),
  _meta: z.record(z.string(), z.unknown()).optional(),
})
export async function mcp(req: IncomingMessage, res: ServerResponse, u: URL, dispatcher: Dispatch) {
  const { journal: j, authority } = dispatcher.credentials
  const { cfg } = j
  await authority.checkMcp()
  const path = u.pathname.replace(/^\/\.well-known\/oauth-protected-resource(?=\/)/, '')
  const custom = path === resourcePath(cfg.tenant) ? undefined : publishedResource(j, path)
  const metadata = cfg.origin + '/.well-known/oauth-protected-resource' + path
  if (req.method === 'GET' && u.href === metadata) {
    return reply(res, 200, {
      resource: cfg.origin + path,
      authorization_servers: [cfg.issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: custom ? ['mcp.read'] : ['mcp.read', 'mcp.write'],
    })
  }
  ensure(u.href === cfg.origin + path, 404)
  const origin = req.headers.origin
  ensure(
    !origin || cfg.applications.some((c) => c.redirect && new URL(c.redirect).origin === origin),
    403,
    'origin_denied',
  )
  const bearer = req.headers.authorization?.match(/^Bearer ([^\s,]{1,4096})$/)?.[1]
  const challenge = () => {
    res.setHeader(
      'WWW-Authenticate',
      'Bearer resource_metadata="' + metadata + '"' + (bearer ? ', error="invalid_token"' : ''),
    )
  }
  if (!bearer || req.headersDistinct.authorization?.length !== 1) {
    challenge()
    return reply(res, 401, { error: 'invalid_token' })
  }
  const p = await authority.external(bearer, cfg.origin + path).catch((e) => {
    if (e instanceof Denied && e.status === 401) challenge()
    throw e
  })
  ensure(
    !origin || (p.mode === 'portal' && p.redirect && new URL(p.redirect).origin === origin),
    403,
    'origin_denied',
  )
  j.valid(p, j.active().version)
  const active = j.active()
  const allowed = j.openings().tools
  const available = tools.filter(
    (t) =>
      p.actions.includes(t.action) &&
      allowed.some(
        (r) => r.tool === t.name && r.mode === p.mode && r.enabled && r.clients.includes(p.application),
      ) &&
      active.rules.some((r) => r.action === t.action && r.mode === p.mode && r.enabled),
  )
  const published = custom ? admitted(publishedResource(j, path), p, active) : undefined
  ensure(published?.length ?? available.length, 403, 'insufficient_scope')
  if (req.method === 'GET') {
    res.setHeader('Allow', 'POST, DELETE')
    throw new Denied(405, 'method_not_allowed')
  }
  const sid = req.headers['mcp-session-id']
  const session =
    typeof sid === 'string'
      ? gatewayQueries(j.db).getSessionsByIdAppActor({
          id: sha(sid),
          app: p.client,
          actor: p.actor,
          grantId: p.authority,
          expiry: seconds(),
        })
      : undefined
  if (sid) ensure(session, 404, 'session_not_found')
  if (req.method === 'DELETE') {
    ensure(session)
    j.write(() => {
      gatewayQueries(j.db).removeSessionsById({ id: session.id })
    })
    res.writeHead(204)
    return res.end()
  }
  ensure(req.method === 'POST', 405)
  ensure(!req.headers['mcp-protocol-version'] || req.headers['mcp-protocol-version'] === version)
  const accept = req.headers.accept
  ensure(
    accept?.includes('application/json') && accept.includes('text/event-stream'),
    406,
    'unsupported_encoding',
  )
  const msg = rpc.safeParse(await json(req))
  const error = (code: number, message: string, data?: unknown) =>
    reply(res, 200, { jsonrpc: '2.0', id: msg.data?.id ?? null, error: { code, message, data } })
  if (!msg.success) return error(-32600, 'Invalid Request')
  const { id: rpcId, method, params } = msg.data
  const ok = (result: object) => reply(res, 200, { jsonrpc: '2.0', id: rpcId, result })
  if (method === 'initialize') {
    const first = initialize.parse(params)
    const handle = secret()
    j.write(() => {
      gatewayQueries(j.db).removeSessions({ expiry: seconds() })
      gatewayQueries(j.db).addSessions({
        id: sha(handle),
        app: p.client,
        actor: p.actor,
        grantId: p.authority,
        url: Number(!!first.capabilities.elicitation?.url),
        expiry: seconds() + 300,
      })
    })
    res.setHeader('Mcp-Session-Id', handle)
    return ok({
      protocolVersion: version,
      capabilities: { tools: {}, experimental: { 'mira/interactions': { version: 1 } } },
      serverInfo: { name: 'mira-gateway', version: '1.0.0' },
    })
  }
  ensure(session, 400, 'session_required')
  if (rpcId === undefined && method.startsWith('notifications/')) {
    res.writeHead(202)
    return res.end()
  }
  if (rpcId === undefined) return error(-32600, 'Invalid Request')
  if (method === 'ping') return ok({})
  if (published) {
    if (method === 'tools/list') return ok({ tools: published.map(toolDescription) })
    if (method !== 'tools/call') return error(-32601, 'Method not found')
    const call = parameters.safeParse(params)
    if (!call.success || call.data._meta) return error(-32602, 'Invalid params')
    try {
      const result = await invokeRead(dispatcher, p, path, call.data.name, call.data.arguments)
      return ok({ content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result })
    } catch (e) {
      if (e instanceof z.ZodError || (e instanceof Denied && e.status === 400))
        return error(-32602, 'Invalid params')
      throw e
    }
  }
  if (method === 'mira/principal' && p.mode === 'portal')
    return ok({ tenant: cfg.tenant, application: p.application, actor: p.actor })
  if (method === 'tools/list')
    return ok({
      tools: available.map((t) => ({
        name: t.name,
        title: t.label,
        description: t.label,
        inputSchema: z.toJSONSchema(
          t.name === 'get_outbound' &&
            allowed.some((x) => x.mode === p.mode && x.tool === t.name && x.lookupOnly)
            ? findByKey
            : t.schema,
        ),
        annotations: {
          readOnlyHint: !writes(t.action),
          destructiveHint: writes(t.action),
          idempotentHint: true,
          openWorldHint: true,
        },
      })),
    })
  try {
    if (method === 'mira/interactions/status' || method === 'mira/interactions/cancel') {
      const cancel = method.endsWith('/cancel')
      const query = z
        .strictObject({ interactionId: id })
        .parse(cancel ? { interactionId: params?.interactionId } : params)
      let i = j.interaction(query.interactionId)
      ensure(
        p.interactive && session.url && i.owner === owner(cfg, p) && i.authorization === p.authority,
        404,
        'not_found',
      )
      ensure(
        available.some((t) => t.name === i.kind),
        404,
        'not_found',
      )
      const rule = j.rule(p, i.action)
      ensure(i.domain === j.scope(p, rule.rule, i.kind), 404, 'not_found')
      if (cancel) {
        const cmd = reference.parse(params)
        ensure(cmd.interactionRevision === i.round, 409, 'stale_interaction')
        if (i.state === 'cancelled')
          ensure(
            cmd.stateRevision + 1 === i.revision &&
              gatewayQueries(j.db).hasInteractionsByIdCommand({ id: i.id, command: sha(cmd.command) }),
            409,
            'stale_interaction',
          )
        else {
          ensure(
            cmd.stateRevision === i.revision && ['waiting', 'ready'].includes(i.state),
            409,
            'stale_interaction',
          )
          j.write(() => j.transition(i, 'cancelled', cmd.command))
          i = j.interaction(i.id)
        }
      }
      return ok({
        interactionId: i.id,
        interactionRevision: i.round,
        stateRevision: i.revision,
        status: i.expires <= seconds() ? 'expired' : i.state,
        expiresAt: i.expires,
        ...(i.operation
          ? { operationId: i.operation, intentRevision: j.getOrder(i.operation, p).intent }
          : {}),
      })
    }
    if (method !== 'tools/call') return error(-32601, 'Method not found')
    const input = parameters.parse(params)
    const tool = available.find((t) => t.name === input.name)
    ensure(tool, 403, 'not_authorized')
    const args = tool.schema.parse(input.arguments)
    p.interactive = p.interactive && !!session.url
    const headers = req.headersDistinct
    for (const h of ['mira-interaction-ref', 'mira-intent-ref', 'idempotency-key'])
      ensure((headers[h]?.length ?? 0) <= 1)
    const pieces = headers['mira-interaction-ref']?.[0].split(':')
    ensure(!pieces || pieces.length === 4)
    const ref = pieces
      ? reference.parse({
          interactionId: pieces[0],
          interactionRevision: Number(pieces[1]),
          stateRevision: Number(pieces[2]),
          command: pieces[3],
        })
      : undefined
    const result = await dispatcher.invoke({
      principal: p,
      action: tool.action,
      requestId:
        tool.action === 'stock.read' && headers['idempotency-key']
          ? 'read_' + sha(JSON.stringify([owner(cfg, p), id.parse(headers['idempotency-key'][0])]))
          : undefined,
      projection: tool.name === 'stock_availability' ? 'stock_availability' : undefined,
      args,
      ref,
      aborted: () => res.destroyed,
      business: writes(tool.action) ? id.parse(headers['idempotency-key']?.[0]) : undefined,
      intent: headers['mira-intent-ref']?.[0],
    })
    if (result.status === 'interaction_required')
      return error(-32042, 'URL elicitation required', {
        elicitations: [
          {
            mode: 'url',
            message: '请核对应用与业务授权，授权后返回原应用继续。',
            elicitationId: result.interactionId,
            url: result.url,
          },
        ],
      })
    const view =
      tool.name === 'stock_availability' && result.sku !== undefined
        ? { sku: result.sku, available: result.available, unit: result.unit }
        : result
    return ok({ content: [{ type: 'text', text: JSON.stringify(view) }], structuredContent: view })
  } catch (e) {
    if (method.startsWith('mira/interactions/')) return error(-32602, 'Interaction unavailable')
    if (e instanceof z.ZodError) return error(-32602, 'Invalid params')
    if (e instanceof Denied) {
      if (e.status === 401) {
        challenge()
        return reply(res, 401, { error: 'invalid_token' })
      }
      const reason =
        e.message === 'business_conflict' && params?.name === 'get_outbound' ? 'not_found' : e.message
      return ok({
        isError: true,
        content: [{ type: 'text', text: reason }],
        structuredContent: { code: reason },
      })
    }
    throw e
  }
}
