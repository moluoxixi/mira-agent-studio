import { stockBinding } from '../platform/db03-tool-samples.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { origin, random, basic } from './support.mjs'
import { backends, workspace } from './workbench.mjs'
import { lookup, approve } from './stack.mjs'
import { serveStockMcp } from '../../services/stock-mcp/src/main.ts'

for (const backend of backends)
  test(backend + ' AC30 受管远端 MCP 一次性回调，隔离凭据、原请求和库存结果', async (t) => {
    const remote = await origin(),
      resource = remote + '/mcp'
    const service = { id: 'erpTool', secret: random() },
      caller = { id: 'bridge', secret: random() },
      callbackKey = random()
    const { s, b, login, post, prepareCall, ok } = await workspace(t, backend, {
      tools: [stockBinding('stock_lookup')],
      identity(c) {
        c.clients.push(
          { ...service, inspect: [resource], scopes: [], name: '库存工具' },
          { ...caller, name: '受管调用', resource, scopes: ['mcp.read'], machine: true },
        )
        c.clients.find((x) => x.id === 'gateway').inspect.push(resource)
      },
      gateway: { remoteStock: { origin: remote, caller, service: service.id, callbackKey } },
    })
    const cfg = {
      issuer: s.issuer,
      tenant: s.cfg.tenant,
      origin: remote,
      gateway: s.g,
      caller: caller.id,
      service,
      callbackKey,
    }
    await assert.rejects(serveStockMcp({ ...cfg, origin: s.g }))
    const tool = await serveStockMcp(cfg)
    t.after(tool.close)
    const send = globalThis.fetch,
      used = new Set()
    const endpoint = s.g + '/gateway/v1/delegated/stock'
    const forward = (v, credential = basic(service.id, callbackKey)) =>
      send(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: credential },
        body: JSON.stringify(v),
      })
    let business,
      callbackCount = 0,
      attacks = 0,
      remoteCalls = 0,
      fail = false
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const href = String(url)
      if (href === resource && init.method === 'POST') {
        const header = new Headers(init.headers)
        used.add(header.get('authorization'))
        if (JSON.parse(init.body).method === 'tools/call') remoteCalls++
      }
      if (href === s.resource + '/stock') business = new Headers(init.headers).get('authorization')
      if (href !== endpoint) return send(url, init)
      callbackCount++
      const input = JSON.parse(init.body)
      assert.deepEqual(Object.keys(input).sort(), ['ref', 'sku'])
      const rejected = async (req, status) => {
        const r = await req
        await r.arrayBuffer()
        assert.equal(r.status, status)
        attacks++
      }
      await rejected(forward(input, [...used].at(-1)), 401)
      await rejected(forward({ ...input, sku: 'OAT-04' }), 403)
      await rejected(forward({ ...input, target: remote }), 400)
      if (fail) return Response.json({}, { status: 503 })
      const accepted = await send(url, init)
      const data = await accepted.json()
      assert.equal(accepted.status, 200)
      assert.ok(!JSON.stringify(data).includes('interaction'))
      assert.ok(!JSON.stringify(data).includes('/gateway/'))
      await rejected(forward(input), 409)
      return Response.json(data)
    })
    await b.go(await login())
    const draft = await prepareCall()
    assert.equal(remoteCalls, 0)
    const waiting = await ok('v1/enterprise/dispatch', draft)
    assert.equal(waiting.status, 'interaction_required')
    assert.equal(s.count('dispatch'), 0)
    await approve(b, s, waiting.url)
    const result = await post('v1/enterprise/continue', {
      id: waiting.id,
      requestId: random(),
      expectedRevision: waiting.revision,
    })
    assert.equal(result.data.result.available, 120)
    assert.equal(s.count('dispatch'), 1)
    assert.equal(remoteCalls, 2)
    assert.equal(callbackCount, 2)
    assert.equal(attacks, 8)
    assert.ok(business && !used.has(business))
    assert.ok(!JSON.stringify(result.data).includes(business.slice(7)))
    const direct = await send(s.resource + '/stock', {
      method: 'POST',
      headers: { authorization: [...used][0], 'content-type': 'application/json' },
      body: JSON.stringify(lookup),
    })
    assert.equal(direct.status, 401)
    await direct.arrayBuffer()
    const wrong = await send(resource, {
      method: 'POST',
      headers: { authorization: business, 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(wrong.status, 401)
    await wrong.arrayBuffer()
    fail = true
    const outage = await post('v1/enterprise/dispatch', await prepareCall())
    assert.ok(outage.status !== 200 || ['failed', 'unknown'].includes(outage.data.status))
    assert.equal(callbackCount, 3)
    assert.equal(s.count('dispatch'), 1)
  })

import { onboard, form, publishInput, proposal } from './onboarding.mjs'
test('T57 独立版本地址对外读使用独立凭据、共享应用额度，控制面可离线', async (t) => {
  const { ok, f, s, external, calls } = await onboard(t, { backend: 'hono', quota: 1 })
  const released = await ok('publishService', publishInput(await ok('verifyTools', form())))
  await f.stop()
  const { rpc, init } = await external()
  assert.equal(init.status, 200)
  const list = (await rpc('tools/list')).data.result.tools
  assert.deepEqual(
    list.map((t) => t.name),
    [proposal.name],
  )
  assert.equal(list[0].annotations.readOnlyHint, true)
  assert.equal(list[0].inputSchema.additionalProperties, false)
  assert.deepEqual(list[0].outputSchema.properties.rows.items.required, proposal.fields)
  const params = { name: proposal.name, arguments: { store: 'HZ01' } }
  const read = await rpc('tools/call', params)
  assert.deepEqual(read.data.result.structuredContent, { rows: [{ sku: 'MILK-01', available: 120 }] })
  assert.equal((await rpc('tools/call', params)).status, 429)
  assert.equal(calls.length, 2)
  const row = s.gdb.prepare('SELECT * FROM onboarding_reads').get()
  assert.equal(row.service_id, released.serviceId)
  assert.equal(row.version, released.version)
  assert.ok(row.received_ms >= row.sent_ms)
  assert.doesNotMatch(JSON.stringify(row), /HZ01|MILK|Bearer|private/)
})

test('T57 已核准服务停用外部机器读取后，原会话不再列出工具，内部绑定资格独立', async (t) => {
  const { ok, f, external, calls } = await onboard(t, { backend: 'hono' })
  const released = await ok('publishService', publishInput(await ok('verifyTools', form())))
  const { rpc, init } = await external()
  assert.equal(init.status, 200)
  assert.deepEqual(
    (await rpc('tools/list')).data.result.tools.map((tool) => tool.name),
    [proposal.name],
  )
  const path = '/api/v1/enterprise/'
  const status = await f.ok(path + 'status', {})
  status.rules.find((rule) => rule.mode === 'machine' && rule.action === 'stock.read').enabled = false
  const { pending } = await f.ok(path + 'policy', {
    op: 'propose',
    version: status.version,
    rules: status.rules,
    requestId: random(),
  })
  await f.ok(
    path + 'policy',
    {
      op: 'approve',
      version: pending.version,
      digest: pending.digest,
      requestId: random(),
    },
    'reviewer',
  )
  assert.equal((await rpc('tools/list')).status, 403)
  assert.equal((await rpc('tools/call', { name: proposal.name, arguments: { store: 'HZ01' } })).status, 403)
  const current = await ok('readResult', { serviceId: released.serviceId, version: released.version })
  assert.equal(current.canBind, true)
  assert.equal(current.canUse, true)
  assert.equal(calls.length, 1)
})
