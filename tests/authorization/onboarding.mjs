import { createServer } from 'node:http'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { random, basic, browser, token, sha } from './support.mjs'
import { startEnterprise } from '../platform/db03-enterprise-fixture.mjs'
import { db03Fixture } from '../platform/db03-fixture.mjs'
import { allow } from '../platform/db03-journey.mjs'
import { readFileSync, writeFileSync } from 'node:fs'

/** @import { ProposedTool, ToolBusiness } from '@mira/contracts/mcp' */
export const onboarding = '/api/v1/onboarding/'
/** @satisfies {ProposedTool} */
export const proposal = {
  name: 'store_inventory_list',
  operation: 'locations',
  method: 'GET',
  path: '/branches',
  parameters: ['store'],
  fields: ['sku', 'available'],
  routeRevision: 3,
  sample: { store: 'HZ01' },
  effect: 'read',
}
/** @param {ProposedTool} [tool] */
export function form(tool = proposal) {
  return {
    requestId: random(),
    connectionId: 'chain',
    serviceId: 'branches',
    expectedRevision: 0,
    tools: [tool],
  }
}
export function publishInput(verified) {
  return {
    requestId: random(),
    verifiedRequestId: verified.requestId,
    expectedRevision: verified.expectedRevision,
    digest: verified.digest,
    selected: verified.tools.map((t) => t.name),
  }
}
async function server(t, handle) {
  const srv = createServer(
    (req, res) =>
      void handle(req, res).catch(() => {
        res.writeHead(503)
        res.end()
      }),
  )
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  t.after(() => {
    srv.closeAllConnections()
    srv.close()
  })
  const address = srv.address()
  assert.ok(address && typeof address !== 'string')
  return 'http://127.0.0.1:' + address.port
}
/**
 * @param {import('node:test').TestContext} t
 * @param {{
 *   cut?: boolean, backend?: 'java' | 'hono', oidc?: boolean, capabilities?: string[],
 *   setup?: (f: Awaited<ReturnType<typeof db03Fixture>>) => void | Promise<void>,
 *   observe?: (url: string, body: Record<string, unknown>) => boolean | void,
 *   quota?: number, second?: boolean, writes?: boolean, curator?: boolean,
 *   business?: boolean | ((id: string, terms: ToolBusiness) => ToolBusiness | undefined),
 *   stores?: (source: string, id: string) => string[]
 * }} [options]
 */
