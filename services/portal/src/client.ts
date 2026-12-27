import { z } from 'zod'
import { SignJWT, importPKCS8 } from 'jose'
import { baseUrl, Denied, ensure, id, secret, seconds, sha, url } from '../../shared/src/authority.ts'

export const settings = z.strictObject({
  origin: baseUrl,
  issuer: baseUrl,
  mcp: url,
  application: id,
  tenant: id,
  signer: z.string(),
  folder: z.string(),
})
export type Config = z.infer<typeof settings>
const protocol = '2025-11-25'
async function send(endpoint: string, options?: RequestInit) {
  const r = await fetch(endpoint, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) })
  ensure(r.ok, r.status === 401 ? 401 : 503, 'service_unavailable')
  return r
}
export async function discover(c: Config) {
  const challenge = await fetch(c.mcp, { redirect: 'error', signal: AbortSignal.timeout(3000) })
  const base = new URL(c.mcp)
  const expected = base.origin + '/.well-known/oauth-protected-resource' + base.pathname
  ensure(
    challenge.status === 401 &&
      challenge.headers.get('www-authenticate')?.includes('resource_metadata="' + expected + '"'),
    503,
  )
  const resource = z
    .object({ resource: url, authorization_servers: z.array(baseUrl) })
    .parse(await (await send(expected)).json())
  ensure(resource.resource === c.mcp && resource.authorization_servers.includes(c.issuer), 503)
  const metadata = z.object({
    issuer: baseUrl,
    authorization_endpoint: url,
    token_endpoint: url,
    code_challenge_methods_supported: z.array(z.string()),
  })
  const result = metadata.parse(
    await (await send(c.issuer + '/.well-known/oauth-authorization-server')).json(),
  )
  ensure(
    result.issuer === c.issuer &&
      result.code_challenge_methods_supported.includes('S256') &&
      [result.token_endpoint, result.authorization_endpoint].every((e) => new URL(e).origin === c.issuer),
    503,
  )
  return result
}
type Discovery = Awaited<ReturnType<typeof discover>>
export function start(c: Config, m: Discovery, state: string, verifier: string) {
  return (
    m.authorization_endpoint +
    '?' +
    new URLSearchParams({
      client_id: c.application,
      redirect_uri: c.origin + '/callback',
      response_type: 'code',
      state,
      code_challenge_method: 'S256',
      code_challenge: sha(verifier),
      resource: c.mcp,
      scope: 'mcp.read mcp.write',
    })
  )
}
export const definitions = {
  stock_lookup: { label: '查询库存', scope: 'stock.read' },
  stock_availability: { label: '查询商品可用量', scope: 'stock.read' },
  submit_outbound: { label: '申请出库', scope: 'stock.submit' },
  get_outbound: { label: '查询回执', scope: 'stock.receipt' },
  cancel_outbound: { label: '撤销申请', scope: 'stock.cancel' },
} as const
export type Tool = keyof typeof definitions
export type Task = {
  id: string
  type: Tool
  args: Record<string, string | number>
  phase: 'draft' | 'waiting' | 'ready' | 'done' | 'cancelled' | 'busy' | 'uncertain' | 'expired'
  intent?: string
  revision: number
  interactionId?: string
  link?: string
  round?: number
  stateRevision?: number
  expires?: number
  result?: Record<string, unknown>
}
export const writing = (t: Task) => ['submit_outbound', 'cancel_outbound'].includes(t.type)
export const digest = (t: Task) =>
  sha(
    JSON.stringify([
      'v1',
      'warehouse',
      definitions[t.type].scope,
      ...(t.type === 'submit_outbound' ? [t.args.sku, t.args.quantity] : [t.args.original]),
    ]),
  )
