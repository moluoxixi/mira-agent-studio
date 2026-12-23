import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stack, portalClient, lookup, continueCall } from './stack.mjs'
import { browser } from './support.mjs'

test('外部 MCP 独立发现、受众、URL 同意、明确继续、热读和纯机器授权', async (t) => {
  const s = await stack(t)
  const challenge = await browser().go(s.mcp)
  assert.equal(challenge.status, 401)
  assert.ok(
    challenge.headers.get('www-authenticate').includes(s.g + '/.well-known/oauth-protected-resource/mcp'),
  )
  const metadata = (await browser().go(s.g + '/.well-known/oauth-protected-resource/mcp')).data
  assert.equal(metadata.resource, s.mcp)
  assert.deepEqual(metadata.authorization_servers, [s.issuer])
  const p = await portalClient(s)
  const tools = (await p.rpc('tools/list')).data.result.tools
  assert.ok(tools.some((t) => t.name === 'submit_outbound'))
  assert.equal((await p.rpc('ping', {}, { authorization: 'Bearer invalid' })).status, 401)
  assert.equal(
    (await p.call('stock_lookup', { ...lookup, url: 'https://example.invalid' })).error.code,
    -32602,
  )
  const first = await p.call('stock_lookup', lookup)
  assert.equal(first.error.code, -32042)
  assert.equal(s.count('dispatch'), 0)
  const { result, continued } = await continueCall(s, p, 'stock_lookup', lookup, {}, first)
  assert.equal(result.result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 1)
  await p.call('stock_lookup', lookup, continued)
  assert.equal(s.count('dispatch'), 1)
  assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 2)
  const d = await portalClient(s, true)
  assert.equal(
    (await d.rpc('tools/list')).data.result.tools.some((x) => x.name === 'submit_outbound'),
    false,
  )
  assert.equal((await d.call('stock_lookup', lookup)).result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 3)
  assert.equal(s.count('applications'), 0)
})

import { confirmed, hash, approve } from './stack.mjs'
test('外部代办申请、审批、执行与回执，原键找回不增单、每单实际凭据独占', async (t) => {
  const s = await stack(t),
    p = await portalClient(s)
  const item = { ...lookup, quantity: 1 }
  const headers = await confirmed(s, item)
  assert.equal((await p.call('submit_outbound', { ...item, quantity: 2 }, headers)).result.isError, true)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 0)
  const first = await p.call('submit_outbound', item, headers)
  assert.equal(s.count('applications'), 0)
  const { result } = await continueCall(s, p, 'submit_outbound', item, headers, first)
  const operation = result.result.structuredContent
  assert.equal(operation.status, 'pending')
  assert.equal(s.stock(), 120)
  assert.equal(
    (await p.call('submit_outbound', item, headers)).result.structuredContent.operationId,
    operation.operationId,
  )
  assert.equal(s.count('dispatch'), 1)
  const recovered = await p.call('get_outbound', {
    lookupBy: 'businessKey',
    businessKey: headers['Idempotency-Key'],
    businessHash: hash('stock.submit', item),
  })
  assert.equal(recovered.result.structuredContent.operationId, operation.operationId)
  assert.equal(s.count('dispatch'), 1)
  assert.equal((await s.decide(operation.operationId, 'approve')).status, 'approved')
  assert.equal(s.stock(), 120)
  assert.equal((await s.decide(operation.operationId, 'execute')).status, 'done')
  assert.equal(s.stock(), 119)
  const ref = { operationId: operation.operationId }
  const read = await continueCall(s, p, 'get_outbound', ref)
  assert.equal(read.result.result.structuredContent.after, 119)
  assert.equal((await p.call('get_outbound', ref)).result.structuredContent.status, 'done')
  assert.equal(s.count('dispatch'), 2)
  const next = await continueCall(s, p, 'submit_outbound', item, await confirmed(s, item))
  assert.notEqual(next.result.result.structuredContent.operationId, operation.operationId)
  assert.equal(s.count('applications'), 2)
  assert.equal(
    s.wdb.prepare("SELECT count(DISTINCT credential) n FROM dispatch WHERE action='submit'").get().n,
    2,
  )
  const cancel = { original: next.result.result.structuredContent.operationId }
  const cancelled = await continueCall(
    s,
    p,
    'cancel_outbound',
    cancel,
    await confirmed(s, cancel, undefined, 0, 'stock.cancel'),
  )
  assert.equal(cancelled.result.result.structuredContent.status, 'cancelled')
  assert.equal(s.stock(), 119)
})
test('无 URL 能力、交叉改参、撤权和回调重放均不额外发送', async (t) => {
  const s = await stack(t)
  const unsupported = await portalClient(s, false, false)
  assert.equal(
    (await unsupported.call('stock_lookup', lookup)).result.structuredContent.code,
    'user_authorization_required',
  )
  const p = await portalClient(s)
  const requests = await Promise.all([
    p.call('stock_lookup', lookup),
    p.call('stock_lookup', { sku: 'OAT-04' }),
  ])
  const [a, b] = requests.map((x) => x.error.data.elicitations[0])
  const headers = (x) => ({ 'Mira-Interaction-Ref': x.elicitationId + ':1:2:command_' + x.elicitationId })
  await approve(p.b, s, b.url)
  await approve(p.b, s, a.url)
  assert.equal(s.count('dispatch'), 0)
  assert.equal((await p.call('stock_lookup', lookup, headers(b))).result.isError, true)
  assert.equal((await p.call('stock_lookup', lookup, headers(a))).result.structuredContent.available, 120)
  assert.equal(
    (await p.call('stock_lookup', { sku: 'OAT-04' }, headers(b))).result.structuredContent.available,
    8,
  )
  assert.equal(s.count('dispatch'), 2)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 0)
  const admin = browser()
  const change = async (input) => {
    const csrf = (await admin.go(s.issuer + '/admin')).body.match(/name="csrf" value="([^"]+)"/)[1]
    assert.equal((await admin.go(s.issuer + '/admin', { csrf, ...input })).status, 303)
  }
  await change({ action: 'login', account: 'owner', password: s.iamAdmin })
  await change({ action: 'revoke', subject: 'operator', client: 'portal' })
  assert.equal((await p.rpc('ping')).status, 401)
  assert.equal(s.count('dispatch'), 2)
})
