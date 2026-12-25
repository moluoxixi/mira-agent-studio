import { backends } from '../platform/fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { origin, random, basic } from './support.mjs'
import { workspace } from './workbench.mjs'
import { lookup, approve } from './stack.mjs'
import { serveStockMcp } from '../../services/stock-mcp/src/main.ts'

for (const backend of backends)
  test(backend + ' AC30 受管远端 MCP 一次性回调，隔离凭据、原请求和库存结果', async (t) => {
    const remote = await origin(),
      resource = remote + '/mcp'
    const service = { id: 'erpTool', secret: random() },
      caller = { id: 'bridge', secret: random() },
      callbackKey = random()
    const { s, b, login, post } = await workspace(t, backend, {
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
      tenant: 'org',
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
    const action = 'stock.read',
      id = random()
    const job = (op, data = {}) => post('business', { op, id, ...data })
    const draft = await job('prepare', { action, args: lookup })
    assert.equal(remoteCalls, 0)
    const waiting = await job('confirm', { revision: draft.data.revision })
    assert.equal(waiting.data.state, 'waiting')
    assert.equal(s.count('dispatch'), 0)
    await approve(b, s, waiting.data.url)
    const ready = await job('status')
    const result = await job('continue', { revision: ready.data.revision })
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
    const other = random()
    const pending = await job('prepare', { id: other, action, args: lookup })
    assert.notEqual((await job('confirm', { id: other, revision: pending.data.revision })).status, 200)
    assert.equal(callbackCount, 3)
    assert.equal(s.count('dispatch'), 1)
  })
