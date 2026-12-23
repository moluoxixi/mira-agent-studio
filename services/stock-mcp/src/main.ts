import { createServer } from 'node:http'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  baseUrl,
  id,
  key,
  seconds,
  ensure,
  basic,
  readPrivate,
  reply,
  json,
  failure,
} from '../../shared/src/authority.ts'

const settings = z.strictObject({
  origin: baseUrl,
  gateway: baseUrl,
  issuer: baseUrl,
  tenant: id,
  caller: id,
  service: z.strictObject({ id, secret: key }),
  callbackKey: key,
})
const grant = z.object({
  active: z.literal(true),
  iss: z.string(),
  aud: z.string(),
  tenant: id,
  client_id: id,
  iat: z.int(),
  exp: z.int(),
  sub: id.optional(),
  actor_id: id.optional(),
  scope: z.literal('mcp.read'),
  token_type: z.string(),
  cnf: z.never().optional(),
})
const item = z.strictObject({ sku: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/) })
const answer = z.union([
  z.strictObject({ pending: z.literal(true) }),
  z.strictObject({ sku: item.shape.sku, available: z.int().nonnegative(), unit: z.string() }),
])
async function post(url: string, authorization: string, data: URLSearchParams | string) {
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { authorization, ...(typeof data === 'string' ? { 'content-type': 'application/json' } : {}) },
    body: data,
    signal: AbortSignal.timeout(6000),
  })
  ensure(res.ok, 403, 'upstream_denied')
  return await res.json()
}
// Stateless, fixed-function MCP server. It has no inventory client credentials,
// inventory URL, user secret, permission to select another tool, or fallback.
export async function serveStockMcp(raw: unknown) {
  const cfg = settings.parse(raw)
  ensure(
    new Set([cfg.origin, cfg.gateway, cfg.issuer]).size === 3 &&
      cfg.caller !== cfg.service.id &&
      cfg.service.secret !== cfg.callbackKey,
    400,
    'ambiguous_service',
  )
  const origin = new URL(cfg.origin)
  const resource = cfg.origin + '/mcp',
    metadata = cfg.origin + '/.well-known/oauth-protected-resource/mcp'
  const server = createServer({ requestTimeout: 15000 }, async (req, res) => {
    try {
      const u = new URL(req.url!, origin)
      ensure(req.headers.host === origin.host && !req.headers.origin, 403)
      res.setHeader('cache-control', 'no-store')
      if (req.method === 'GET' && u.href === metadata)
        return reply(res, 200, {
          resource,
          authorization_servers: [cfg.issuer],
          scopes_supported: ['mcp.read'],
          bearer_methods_supported: ['header'],
        })
      ensure(u.href === resource, 404)
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        return reply(res, 405, { error: 'method_not_allowed' })
      }
      res.setHeader('www-authenticate', 'Bearer resource_metadata="' + metadata + '"')
      const bearer = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9._~-]{8,2048})$/)
      ensure(req.headersDistinct.authorization?.length === 1 && bearer, 401, 'invalid_token')
      const raw = await post(
        cfg.issuer + '/token/introspection',
        basic(cfg.service.id, cfg.service.secret),
        new URLSearchParams({ token: bearer[1], token_type_hint: 'access_token' }),
      )
      const g = grant.safeParse(raw)
      ensure(
        g.success &&
          g.data.iss === cfg.issuer &&
          g.data.aud === resource &&
          g.data.tenant === cfg.tenant &&
          g.data.client_id === cfg.caller &&
          (!g.data.sub || g.data.sub === cfg.caller) &&
          !g.data.actor_id &&
          g.data.token_type.toLowerCase() === 'bearer' &&
          g.data.iat <= seconds() + 2 &&
          g.data.exp > seconds() + 1 &&
          g.data.exp - g.data.iat <= 300,
        401,
        'invalid_token',
      )
      res.removeHeader('www-authenticate')
      const body = await json(req)
      const mcp = new McpServer({ name: 'mira-stock', version: '1.0.0' })
      mcp.registerTool(
        'stock_lookup',
        {
          title: '查询受托库存',
          inputSchema: item,
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        async ({ sku }, extra) => {
          try {
            const ref = key.parse(extra._meta?.['io.mira/operation'])
            const result = answer.parse(
              await post(
                cfg.gateway + '/gateway/v1/delegated/stock',
                basic(cfg.service.id, cfg.callbackKey),
                JSON.stringify({ ref, sku }),
              ),
            )
            return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
          } catch {
            return { isError: true, content: [{ type: 'text', text: '无法核验本次库存请求' }] }
          }
        },
      )
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      res.once('close', () => void mcp.close().catch(() => {}))
      await mcp.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch (e) {
      failure(res, e)
    }
  })
  server.listen(Number(origin.port) || 443, '127.0.0.1')
  await once(server, 'listening')
  return { close: () => new Promise<void>((ok) => server.close(() => ok())) }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  await serveStockMcp(readPrivate(process.env.STOCK_MCP_CONFIG ?? '.data/stock-mcp.json'))
}
