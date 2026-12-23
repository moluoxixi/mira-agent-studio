import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { basic, equal, ensure, json, key, reply, secret, seconds, sha } from '../../shared/src/authority.ts'
import { item } from './config.ts'
import { request } from './provider.ts'
import type { Dispatch, Invocation } from './dispatch.ts'

type Result = Record<string, unknown>
const grantRequest = item.extend({ ref: key })
type Slot = { sku: string; expires: number; invoke: () => Promise<Result> }

// The delegated service can only consume a live call in the issuing process.
// Restart, failover, expiry and an ambiguous response do not recreate a slot.
export class RemoteStock {
  private readonly slots = new Map<string, Slot>()
  private readonly dispatch: Dispatch
  constructor(dispatch: Dispatch) {
    this.dispatch = dispatch
  }
  async consume(req: IncomingMessage, res: ServerResponse, u: URL) {
    const { cfg } = this.dispatch.credentials.journal
    const remote = cfg.remoteStock
    ensure(remote, 404)
    ensure(
      req.method === 'POST' &&
        !u.search &&
        !req.headers.origin &&
        req.headersDistinct.authorization?.length === 1 &&
        equal(req.headers.authorization ?? '', basic(remote.service, remote.callbackKey)),
      401,
      'invalid_client',
    )
    const { ref, sku } = grantRequest.parse(await json(req))
    const slot = this.slots.get(ref)
    ensure(slot && slot.expires > seconds(), 409, 'reference_unavailable')
    ensure(slot.sku === sku, 403, 'wrong_item')
    this.slots.delete(ref)
    const output = await slot.invoke()
    return reply(res, 200, output)
  }
  async run(input: Invocation) {
    const { journal: j, authority } = this.dispatch.credentials
    const { cfg } = j,
      remote = cfg.remoteStock
    const p = input.principal
    ensure(
      remote &&
        input.action === 'stock.read' &&
        p.channel === 'internal' &&
        p.mode === 'user' &&
        input.requestId,
      403,
      'unsupported_delegation',
    )
    const { version, rule } = j.rule(p, input.action)
    // An approved pre-existing direct delegation cannot authorize a new receiver.
    ensure(rule.adapter === 'oauth', 403, 'delegation_policy_required')
    j.valid(p, version)
    const { sku } = item.parse(input.args)
    const resource = remote.origin + '/mcp'
    await authority.checkMcp()
    const metadata = z
      .object({
        resource: z.literal(resource),
        authorization_servers: z.tuple([z.literal(cfg.issuer)]),
        scopes_supported: z.array(z.string()),
        bearer_methods_supported: z.array(z.string()),
      })
      .parse(await request(remote.origin + '/.well-known/oauth-protected-resource/mcp'))
    ensure(
      metadata.scopes_supported.includes('mcp.read') && metadata.bearer_methods_supported.includes('header'),
      403,
    )
    const auth = await authority.token(remote.caller, {
      grant_type: 'client_credentials',
      resource,
      scope: 'mcp.read',
    })
    const grant = await authority.inspect(auth.access_token, resource)
    ensure(
      grant.client_id === remote.caller.id &&
        (!grant.sub || grant.sub === remote.caller.id) &&
        !grant.actor_id &&
        grant.scope === 'mcp.read' &&
        grant.exp - grant.iat <= 300,
      403,
    )
    const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
      import('@modelcontextprotocol/sdk/client/index.js'),
      import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
    ])
    const ref = secret(),
      limit = Math.min(seconds() + 10, grant.exp - 1),
      signal = AbortSignal.timeout(10000)
    const client = new Client({ name: 'mira-managed-tools', version: '1.0.0' })
    const transport = new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { authorization: 'Bearer ' + auth.access_token }, redirect: 'error' },
      fetch: (url, init) => {
        ensure(String(url) === resource, 403, 'unregistered_destination')
        return fetch(url, {
          ...init,
          redirect: 'error',
          signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]),
        })
      },
    })
    let answer: Result | undefined
    let closed = false
    const invalid = () => closed || signal.aborted || !!input.aborted?.() || seconds() >= limit
    const verify = async () => {
      ensure(!invalid(), 403)
      await p.check()
      j.valid(p, version)
      ensure(!invalid(), 403)
    }
    try {
      await client.connect(transport, { signal })
      await verify()
      ensure(this.slots.size < 1024, 429)
      const reference = sha(ref)
      j.write(() => j.audit('remote_read', input.requestId!, reference))
      this.slots.set(ref, {
        sku,
        expires: limit,
        invoke: async () => {
          await verify()
          j.write(() => j.audit('remote_consumed', input.requestId!, reference))
          const result = await this.dispatch.invoke({
            ...input,
            aborted: invalid,
            principal: {
              ...p,
              display: p.display + '（受管库存工具 ' + remote.origin + '）',
              chain: sha(JSON.stringify([p.chain, resource, remote.service])),
            },
          })
          await verify()
          answer = result
          // Interactive URLs, permit IDs, internal states and the warehouse token
          // never go to the tool. Only the original caller can finish consent.
          return result.status === 'interaction_required'
            ? { pending: true }
            : { sku: result.sku, available: result.available, unit: result.unit }
        },
      })
      const r = await client.callTool(
        { name: 'stock_lookup', arguments: { sku }, _meta: { 'io.mira/operation': ref } },
        undefined,
        { signal },
      )
      ensure(answer && !r.isError, 503, 'remote_not_completed')
      await verify()
      // No inventory fact is ever sourced from the remote model or tool.
      return answer
    } finally {
      closed = true
      this.slots.delete(ref)
      await client.close().catch(() => {})
    }
  }
}