const envelope = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.int(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.number(), data: z.unknown().optional() }).optional(),
})
const elicitation = z.object({
  elicitations: z.array(z.object({ mode: z.literal('url'), elicitationId: id, url })).length(1),
})
export async function authorize(c: Config, m: Discovery, code: string, verifier: string) {
  const token = z
    .object({
      access_token: z.string(),
      expires_in: z.int().positive().max(300),
      token_type: z.literal('Bearer'),
    })
    .parse(
      await (
        await send(m.token_endpoint, {
          method: 'POST',
          body: new URLSearchParams({
            client_id: c.application,
            redirect_uri: c.origin + '/callback',
            grant_type: 'authorization_code',
            resource: c.mcp,
            code,
            code_verifier: verifier,
          }),
        })
      ).json(),
    )
  let sid = '',
    seq = 0
  const rpc = async (method: string, params: object = {}, headers: Record<string, string> = {}) => {
    const n = ++seq
    const response = await send(c.mcp, {
      method: 'POST',
      headers: {
        ...headers,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        authorization: 'Bearer ' + token.access_token,
        ...(sid ? { 'mcp-session-id': sid, 'mcp-protocol-version': protocol } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', method, id: n, params }),
    })
    const msg = envelope.parse(await response.json())
    ensure(msg.id === n)
    if (method === 'initialize') {
      ensure(msg.result?.protocolVersion === protocol)
      sid = id.parse(response.headers.get('mcp-session-id'))
    }
    return msg
  }
  await rpc('initialize', {
    protocolVersion: protocol,
    capabilities: { elicitation: { url: {} }, experimental: { 'mira/interactions': { version: 1 } } },
    clientInfo: { name: c.application, version: '1.0' },
  })
  await send(c.mcp, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      authorization: 'Bearer ' + token.access_token,
      'mcp-session-id': sid,
      'mcp-protocol-version': protocol,
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  })
  const who = z.object({ actor: id, tenant: id, application: id }).parse((await rpc('mira/principal')).result)
  ensure(who.tenant === c.tenant && who.application === c.application, 403)
  const tools = async () =>
    z
      .object({ tools: z.array(z.object({ name: z.string() })) })
      .parse((await rpc('tools/list')).result)
      .tools.map((t) => t.name)
  async function act(t: Task, action: string) {
    const phase = t.phase
    if (action === 'status' || action === 'cancel') {
      ensure(phase === 'waiting' || phase === 'ready')
      const info = (await rpc('mira/interactions/status', { interactionId: t.interactionId })).result
      ensure(info && info.interactionId === t.interactionId)
      t.round = z.int().positive().parse(info.interactionRevision)
      t.stateRevision = z.int().positive().parse(info.stateRevision)
      t.revision = z
        .int()
        .nonnegative()
        .parse(info.intentRevision ?? 0)
      if (action === 'cancel' && ['waiting', 'ready'].includes(String(info.status))) {
        const reply = await rpc('mira/interactions/cancel', {
          interactionId: t.interactionId,
          interactionRevision: t.round,
          stateRevision: t.stateRevision,
          command: secret(),
        })
        ensure(reply.result?.status === 'cancelled', 409)
        t.phase = 'cancelled'
      } else
        t.phase =
          info.status === 'ready'
            ? 'ready'
            : info.status === 'waiting'
              ? 'waiting'
              : info.status === 'expired'
                ? 'expired'
                : 'cancelled'
      if (t.expires && t.expires <= seconds() && t.phase !== 'cancelled') t.phase = 'expired'
      return
    }
    const recover = action === 'recover'
    ensure(
      (action === 'confirm' && (phase === 'draft' || phase === 'expired')) ||
        (action === 'continue' && phase === 'ready') ||
        (recover && writing(t) && phase === 'uncertain'),
      409,
    )
    t.phase = 'busy'
    const headers: Record<string, string> = {}
    if (writing(t) && !recover) {
      if (action === 'confirm') {
        t.expires = seconds() + 240
        t.intent = await new SignJWT({
          businessKey: t.id,
          businessHash: digest(t),
          revision: t.revision,
          application: c.application,
          tenant: c.tenant,
        })
          .setProtectedHeader({ alg: 'EdDSA', typ: 'mira-intent+jwt' })
          .setIssuer(c.application)
          .setAudience(c.mcp)
          .setSubject(who.actor)
          .setJti(secret())
          .setIssuedAt()
          .setExpirationTime(t.expires)
          .sign(await importPKCS8(c.signer, 'EdDSA'))
      }
      ensure(t.intent && t.expires! > seconds(), 409)
      headers['Mira-Intent-Ref'] = t.intent
      headers['Idempotency-Key'] = t.id
    }
    if (action === 'continue')
      headers['Mira-Interaction-Ref'] = [t.interactionId, t.round, t.stateRevision, secret()].join(':')
    const request = recover
      ? {
          name: 'get_outbound',
          arguments: { lookupBy: 'businessKey', businessKey: t.id, businessHash: digest(t) },
        }
      : { name: t.type, arguments: t.args }
    const msg = await rpc('tools/call', request, headers)
    if (msg.error?.code === -32042) {
      const i = elicitation.parse(msg.error.data).elicitations[0]
      ensure(i.url === new URL(c.mcp).origin + '/gateway/v1/interactions/' + i.elicitationId + '/start')
      t.interactionId = i.elicitationId
      t.link = i.url
      t.phase = 'waiting'
      return
    }
    if (
      msg.result?.isError === true &&
      z
        .object({ code: z.literal('target_authorization_unavailable') })
        .safeParse(msg.result.structuredContent).success
    )
      throw new Denied(503, 'target_authorization_unavailable')
    ensure(msg.result && !msg.result.isError, 403, 'business_unavailable')
    t.result = z.record(z.string(), z.unknown()).parse(msg.result.structuredContent)
    // A business-key lookup is a locator. Request any final receipt by
    // its original number, under a second independent read authorization.
    if (recover) {
      const location = z
        .strictObject({ operationId: id, status: id, revision: z.int().positive() })
        .parse(t.result)
      if (['done', 'denied', 'rejected', 'cancelled'].includes(location.status)) {
        const detail = await rpc('tools/call', {
          name: 'get_outbound',
          arguments: { operationId: location.operationId },
        })
        ensure(detail.result && !detail.result.isError, 403, 'receipt_unavailable')
        const fact = z.record(z.string(), z.unknown()).parse(detail.result.structuredContent)
        ensure(
          fact.operationId === location.operationId &&
            fact.status === location.status &&
            fact.revision === location.revision,
          409,
          'receipt_changed',
        )
        t.result = fact
      }
    }
    t.intent = undefined
    t.revision = Number(t.result.intentRevision ?? 0)
    t.phase = t.result.status === 'unknown' ? 'uncertain' : t.result.status === 'unsent' ? 'expired' : 'done'
  }
  return { tools, act, actor: who.actor, until: seconds() + token.expires_in - 1 }
}