export async function onboard(
  t,
  {
    cut = false,
    backend,
    oidc = false,
    setup,
    capabilities = [],
    observe,
    quota,
    second = false,
    writes = false,
    business = false,
    curator = false,
    stores,
  } = {},
) {
  const f = await db03Fixture(t, { backend, capabilities: ['enterprise', 'onboarding', ...capabilities] })
  allow(f, 'admin', 'onboarding', 'readResult importTools verifyTools publishService retireService')
  allow(f, 'reader', 'onboarding', 'readResult')
  allow(f, 'reviewer', 'onboarding', 'readResult importTools verifyTools publishService retireService')
  if (writes) {
    for (const actor of ['admin', 'reviewer', 'reader']) {
      allow(f, actor, 'enterprise', 'review')
      allow(f, actor, 'onboarding', 'reviewOrder')
    }
  }
  await setup?.(f)
  const client = { id: 'chainReader', secret: random() }
  const inspect = { id: 'chainService', secret: random() }
  const alternative = { id: 'coastReader', secret: random() }
  const callers = ['chainKiosk', 'otherKiosk'].map((id) => ({ id, secret: random() }))
  const calls = []
  let wrong = false
  const base = await server(t, async (req, res) => {
    const target = new URL(req.url, base)
    assert.equal(req.method, 'GET')
    const coast = second && target.pathname === '/coast/branches'
    assert.ok(coast || ['/inventory/branches', '/inventory/fresh'].includes(target.pathname))
    const store = target.searchParams.get('store')
    assert.ok(store === 'HZ01' || store === 'NB02')
    const bearer = req.headers.authorization?.slice(7)
    const auth = await browser().go(
      s.issuer + '/token/introspection',
      { token: bearer },
      { authorization: basic(inspect.id, inspect.secret), origin: null },
    )
    assert.equal(auth.data?.active, true)
    assert.equal(auth.data.client_id, coast ? alternative.id : client.id)
    assert.equal(auth.data.aud, coast ? coastal : resource)
    assert.equal(auth.data.scope, 'stock.read')
    calls.push({ store, path: target.pathname })
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        rows: [
          {
            store: wrong ? 'foreign' : store,
            sku: 'MILK-01',
            available: store === 'HZ01' ? 120 : 64,
            lot: 'private',
          },
        ],
      }),
    )
  })
  const resource = base + '/inventory'
  const coastal = base + '/coast'
  const terms = {
    object: '库存',
    grain: '门店商品',
    vocabularyRevision: 1,
    ageSeconds: 0,
    count: 2,
    pageSize: 2,
    complete: true,
    costE8: 7,
    outputs: [
      { name: 'sku', unit: '编码', meaning: '商品编码' },
      { name: 'available', unit: '件', meaning: '可用量' },
    ],
  }
  const catalog = (id, path, source = 'chain') => ({
    id,
    path,
    title: '按门店列出可用库存',
    method: 'GET',
    revision: 3,
    ...(business && ['locations', 'fresh'].includes(id)
      ? { business: typeof business === 'function' ? business(id, structuredClone(terms)) : terms }
      : {}),
    evidence: 'signed-inventory-v3',
    adapter: 'json_rows',
    effect: 'read',
    action: 'stock.read',
    rowKey: 'store',
    parameters: [{ name: 'store', choices: stores?.(source, id) ?? ['HZ01', 'NB02'] }],
    output: [
      { name: 'store', type: 'string' },
      { name: 'sku', type: 'string' },
      { name: 'available', type: 'integer' },
    ],
    clients: [callers[0].id],
  })
  const s = await startEnterprise(t, f, {
    oidc,
    actions: ['app.enter', ...f.config.tenants[0].members[0].permissions],
    identity(cfg, { mcp }) {
      const address = new URL(mcp).origin + '/api/mcp/t/north/svc-branches/v1'
      cfg.clients.push(
        { ...client, name: '只读受托应用', machine: true, resource, scopes: ['stock.read'] },
        { ...inspect, name: '受信仓库', inspect: [resource], scopes: [] },
        ...callers.map((c) => ({
          ...c,
          name: '门店查库存',
          machine: true,
          resource: address,
          scopes: ['mcp.read'],
        })),
      )
      cfg.clients.find((c) => c.id === 'gateway').inspect.push(address, resource)
      if (second) {
        cfg.clients.push({
          ...alternative,
          name: '沿海仓库',
          machine: true,
          resource: coastal,
          scopes: ['stock.read'],
        })
        cfg.clients.find((c) => c.id === 'gateway').inspect.push(coastal)
        cfg.clients.find((c) => c.id === inspect.id).inspect.push(coastal)
      }
    },
    configure(cfg, { resource: stock }) {
      if (quota) cfg.quota = quota
      cfg.applications.push(
        ...callers.map((c) => ({
          id: c.id,
          actor: c.id,
          name: '门店工作屏',
          mode: 'machine',
          actions: ['stock.read'],
        })),
      )
      cfg.onboarding = [
        {
          id: 'chain',
          title: '青禾连锁门店',
          installation: 'workbench',
          space: 'sales',
          client,
          resource,
          expiresMs: Date.now() + 3600000,
          readers: ['admin', 'reader', ...(curator ? ['reviewer'] : [])],
          binders: ['admin'],
          users: ['admin'],
          operations: [
            catalog('locations', '/branches'),
            catalog('fresh', '/fresh'),
            { ...catalog('write', '/deduct'), action: 'stock.submit', effect: 'write', clients: [] },
            { ...catalog('opaque', '/proprietary'), adapter: 'unknown' },
          ],
        },
      ]
      if (writes)
        cfg.onboarding.push({
          id: 'outbound',
          resource: stock,
          title: '企业仓储',
          installation: 'workbench',
          space: 'sales',
          expiresMs: Date.now() + 3600000,
          readers: ['admin', 'reader', 'reviewer'],
          users: ['admin'],
          binders: ['admin'],
          operations: [
            {
              id: 'submit',
              path: '/submit',
              title: '查看库存',
              method: 'POST',
              revision: 8,
              evidence: 'audited-v8',
              adapter: 'stock_order',
              action: 'stock.submit',
              effect: 'write',
              clients: [],
              rowKey: 'sku',
              write: {
                reviews: 2,
                intent: true,
                enterprise: true,
                idempotency: 'operationId',
                lookup: 'stock.receipt',
                quantityLimit: 3,
                reviewers: ['reader', 'reviewer'],
              },
              parameters: [
                { name: 'sku', choices: ['MILK-01'] },
                { name: 'quantity', choices: ['1', '2', '3'] },
              ],
              output: [
                { name: 'operationId', type: 'string' },
                { name: 'status', type: 'string' },
                { name: 'revision', type: 'integer' },
                { name: 'intentRevision', type: 'integer' },
                { name: 'application', type: 'string' },
              ],
            },
          ],
        })
      if (second)
        cfg.onboarding.push({
          ...cfg.onboarding[0],
          id: 'coast',
          resource: coastal,
          title: '沿海分店',
          client: alternative,
          operations: [catalog('locations', '/branches', 'coast')],
        })
    },
  })
  if (cut || observe) {
    const proxy = await server(t, async (req, res) => {
      assert.ok(req.url.startsWith('/gateway/v1/'))
      const parts = []
      for await (const chunk of req) parts.push(chunk)
      const body = Buffer.concat(parts)
      const input = JSON.parse(body.toString('utf8'))
      const publishing = input.op === 'publishService'
      if (observe?.(req.url, input) === false) {
        res.writeHead(503)
        res.end()
        return
      }
      const answer = await fetch(s.g + req.url, {
        method: 'POST',
        body,
        headers: { authorization: req.headers.authorization, 'content-type': 'application/json' },
      })
      const bytes = await answer.arrayBuffer()
      if (cut && publishing && answer.ok) {
        cut = false
        res.destroy()
        return
      }
      res.writeHead(answer.status, { 'content-type': 'application/json' })
      res.end(Buffer.from(bytes))
    })
    const cfg = f.env.MIRA_DB03_GATEWAY_CONFIG
    writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(cfg, 'utf8')), gateway: proxy }))
  }
  await f.start()
  const external = async (index = 0) => {
    const client = callers[index]
    const address = s.g + '/api/mcp/t/north/svc-branches/v1'
    const grant = await token(
      s.issuer,
      { grant_type: 'client_credentials', scope: 'mcp.read', resource: address },
      client.id,
      client.secret,
    )
    assert.equal(grant.status, 200)
    const headers = {
      origin: null,
      authorization: 'Bearer ' + grant.data.access_token,
      accept: 'application/json, text/event-stream',
    }
    let n = 0
    const rpc = (method, params = {}, url = address) =>
      browser().go(url, { jsonrpc: '2.0', id: ++n, method, params }, headers, true)
    const init = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    })
    if (init.status === 200) {
      headers['mcp-session-id'] = init.headers.get('mcp-session-id')
      headers['mcp-protocol-version'] = '2025-11-25'
    }
    return { rpc, init, headers, address }
  }
  const ok = (op, ...rest) => f.ok(onboarding + op, ...rest)
  return {
    f,
    s,
    ok,
    external,
    calls,
    wrongRow() {
      wrong = true
    },
  }
}

