import { backends } from '../platform/fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stack, lookup, portalClient, continueCall, confirmed } from './stack.mjs'
import { workspace } from './workbench.mjs'
import { browser, random } from './support.mjs'
import { serveGateway } from '../../services/gateway/src/main.ts'

test('AC26/32/58 两家企业同名用户、同一商品与业务键，登录票、会话、原单和库存全部隔离', async (t) => {
  const a = await stack(t, { tenant: 'shopA' })
  const b = await stack(t, { tenant: 'shopB' })
  const p = await portalClient(a)
  const q = await portalClient(b)
  const key = random()
  const item = { ...lookup, quantity: 1 }
  const send = async (s, user) => {
    const result = await continueCall(s, user, 'submit_outbound', item, await confirmed(s, item, key))
    return result.result.result.structuredContent
  }
  const init = await send(a, p)
  await a.decide(init.operationId, 'approve')
  await a.decide(init.operationId, 'execute')
  assert.equal(a.stock(), 119)
  assert.equal(b.stock(), 120)
  assert.equal((await q.rpc('ping', {}, { authorization: p.auth.authorization })).status, 401)
  assert.equal((await q.rpc('ping', {}, { 'mcp-session-id': p.auth['mcp-session-id'] })).status, 404)
  const wrong = await q.call('get_outbound', { operationId: init.operationId })
  assert.ok(wrong.error || wrong.result?.isError)
  assert.ok(!JSON.stringify(wrong).includes(init.application))
  assert.equal(b.count('dispatch'), 0)
  assert.equal(b.count('applications'), 0)
  const own = await send(b, q)
  assert.notEqual(own.operationId, init.operationId)
  for (const s of [a, b]) {
    assert.equal(s.count('dispatch'), 1)
    assert.equal(s.count('applications'), 1)
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 1)
  }
  assert.equal(b.stock(), 120)
})

test('AC26 每次 MCP 请求重新验票，错租户、用途、时钟和过时协议分开处理', async (t) => {
  const s = await stack(t)
  const p = await portalClient(s)
  const send = globalThis.fetch
  let patch = {}
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    if (url === s.issuer + '/token/introspection') return Response.json({ ...(await r.json()), ...patch })
    return r
  })
  const request = (headers) => p.rpc('tools/call', { name: 'stock_lookup', arguments: lookup }, headers)
  assert.equal((await request({ authorization: '' })).status, 401)
  for (const bad of [
    { aud: s.resource },
    { client_id: 'unknown' },
    { tenant: 'other' },
    { exp: 1 },
    { iss: s.g },
    { active: false },
  ]) {
    patch = bad
    const r = await request({})
    assert.equal(r.status, 401)
    assert.match(r.headers.get('www-authenticate') ?? '', /invalid_token/)
  }
  patch = { scope: 'other' }
  assert.equal((await request({})).status, 403)
  patch = {}
  assert.equal((await request({ 'mcp-protocol-version': '2024-11-05' })).status, 400)
  for (const table of ['interactions', 'dispatches', 'calls', 'orders'])
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM ' + table).get().n, 0)
  assert.equal(s.count('dispatch'), 0)
  assert.equal((await p.rpc('ping')).status, 200)
})

for (const backend of backends) {
  test(backend + ' · AC55/56 网关离线两端均关闭业务入口，原工作台正常，重新上线不自动补发', async (t) => {
    const { s, b, base, post, login } = await workspace(t, backend)
    assert.equal((await b.go(await login())).status, 303)
    const id = random()
    assert.equal(
      (await post('business', { op: 'prepare', action: 'stock.read', id, args: lookup })).status,
      200,
    )
    assert.equal((await post('gateway-admin', { op: 'probe' })).data.checks.warehouse, true)
    await s.gateway.close()
    assert.equal((await post('start')).data.me.id, 'operator')
    assert.equal((await browser().go(base + '/')).status, 200)
    for (const [api, args] of [
      ['business', { op: 'availability' }],
      ['gateway-admin', { op: 'probe' }],
    ]) {
      const r = await post(api, args)
      assert.equal(r.status, 503, JSON.stringify([api, r.status, r.data?.code]))
      assert.ok(!r.data?.actions?.length)
    }
    const r = await post('business', { op: 'confirm', id, revision: 1 })
    assert.ok(r.status !== 200 || ['unknown', 'failed'].includes(r.data.state))
    assert.equal(s.count('dispatch'), 0)
    const next = await serveGateway(s.cfg)
    t.after(next.close)
    assert.equal((await post('business', { op: 'availability' })).data.state, 'ready')
    assert.equal(s.count('dispatch'), 0)
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM interactions').get().n, 0)
    assert.equal((await post('logout')).status, 200)
  })
}
