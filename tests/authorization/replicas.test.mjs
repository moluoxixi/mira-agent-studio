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
