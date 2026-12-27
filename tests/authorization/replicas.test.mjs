import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { replica } from './replica.mjs'
import { approve, confirmed, lookup, portalClient, stack } from './stack.mjs'
import { random, data } from './support.mjs'

const continuation = (i) => ({ 'Mira-Interaction-Ref': [i.elicitationId, 1, 2, random()].join(':') })
test('AC72/82 两个独立网关进程争用同一交互、原单、业务凭据，企业只收到一笔写请求', async (t) => {
  const s = await stack(t, {
      gateway: { sharedVault: { path: join(data(t), 'shared.sqlite'), key: random() } },
    }),
    p = await portalClient(s)
  const second = await replica(t, s)
  const name = 'submit_outbound',
    args = { ...lookup, quantity: 1 },
    headers = await confirmed(s, args)
  const i = (await p.call(name, args, headers)).error.data.elicitations[0]
  await approve(p.b, s, i.url)
  const out = await Promise.all([
    p.call(name, args, { ...headers, ...continuation(i) }),
    second(p, name, args, { ...headers, ...continuation(i) }),
  ])
  assert.ok(out.find((r) => r.result?.structuredContent?.status === 'pending'))
  const count = (table) => s.gdb.prepare('SELECT count(*) AS n FROM ' + table).get().n
  assert.equal(count('dispatches'), 1)
  assert.equal(count('orders'), 1)
  assert.equal(count('intents'), 1)
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.count('applications'), 1)
  assert.equal(s.stock(), 120)
  const replay = await second(p, name, args, headers)
  assert.equal(replay.result.structuredContent.status, 'pending')
  assert.equal(s.count('dispatch'), 1)
})
test('AC76/80 错误交互号与新意图不得提前替换原意图或关闭正确授权', async (t) => {
  const s = await stack(t),
    p = await portalClient(s)
  const name = 'submit_outbound',
    args = { ...lookup, quantity: 1 },
    key = random(),
    headers = await confirmed(s, args, key)
  const i = (await p.call(name, args, headers)).error.data.elicitations[0]
  await approve(p.b, s, i.url)
  const wrong = await confirmed(s, args, key, 1)
  const fail = await p.call(name, args, { ...wrong, ...continuation({ elicitationId: random() }) })
  assert.equal(fail.result?.isError, true)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM intents').get().n, 1)
  assert.equal(s.gdb.prepare('SELECT state FROM interactions').get().state, 'ready')
  assert.equal(s.count('dispatch'), 0)
  assert.equal(
    (await p.call(name, args, { ...headers, ...continuation(i) })).result.structuredContent.status,
    'pending',
  )
  assert.equal(s.count('dispatch'), 1)
})

test('AC82 已提交发送意图但应答丢失，换实例按原号查询，不能再次发件', async (t) => {
  const { Journal } = await import('../../services/gateway/src/journal.ts')
  const { continueCall } = await import('./stack.mjs')
  const s = await stack(t),
    p = await portalClient(s),
    other = await replica(t, s)
  const args = { ...lookup, quantity: 1 },
    headers = await confirmed(s, args)
  const before = Journal.prototype.send
  let committed = 0
  t.mock.method(Journal.prototype, 'send', function (request) {
    before.call(this, request)
    committed++
    throw Error('lost commit acknowledgement')
  })
  await continueCall(s, p, 'submit_outbound', args, headers)
  assert.equal(committed, 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM dispatches').get().n, 1)
  assert.equal(s.count('dispatch'), 0)
  const known = await other(p, 'submit_outbound', args, headers)
  assert.equal(known.result.structuredContent.status, 'unknown')
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 1)
  assert.equal(s.count('dispatch'), 0)
  assert.equal(s.count('applications'), 0)
})

for (const shared of [false, true]) {
  test('AC53 网关旧快照、失联见证与已消费授权重放均拒绝，最新原单可查，共享保管=' + shared, async (t) => {
    const { copyFileSync } = await import('node:fs')
    const { serveGateway } = await import('../../services/gateway/src/main.ts')
    const folder = data(t),
      path = join(folder, 'vault.sqlite')
    const s = await stack(t, { gateway: shared ? { sharedVault: { path, key: random() } } : {} })
    const p = await portalClient(s)
    const args = { ...lookup, quantity: 1 },
      headers = await confirmed(s, args)
    const req = await p.call('submit_outbound', args, headers)
    const i = req.error.data.elicitations[0]
    await approve(p.b, s, i.url)
    const backup = data(t)
    copyFileSync(join(s.cfg.folder, 'gateway.sqlite'), join(backup, 'gateway.sqlite'))
    if (shared) copyFileSync(path, join(folder, 'old.sqlite'))
    const command = { ...headers, ...continuation(i) }
    const first = await p.call('submit_outbound', args, command)
    const op = first.result.structuredContent.operationId
    assert.equal(s.count('dispatch'), 1)
    await s.gateway.close()
    await assert.rejects(serveGateway({ ...s.cfg, folder: backup }), /recovery_required/)
    await assert.rejects(serveGateway({ ...s.cfg, guard: join(backup, 'missing') }), /recovery_required/)
    if (shared) copyFileSync(join(folder, 'old.sqlite'), path)
    const latest = await serveGateway(s.cfg)
    t.after(latest.close)
    for (const h of [command, { ...headers, ...continuation(i) }, headers]) {
      const replay = await p.call('submit_outbound', args, h)
      assert.ok(replay.result?.isError || replay.error || replay.result.structuredContent.operationId === op)
    }
    assert.equal((await p.call('submit_outbound', args, headers)).result.structuredContent.operationId, op)
    assert.equal(s.count('dispatch'), 1)
    assert.equal(s.count('applications'), 1)
    assert.equal(s.stock(), 120)
  })
}

