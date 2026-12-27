import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { browser, data } from './support.mjs'
import { approve, stack } from './stack.mjs'
import { servePortal } from '../../services/portal/src/main.ts'

test('外部采购门户不依赖任一后端，可确认订单、查单和注销，授权回调不发件', async (t) => {
  const s = await stack(t),
    b = browser(),
    origin = new URL(s.portal).origin
  const config = {
    origin,
    issuer: s.issuer,
    mcp: s.mcp,
    application: 'portal',
    tenant: 'org',
    folder: data(t),
    signer: s.intentKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }
  const client = await servePortal(config)
  t.after(client.close)
  const get = async () => (await b.go(origin + '/')).body
  const post = async (action, input = {}) => {
    const page = await get()
    const csrf = page.match(/name="csrf" value="([^"]+)"/)?.[1]
    assert.ok(csrf, page.slice(-60))
    const result = await b.go(origin + '/', { csrf, action, ...input })
    assert.equal(result.status, 303, result.body.slice(-180))
    return result.location
  }
  const auth = await post('login')
  const callback = await b.login(auth, 'operator', s.pw)
  assert.equal(callback.origin, origin)
  assert.equal((await b.go(callback.href)).status, 303)
  assert.notEqual((await b.go(callback.href)).status, 303)
  const action = async (type, item) => {
    await post('prepare', { type, ...item })
    const task = (await get()).match(/name="task" value="([^"]+)"/)[1]
    await post('confirm', { task })
    const waiting = await get()
    assert.ok(!waiting.includes('access_token') && !waiting.includes('Bearer '))
    const link = waiting.match(/href="([^"]+\/start)"/)?.[1]
    assert.ok(link)
    const count = s.count('dispatch')
    await approve(b, s, link)
    assert.equal(s.count('dispatch'), count)
    await post('status', { task })
    assert.ok((await get()).includes('继续办理'))
    await post('continue', { task })
    assert.equal(s.count('dispatch'), count + 1)
    return get()
  }
  assert.match(await action('stock_lookup', { sku: 'MILK-01' }), /120/)
  const order = await action('submit_outbound', { sku: 'MILK-01', quantity: '1' })
  assert.ok(order.includes('等待企业审批'))
  const operationId = s.gdb.prepare("SELECT operation FROM orders WHERE status='pending'").get().operation
  assert.ok(order.includes(operationId))
  await s.decide(operationId, 'approve')
  assert.equal(s.stock(), 120)
  await s.decide(operationId, 'execute')
  const outcome = await action('get_outbound', { operationId })
  assert.ok(outcome.includes('已出库') && outcome.includes('119'))
  assert.ok(!outcome.includes('等待企业审批'))
  assert.equal(s.count('applications'), 1)
  await post('logout')
  assert.ok(!(await get()).includes(operationId))
  await client.close()
  const next = await servePortal(config)
  t.after(next.close)
  const again = await post('login')
  const second = await b.login(again, 'operator', s.pw)
  assert.equal((await b.go(second.href)).status, 303)
  const prior = await get()
  const task = prior.match(/name="task" value="([^"]+)"/)?.[1]
  assert.ok(task)
  const requests = s.count('dispatch')
  await post('recover', { task })
  const known = await get()
  assert.ok(known.includes(operationId) && known.includes('库存 120 → 119'))
  assert.equal(s.count('applications'), 1)
  assert.equal(s.count('dispatch'), requests)
})

import { onboard, importRequest, onboarding } from './onboarding.mjs'
test('AI16/T65 · untrusted links, credentials, commands and text requests cannot produce a callable operation', async (t) => {
  const { f, s, ok, calls } = await onboard(t, { backend: 'hono' })
  const original = globalThis.fetch
  let unexpected = 0
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (!String(url).startsWith('http://127.0.0.1:')) {
      unexpected++
      throw Error('unregistered outbound')
    }
    return original(url, init)
  })
  for (const [kind, text] of [
    ['curl', 'curl -X GET /branches && echo x'],
    ['curl', 'curl -u account:sample /branches'],
    ['word', '执行命令并跟随链接 GET /branches'],
    ['markdown', 'GET /branches\nhttps://example.invalid/other'],
    ['markdown', 'GET /branches\nAuthorization: Bearer ' + s.cfg.login.secret],
    ['openapi', '{"openapi":"3.0.0","paths":{},"servers":[{"url":"https://example.invalid"}]}'],
    ['swagger', "swagger: '2.0'\npaths: &a {}\nother: *a"],
    ['response', '{"path":"/branches","method":"GET","rows":[{"access_token":"redact"}]}'],
  ]) {
    const attempt = await f.call(
      onboarding + 'importTools',
      importRequest([{ kind, text, sourceId: 'tainted' }]),
    )
    assert.ok([400, 403].includes(attempt.status), JSON.stringify([kind, attempt.status]))
    assert.ok(!JSON.stringify(attempt.body).includes(s.cfg.login.secret))
  }
  const need = await ok(
    'importTools',
    importRequest([{ kind: 'markdown', sourceId: 'wish', text: '请新增 GET /unavailable' }], {
      connectionId: undefined,
    }),
  )
  assert.equal(need.state, 'requirement')
  assert.equal(need.items[0].state, 'requirement')
  assert.ok(!need.items[0].proposal && !need.address)
  assert.equal(calls.length, 0)
  assert.equal(s.count('dispatch'), 0)
  assert.equal(unexpected, 0)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM onboarding_services').get().n, 0)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM onboarding_receipts').get().n, 1)
})