export function bindingOf(service, name = service.tools[0].name) {
  const {
    toolVersion,
    definitionDigest,
    routeRevision,
    routeDigest,
    grantRevision,
    policy,
    fields,
    parameters,
    installation,
    evidence,
  } = service.tools.find((t) => t.name === name)
  return {
    installation,
    serviceId: service.serviceId,
    version: service.version,
    serviceDigest: service.digest,
    name,
    toolVersion,
    definitionDigest,
    routeRevision,
    routeDigest,
    grantRevision,
    policy,
    fields: fields.map((f) => f.name),
    parameters,
    purpose: '隔离核对',
    scope: 'sales',
    forbidden: [],
    required: [evidence],
  }
}

/** @satisfies {ProposedTool} */
const outboundProposal = {
  name: 'view_inventory',
  operation: 'submit',
  method: 'POST',
  path: '/submit',
  routeRevision: 8,
  parameters: ['sku', 'quantity'],
  fields: ['operationId', 'status', 'revision', 'intentRevision'],
  sample: { sku: 'MILK-01', quantity: '1' },
  effect: 'write',
}
export const outboundForm = (changes = {}) => ({
  ...form({ ...outboundProposal, ...changes }),
  serviceId: 'requests',
  connectionId: 'outbound',
})

export async function orderFlow(t, options = {}) {
  const session = await onboard(t, { writes: true, ...options })
  const { s, ok, f } = session
  const verified = await ok('verifyTools', outboundForm())
  assert.equal(verified.state, 'verified', JSON.stringify(verified.checks))
  const service = await ok('publishService', publishInput(verified))
  const order = {
    actor: 'admin',
    callId: random(),
    execution: random(),
    step: 'reviewed',
    occurrence: 1,
    registration: bindingOf(service),
    args: { sku: 'MILK-01', quantity: 1 },
    intentRef: random(),
    intentRevision: 0,
    intentExpires: Math.floor(Date.now() / 1000) + 240,
  }
  const install = s.cfg.installations[0]
  const vote = async (
    actor,
    expectedRevision,
    content = order,
    decision = 'approved',
    requestId = random(),
  ) => {
    const post = (op, input) =>
      browser().go(
        s.g + '/gateway/v1/onboarding',
        {
          tenant: 'north',
          space: 'sales',
          actor,
          session: sessionKey,
          identityEpoch: 1,
          membershipEpoch: 1,
          op,
          input,
        },
        { authorization: basic(install.id, install.secret), origin: null },
        true,
      )
    const preview = await post('readReview', content)
    if (preview.status !== 200) return { status: preview.status, body: preview.data }
    const result = await post('reviewOrder', {
      requestId,
      expectedRevision,
      decision,
      order: content,
      digest: preview.data.digest,
    })
    return { status: result.status, body: result.data }
  }
  const sessionKey = random()
  // This isolated verifier stands in for the issuer of a single dispatch permit.
  // The installation, tool service, IAM, consent and warehouse run independently.
  const tickets = new Map()
  const consumed = new Set()
  const send = globalThis.fetch
  let drop = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith(install.origin + '/api/gateway/dispatch-authorizations/')) {
      const input = JSON.parse(init.body)
      assert.equal(init.headers.authorization, basic(install.id, install.callbackSecret))
      const ticket = tickets.get(input.permitId)
      if (
        !ticket ||
        ticket !== input.requestHash ||
        input.actor !== order.actor ||
        input.callId !== order.callId
      )
        return new Response(null, { status: 403 })
      if (String(url).endsWith('/consume')) {
        assert.ok(!consumed.has(input.permitId))
        consumed.add(input.permitId)
      }
      return Response.json({ ...input, expiresAt: Date.now() + 4000 })
    }
    const response = await send(url, init)
    if (drop && url === s.resource + '/submit' && response.ok) {
      drop = false
      await response.arrayBuffer()
      throw Error('receiver response unavailable')
    }
    return response
  })
  const invoke = (changes = {}, path = 'invocations') => {
    const packet = {
      tenant: 'north',
      space: 'sales',
      session: sessionKey,
      ...order,
      mode: 'user',
      chain: order.execution,
      attempt: 1,
      action: 'stock.submit',
      tool: order.registration.name,
      permitId: random(),
      expiresAt: Math.floor(Date.now() / 1000) + 30,
      ...changes,
    }
    tickets.set(packet.permitId, sha(JSON.stringify(packet)))
    return browser().go(
      s.g + '/gateway/v1/' + path,
      packet,
      { authorization: basic(install.id, install.secret), origin: null },
      true,
    )
  }
  async function consent() {
    const wait = await invoke()
    assert.equal(wait.status, 200, JSON.stringify(wait.data))
    assert.equal(wait.data.status, 'interaction_required')
    await s.authorize(wait.data.url)
    const { interactionId, interactionRevision } = wait.data
    const row = s.gdb.prepare('SELECT revision FROM interactions WHERE id=?').get(interactionId)
    assert.ok(row)
    return {
      ref: { interactionId, interactionRevision, stateRevision: row.revision, command: random() },
      intentRevision: 1,
    }
  }
  return {
    ...session,
    service,
    order,
    vote,
    invoke,
    consent,
    consumed,
    drop() {
      drop = true
    },
  }
}

