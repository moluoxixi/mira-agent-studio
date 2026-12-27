import { backends } from '../platform/fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browser } from './support.mjs'
import { lookup, portalClient, stack } from './stack.mjs'
import { probe } from '../../services/gateway/src/capabilities.ts'

for (const fault of ['missing', 'plain', 'different'])
  test('AC61/62 普通登录可用，MCP 授权元数据不合格 ' + fault, async (t) => {
    const send = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const r = await send(url, init)
      if (!String(url).endsWith('/.well-known/oauth-authorization-server')) return r
      const md = await r.json()
      if (fault === 'missing') delete md.code_challenge_methods_supported
      if (fault === 'plain') md.code_challenge_methods_supported = ['plain']
      if (fault === 'different') md.token_endpoint = md.issuer + '/another'
      return Response.json(md)
    })
    const s = await stack(t)
    const checks = await probe(s.cfg)
    assert.equal(checks.login, true)
    assert.equal(checks.mcp, false)
    assert.equal(checks.warehouse, true)
    const b = browser()
    assert.equal(
      (await b.go(s.g + '/.well-known/oauth-protected-resource' + new URL(s.mcp).pathname)).status,
      503,
    )
    const entry = await b.go(s.mcp)
    assert.equal(entry.status, 503)
    assert.equal(entry.headers.get('www-authenticate'), null)
    assert.equal(s.count('dispatch'), 0)
  })
test('AC06/67 未向仓储登记代办证据时，不得请求下游授权或传递业务票', async (t) => {
  const s = await stack(t)
  const p = await portalClient(s)
  const send = globalThis.fetch
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === s.resource + '/capabilities') {
      const data = await (await send(url, init)).json()
      return Response.json({ ...data, applications: [] })
    }
    if (url === s.resource + '/stock') attempts++
    return send(url, init)
  })
  const response = await p.call('stock_lookup', lookup)
  assert.equal(response.result?.structuredContent?.code, 'target_unverified')
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM interactions').get().n, 0)
  assert.equal(attempts, 0)
  assert.equal(s.count('dispatch'), 0)
})

test('AC67 接收方缺少原应用证据时，写入不得先占原单', async (t) => {
  const { confirmed } = await import('./stack.mjs')
  const s = await stack(t),
    p = await portalClient(s)
  const send = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    return url === s.resource + '/capabilities' ? Response.json({ ...(await r.json()), applications: [] }) : r
  })
  const args = { ...lookup, quantity: 1 }
  const response = await p.call('submit_outbound', args, await confirmed(s, args))
  assert.equal(response.result?.structuredContent?.code, 'target_unverified')
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 0)
  assert.equal(s.count('dispatch'), 0)
})
test('AC78 只核对原单时不借用原应用投递资格，受限核对方缺失则停止', async (t) => {
  const { confirmed, continueCall } = await import('./stack.mjs')
  const { basic } = await import('./support.mjs')
  const s = await stack(t),
    p = await portalClient(s)
  const args = { ...lookup, quantity: 1 }
  const { result } = await continueCall(s, p, 'submit_outbound', args, await confirmed(s, args))
  const { operationId } = result.result.structuredContent
  await s.decide(operationId, 'approve')
  const send = globalThis.fetch
  let disabled = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    return url === s.resource + '/capabilities'
      ? Response.json({
          ...(await r.json()),
          applications: [],
          ...(disabled ? { reconciler: 'retired' } : {}),
        })
      : r
  })
  const check = () =>
    p.b.go(
      s.g + '/gateway/v1/operations/reconcile',
      { operationId },
      { origin: null, authorization: basic('reconcile', s.cfg.reconcileKey) },
      true,
    )
  assert.equal((await check()).status, 200)
  assert.equal(s.gdb.prepare('SELECT status FROM orders').get().status, 'approved')
  disabled = true
  assert.notEqual((await check()).status, 200)
  assert.equal(s.count('dispatch'), 2)
})

for (const backend of backends)
  test(backend + ' AC06 工作台可登录，未登记的仓储不签发、不建单，普通用户无策略权限', async (t) => {
    const { workspace } = await import('./workbench.mjs')
    const { random } = await import('./support.mjs')
    const { s, post, b, login } = await workspace(t, backend, {
      personActions: ['stock.read', 'stock.submit', 'platform.read'],
    })
    await b.go(await login())
    assert.equal((await post('start')).data.me.id, 'operator')
    assert.equal((await post('gateway-admin', { op: 'probe' })).status, 403)
    const send = globalThis.fetch
    let registered = false
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const r = await send(url, init)
      if (!registered && url === s.resource + '/capabilities')
        return Response.json({ ...(await r.json()), applications: ['portal'] })
      return r
    })
    const availability = async () => {
      const r = await post('business', { op: 'availability' })
      assert.equal(r.status, 200)
      return r.data
    }
    assert.deepEqual(await availability(), { state: 'target_unverified', actions: [] })
    const id = random()
    const prepared = await post('business', {
      op: 'prepare',
      id,
      action: 'stock.submit',
      args: { ...lookup, quantity: 1 },
    })
    assert.equal(prepared.status, 200)
    assert.notEqual(
      (await post('business', { op: 'confirm', id, revision: prepared.data.revision })).status,
      200,
    )
    assert.equal(s.count('dispatch'), 0)
    for (const table of ['orders', 'interactions', 'calls'])
      assert.equal(s.gdb.prepare('SELECT count(*) n FROM ' + table).get().n, 0)
    registered = true
    const active = await availability()
    assert.equal(active.state, 'ready')
    assert.deepEqual(active.actions.sort(), ['stock.read', 'stock.submit'])
    assert.equal(s.count('dispatch'), 0)
  })
