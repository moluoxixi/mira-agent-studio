import { stockBinding } from '../platform/db03-tool-samples.mjs'
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stack, lookup, portalClient, continueCall, confirmed } from './stack.mjs'
import { backends, workspace } from './workbench.mjs'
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
    const { s, b, f, base, post, login, prepareCall } = await workspace(t, backend, {
      tools: [stockBinding('stock_lookup')],
    })
    cpSync('apps/web/dist/index.html', join(f.dir, 'apps/web/dist/index.html'))
    assert.equal((await b.go(await login())).status, 303)
    const draft = await prepareCall()
    assert.equal(
      (await post('v1/enterprise/policy', { op: 'probe', requestId: random() })).data.checks.warehouse,
      true,
    )
    await s.gateway.close()
    assert.equal((await post('v1/session')).data.actor, 'operator')
    assert.equal((await browser().go(base + '/')).status, 200)
    for (const [api, args] of [
      ['v1/enterprise/catalog', {}],
      ['v1/enterprise/policy', { op: 'probe', requestId: random() }],
    ]) {
      const r = await post(api, args)
      assert.equal(r.status, 503, JSON.stringify([api, r.status, r.data?.code]))
      assert.ok(!r.data?.actions?.length)
    }
    const r = await post('v1/enterprise/dispatch', draft)
    assert.ok(r.status !== 200 || ['unknown', 'failed'].includes(r.data.status))
    assert.equal(s.count('dispatch'), 0)
    const next = await serveGateway(s.cfg)
    t.after(next.close)
    assert.equal((await post('v1/enterprise/catalog')).data.state, 'ready')
    assert.equal(s.count('dispatch'), 0)
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM interactions').get().n, 0)
    assert.equal((await post('logout')).status, 200)
  })
}

import { approvedOrder } from '../platform/db03-tool-samples.mjs'
for (const backend of backends)
  test(
    backend + ' AI10/T59 | registered order stays bound to its signed call, reviews and current grant',
    async (t) => {
      const { f, s, dispatch, vote, callId, tool, observed } = await approvedOrder(t, backend)
      const path = '/api/v1/onboarding/'
      await f.reject(403, 'FORBIDDEN', path + 'readResult', { callId })
      const review = await f.ok(path + 'readResult', { callId }, 'reader')
      const input = {
        requestId: 'bad',
        callId,
        digest: review.digest,
        decision: 'approved',
        expectedRevision: 0,
      }
      await f.reject(
        400,
        'INVALID_REQUEST',
        path + 'reviewOrder',
        { ...input, order: { args: { quantity: 2 } } },
        'reader',
      )
      assert.equal((await f.call(path + 'reviewOrder', { ...input, digest: random() }, 'reader')).status, 409)
      assert.equal((await vote('reader')).answer.status, 200)
      assert.equal((await dispatch()).status, 403)
      assert.equal((await vote('reviewer')).answer.status, 200)
      assert.equal(s.count('dispatch'), 0)
      const submitted = await dispatch()
      assert.equal(submitted.body.status, 'interaction_required', JSON.stringify(submitted))
      // The observer only records signed server traffic. Interact with the gateway's own browser origin.
      await s.authorize(s.g + new URL(submitted.body.url).pathname)
      const confirmed = await f.ok('/api/v1/enterprise/continue', {
        requestId: 'continue',
        id: callId,
        expectedRevision: submitted.body.revision,
      })
      assert.equal(confirmed.status, 'enterprise_pending')
      assert.ok(!JSON.stringify(confirmed).includes('application'))
      assert.equal(s.count('dispatch'), 1)
      const reads = observed.filter((o) => o.path.endsWith('/invocations'))
      assert.equal(reads.length, 2)
      for (const call of reads) assert.deepEqual(call.registration, tool)
      assert.equal(
        (await f.ok('/api/v1/enterprise/receipt', { id: callId })).operationId,
        confirmed.operationId,
      )
      assert.equal(s.count('dispatch'), 1)
    },
  )