test('AC133 同一读键跨副本只占用一次，异文冲突，重放仅读状态', async (t) => {
  const { toolRules } = await import('../../services/gateway/src/config.ts')
  const s = await stack(t, {
    configure(cfg) {
      cfg.tools = toolRules(cfg)
      cfg.tools.find((x) => x.mode === 'machine' && x.tool === 'stock_availability').enabled = true
    },
  })
  const p = await portalClient(s, true),
    other = await replica(t, s)
  const key = { 'Idempotency-Key': random() }
  const pair = await Promise.all([p.call('stock_lookup', lookup, key), other(p, 'stock_lookup', lookup, key)])
  assert.equal(pair.filter((r) => r.result?.structuredContent.available === 120).length, 1)
  assert.equal(s.count('dispatch'), 1)
  const again = (await other(p, 'stock_lookup', lookup, key)).result.structuredContent
  assert.deepEqual(again, { status: 'finished' })
  const changed = await p.call('stock_lookup', { sku: 'TEA-03' }, key)
  assert.equal(changed.result.structuredContent.code, 'business_conflict')
  assert.equal(
    (await other(p, 'stock_availability', lookup, key)).result.structuredContent.code,
    'business_conflict',
  )
  assert.equal(s.gdb.prepare('SELECT COUNT(*) n FROM calls').get().n, 1)
  assert.equal(s.gdb.prepare('SELECT COUNT(*) n FROM external_usage WHERE sent IS NOT NULL').get().n, 1)
  assert.equal(s.count('dispatch'), 1)
  assert.equal(
    (await p.call('stock_lookup', lookup, { 'Idempotency-Key': random() })).result.structuredContent
      .available,
    120,
  )
  assert.equal(s.count('dispatch'), 2)
})

test('MC42 两个独立应用的不同业务键争同一企业发生，只能有一笔首发', async (t) => {
  const { generateKeyPairSync } = await import('node:crypto')
  const { origin } = await import('./support.mjs')
  const redirect = (await origin()) + '/callback'
  const intent = generateKeyPairSync('ed25519')
  const s = await stack(t, {
    logins: ['second'],
    identity(cfg, { mcp }) {
      cfg.clients.push({
        id: 'second',
        name: '采购乙',
        redirect,
        resource: mcp,
        scopes: ['mcp.read', 'mcp.write'],
      })
    },
    configure(cfg) {
      cfg.applications.push({
        id: 'second',
        actor: 'second',
        name: '采购乙',
        mode: 'portal',
        redirect,
        intentKey: intent.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
        actions: ['stock.submit', 'stock.receipt'],
      })
    },
  })
  const another = {
    ...s,
    portal: redirect,
    client: 'second',
    application: 'second',
    intentKey: intent.privateKey,
  }
  const p = await portalClient(s),
    q = await portalClient(another, false, true, 'second')
  const item = { ...lookup, quantity: 1 },
    occurrence = random(),
    name = 'submit_outbound'
  const owners = [p, q],
    headers = await Promise.all(
      [s, another].map((c) => confirmed(c, item, random(), 0, 'stock.submit', random(), occurrence)),
    )
  const responses = await Promise.all(owners.map((client, i) => client.call(name, item, headers[i])))
  const winner = responses.findIndex((r) => r.error?.code === -32042)
  assert.ok(winner >= 0)
  assert.equal(responses[1 - winner].result.structuredContent.code, 'occurrence_conflict')
  const prompt = responses[winner].error.data.elicitations[0]
  await approve(owners[winner].b, s, prompt.url)
  const result = await owners[winner].call(name, item, { ...headers[winner], ...continuation(prompt) })
  assert.equal(result.result.structuredContent.status, 'pending')
  assert.equal(s.gdb.prepare('SELECT COUNT(*) n FROM orders').get().n, 1)
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.count('applications'), 1)
})