export function materials(service) {
  const rows = {
    type: 'object',
    properties: {
      rows: {
        type: 'array',
        items: { type: 'object', properties: { sku: { type: 'string' }, available: { type: 'integer' } } },
      },
    },
  }
  const operation = {
    parameters: [{ name: 'store', in: 'query' }],
    responses: { 200: { content: { 'application/json': { schema: rows } } } },
  }
  return [
    ...(service
      ? [{ kind: 'mcp', sourceId: 'registry', serviceId: service.serviceId, version: service.version }]
      : []),
    {
      kind: 'openapi',
      sourceId: 'spec',
      text: JSON.stringify({ openapi: '3.1.0', paths: { '/branches': { get: operation } } }),
    },
    {
      kind: 'swagger',
      sourceId: 'handbook',
      text: "swagger: '2.0'\npaths:\n  /branches:\n    get:\n      parameters: [{name: store, in: query}]",
    },
    { kind: 'word', sourceId: 'word', text: '门店清单\nGET /branches 参数：store 返回：sku,available' },
    {
      kind: 'markdown',
      sourceId: 'manual',
      text: '## 门店清单\n查阅方式\nGET /branches inputs: store outputs: sku,available',
    },
    { kind: 'curl', sourceId: 'shell', text: "curl -X GET '/branches?store=HZ01'" },
    {
      kind: 'response',
      sourceId: 'example',
      text: JSON.stringify({ method: 'GET', path: '/branches', rows: [{ sku: 'EXAMPLE', available: 0 }] }),
    },
  ]
}
export function importRequest(materials, changes = {}) {
  return {
    requestId: random(),
    connectionId: 'chain',
    serviceId: 'imported',
    expectedRevision: 0,
    materials,
    ...changes,
  }
}
export function reviewRequest(receipt, selected = receipt.items.filter((r) => r.state === 'ready')) {
  const { connectionId, serviceId, expectedRevision, digest, requestId } = receipt
  return {
    requestId: random(),
    connectionId,
    serviceId,
    expectedRevision,
    tools: selected.map((r) => r.proposal),
    imported: { requestId, digest, selected: selected.map((r) => r.digest) },
  }
}
