import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { stack, portalClient, lookup, approve, confirmed, startConsent } from './stack.mjs'
import { random, data, eventually } from './support.mjs'
import { serveGateway } from '../../services/gateway/src/main.ts'
import { FirstUse } from '../../services/gateway/src/first-use.ts'
import { installJournal } from '../../services/gateway/src/schema.ts'
const ask = async (p, sku = 'MILK-01') => (await p.call('stock_lookup', { sku })).error.data.elicitations[0]
const status = async (p, i) =>
  (await p.rpc('mira/interactions/status', { interactionId: i.elicitationId })).data
const ref = (i, round = 1, revision = 2) => ({
  'Mira-Interaction-Ref': [i.elicitationId, round, revision, random()].join(':'),
})
test('AC73 两笔无键读的状态、取消、身份隔离、修订与重放', async (t) => {
  const s = await stack(t),
    p = await portalClient(s),
    other = await portalClient(s)
  const a = await ask(p),
    b = await ask(p, 'OAT-04')
  const pending = (await status(p, a)).result
  assert.equal(pending.status, 'waiting')
  assert.ok(!(await status(other, a)).result)
  const cancel = {
    interactionId: a.elicitationId,
    interactionRevision: 1,
    stateRevision: 1,
    command: random(),
  }
  const stop = async (p, c) => (await p.rpc('mira/interactions/cancel', c)).data
  assert.ok(!(await stop(other, cancel)).result)
  assert.ok(!(await stop(p, { ...cancel, stateRevision: 2 })).result)
  assert.equal((await stop(p, cancel)).result.status, 'cancelled')
  assert.equal((await stop(p, cancel)).result.status, 'cancelled')
  assert.equal((await p.b.go(a.url)).status, 409)
  await approve(p.b, s, b.url)
  const ready = (await status(p, b)).result
  assert.equal(ready.status, 'ready')
  assert.equal(ready.stateRevision, 2)
  assert.equal((await p.call('stock_lookup', { sku: 'OAT-04' }, ref(b, 1, 1))).result.isError, true)
  assert.equal(
    (await p.call('stock_lookup', { sku: 'OAT-04' }, ref(b))).result.structuredContent.available,
    8,
  )
  assert.equal(s.count('dispatch'), 1)
})
for (const shared of [false, true])
  test('AC72 领用前重启，首用材料共享=' + shared, async (t) => {
    const gateway = shared ? { sharedVault: { path: join(data(t), 'vault.sqlite'), key: random() } } : {}
    const s = await stack(t, { gateway }),
      p = await portalClient(s)
    const i = await ask(p)
    await approve(p.b, s, i.url)
    await s.gateway.close()
    const next = await serveGateway(s.cfg)
    t.after(next.close)
    const responses = await Promise.all([
      p.call('stock_lookup', lookup, ref(i)),
      p.call('stock_lookup', lookup, ref(i)),
    ])
    if (!shared) {
      const retry = responses.find((x) => x.error?.code === -32042)?.error.data.elicitations[0]
      assert.ok(retry)
      const pending = (await status(p, retry)).result
      assert.equal(pending.interactionRevision, 2)
      assert.equal(s.count('dispatch'), 0)
      await approve(p.b, s, retry.url)
      assert.equal((await p.call('stock_lookup', lookup, ref(retry))).result.isError, true)
      assert.equal(
        (await p.call('stock_lookup', lookup, ref(retry, 2))).result.structuredContent.available,
        120,
      )
    }
    assert.equal(s.count('dispatch'), 1)
    assert.equal(s.gdb.prepare("SELECT count(*) n FROM audit WHERE kind='issued'").get().n, shared ? 1 : 2)
  })
test('AC80 过期确认更新仍使用原号，旧意图和同修订竞争不能再占用', async (t) => {
  const s = await stack(t),
    p = await portalClient(s),
    args = { ...lookup, quantity: 1 }
  const key = random()
  const headers = await confirmed(s, args, key)
  const i = (await p.call('submit_outbound', args, headers)).error.data.elicitations[0]
  const db = new DatabaseSync(join(s.cfg.folder, 'gateway.sqlite'))
  t.after(() => db.close())
  db.exec('UPDATE intents SET expires=1')
  const old = await status(p, i)
  assert.equal(old.result.intentRevision, 1)
  const proofs = await Promise.all([confirmed(s, args, key, 1), confirmed(s, args, key, 1)])
  const candidates = await Promise.all(proofs.map((h) => p.call('submit_outbound', args, h)))
  const winner = candidates.findIndex((r) => r.error?.code === -32042)
  assert.ok(winner >= 0)
  assert.equal(candidates.filter((r) => r.error?.code === -32042).length, 1)
  assert.equal((await p.b.go(i.url)).status, 409)
  assert.equal((await p.call('submit_outbound', args, headers)).result.isError, true)
  const next = candidates[winner].error.data.elicitations[0]
  await approve(p.b, s, next.url)
  const response = await p.call('submit_outbound', args, { ...proofs[winner], ...ref(next) })
  assert.equal(response.result.structuredContent.operationId, old.result.operationId)
  assert.equal(s.count('applications'), 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM intents').get().n, 2)
})

test('AC80 重启和清普通审计不释放原确认号，缺旧修订时禁止签发新的提交', async (t) => {
  const s = await stack(t),
    p = await portalClient(s)
  const args = { ...lookup, quantity: 1 },
    key = random(),
    name = 'submit_outbound',
    jti = random()
  const first = await confirmed(s, args, key, 0, 'stock.submit', jti)
  assert.equal((await p.call(name, args, first)).error.code, -32042)
  await s.gateway.close()
  const db = new DatabaseSync(join(s.cfg.folder, 'gateway.sqlite'))
  t.after(() => db.close())
  db.exec('DELETE FROM audit; UPDATE intents SET expires=1')
  const second = await serveGateway(s.cfg)
  t.after(second.close)
  const reused = await confirmed(s, args, random(), 0, 'stock.submit', jti)
  assert.equal((await p.call(name, args, reused)).result.structuredContent.code, 'intent_replay')
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n, 1)
  const renew = await confirmed(s, args, key, 1)
  const request = (await p.call(name, args, renew)).error.data.elicitations[0]
  await approve(p.b, s, request.url)
  db.exec('DELETE FROM intents WHERE revision=1')
  assert.equal(
    (await p.call(name, args, { ...renew, ...ref(request) })).result.structuredContent.code,
    'intent_history_gap',
  )
  assert.equal(
    (await p.call(name, args, await confirmed(s, args, key, 2))).result.structuredContent.code,
    'intent_history_gap',
  )
  assert.equal(s.count('dispatch'), 0)
  assert.equal(s.count('applications'), 0)
})

test('AC73 两次并行读反序授权，用交互号和原参数独立继续，重放不重复计量', async (t) => {
  const s = await stack(t),
    p = await portalClient(s)
  const [milk, oat] = await Promise.all([ask(p), ask(p, 'OAT-04')])
  assert.notEqual(milk.elicitationId, oat.elicitationId)
  await approve(p.b, s, oat.url)
  await approve(p.b, s, milk.url)
  const read = (sku, i) => p.call('stock_lookup', { sku }, ref(i))
  assert.equal((await read('MILK-01', oat)).result.isError, true)
  assert.equal((await read('OAT-04', milk)).result.isError, true)
  assert.equal((await status(p, milk)).result.status, 'ready')
  assert.equal((await status(p, oat)).result.status, 'ready')
  assert.equal(s.count('dispatch'), 0)
  const [a, b] = await Promise.all([read('OAT-04', oat), read('MILK-01', milk)])
  assert.equal(a.result.structuredContent.available, 8)
  assert.equal(b.result.structuredContent.available, 120)
  assert.equal((await read('OAT-04', oat)).result.isError, true)
  assert.equal(s.count('dispatch'), 2)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM calls').get().n, 2)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 0)
})
test('AC72 领取首用凭据后响应丢失，旧轮不可重复领取，重新同意才可发送', async (t) => {
  const s = await stack(t, {
    gateway: { sharedVault: { path: join(data(t), 'vault.sqlite'), key: random() } },
  })
  const p = await portalClient(s),
    i = await ask(p)
  await approve(p.b, s, i.url)
  const { Credentials } = await import('../../services/gateway/src/credentials.ts')
  const original = Credentials.prototype.resolve
  let lost = false
  t.mock.method(Credentials.prototype, 'resolve', async function (...args) {
    const ticket = await original.apply(this, args)
    if (ticket?.source === 'first' && !lost) {
      lost = true
      this.clear()
      throw Error('lost first use')
    }
    return ticket
  })
  await p.call('stock_lookup', lookup, ref(i))
  assert.ok(lost)
  await s.gateway.close()
  const second = await serveGateway(s.cfg)
  t.after(second.close)
  assert.equal((await p.call('stock_lookup', lookup, ref(i))).result.isError, true)
  assert.equal(s.count('dispatch'), 0)
  assert.equal(s.gdb.prepare('SELECT state FROM interactions').get().state, 'consumed')
  const next = await ask(p)
  await approve(p.b, s, next.url)
  assert.equal((await p.call('stock_lookup', lookup, ref(next))).result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 1)
})

test('AC40/76 重确认时清除被替代意图的待领写票，迟到取消和旧继续均不干扰新轮', async (t) => {
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, { gateway: { sharedVault: { path, key: random() } } })
  const p = await portalClient(s)
  const args = { ...lookup, quantity: 1 },
    key = random(),
    tool = 'submit_outbound'
  const vault = new DatabaseSync(path, { readOnly: true }),
    db = new DatabaseSync(join(s.cfg.folder, 'gateway.sqlite'))
  t.after(() => {
    vault.close()
    db.close()
  })
  const pending = () =>
    vault
      .prepare('SELECT id FROM pending ORDER BY rowid')
      .all()
      .map((x) => x.id)
  const first = await confirmed(s, args, key)
  const old = (await p.call(tool, args, first)).error.data.elicitations[0]
  const original = (await status(p, old)).result.operationId
  await approve(p.b, s, old.url)
  assert.deepEqual(pending(), [old.elicitationId])
  db.exec('UPDATE intents SET expires=1')
  for (let i = 0; i < 2; i++) {
    assert.equal((await p.call(tool, args, first)).result.structuredContent.code, 'intent_expired')
  }
  assert.ok((await p.call(tool, args, { ...first, ...ref(old) })).result.isError)
  assert.equal(s.count('dispatch'), 0)
  const next = await confirmed(s, args, key, 1)
  const current = (await p.call(tool, args, next)).error.data.elicitations[0]
  assert.equal((await status(p, current)).result.operationId, original)
  assert.deepEqual(pending(), [])
  await approve(p.b, s, current.url)
  assert.deepEqual(pending(), [current.elicitationId])
  const cancel = await p.rpc('mira/interactions/cancel', {
    interactionId: old.elicitationId,
    interactionRevision: 1,
    stateRevision: 2,
    command: random(),
  })
  assert.equal(cancel.data.error.code, -32602)
  assert.ok((await p.call(tool, args, { ...first, ...ref(old) })).result.isError)
  assert.equal((await status(p, current)).result.status, 'ready')
  assert.equal(s.count('dispatch'), 0)
  const command = { ...next, ...ref(current) }
  const ok = await p.call(tool, args, command)
  assert.equal(ok.result.structuredContent.operationId, original)
  assert.ok((await p.call(tool, args, command)).result.isError)
  assert.deepEqual(pending(), [])
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.count('applications'), 1)
  assert.equal(db.prepare('SELECT count(*) n FROM intents WHERE operation=?').get(original).n, 2)
})

test('AC76/79 处理关闭后保管库未清理的中断，重启不解密旧票且保留另一有效等待', async (t) => {
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, { gateway: { sharedVault: { path, key: random() } } })
  const p = await portalClient(s)
  const a = await ask(p),
    b = await ask(p, 'OAT-04')
  await approve(p.b, s, a.url)
  await approve(p.b, s, b.url)
  await s.gateway.close()
  // Stop on the boundary between recording the closed interaction and erasing
  // the encrypted row. An unreadable stale envelope must not block recovery.
  const j = new DatabaseSync(join(s.cfg.folder, 'gateway.sqlite'))
  const vault = new DatabaseSync(path)
  t.after(() => vault.close())
  try {
    assert.equal(
      j
        .prepare("UPDATE interactions SET state='closed',revision=revision+1 WHERE id=? AND state='ready'")
        .run(a.elicitationId).changes,
      1,
    )
    assert.equal(
      vault.prepare('UPDATE pending SET material=zeroblob(8) WHERE id=?').run(a.elicitationId).changes,
      1,
    )
  } finally {
    j.close()
  }
  const restored = await serveGateway(s.cfg)
  t.after(restored.close)
  assert.deepEqual(
    vault
      .prepare('SELECT id FROM pending')
      .all()
      .map((x) => x.id),
    [b.elicitationId],
  )
  assert.ok((await p.call('stock_lookup', lookup, ref(a))).result.isError)
  assert.equal(s.count('dispatch'), 0)
  assert.equal(
    (await p.call('stock_lookup', { sku: 'OAT-04' }, ref(b))).result.structuredContent.available,
    8,
  )
  assert.equal(s.count('dispatch'), 1)
  assert.equal(vault.prepare('SELECT count(*) n FROM pending').get().n, 0)
})
test('AC29/76 保留旧轮的真实授权回调直到下一轮，回放和失序通知不能单独触发投递', async (t) => {
  const s = await stack(t),
    p = await portalClient(s)
  const args = { ...lookup, quantity: 1 },
    key = random(),
    tool = 'submit_outbound'
  const first = await confirmed(s, args, key)
  const old = (await p.call(tool, args, first)).error.data.elicitations[0]
  const auth = await startConsent(p.b, s, old.url)
  const callback = await p.b.login(auth.location, 'operator', s.pw)
  assert.equal(callback.pathname, '/oauth/callback')
  const next = await confirmed(s, args, key, 1)
  const current = (await p.call(tool, args, next)).error.data.elicitations[0]
  assert.equal((await p.b.go(callback.href)).status, 409)
  assert.notEqual((await p.b.go(callback.href)).status, 200)
  assert.equal((await status(p, current)).result.status, 'waiting')
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM audit WHERE kind='issued'").get().n, 0)
  await approve(p.b, s, current.url)
  for (const i of [old, current, old, current]) {
    const notice = await p.b.go(
      s.mcp,
      {
        jsonrpc: '2.0',
        method: 'notifications/elicitation/complete',
        params: { elicitationId: i.elicitationId },
      },
      p.auth,
      true,
    )
    assert.equal(notice.status, 202)
  }
  assert.equal(s.count('dispatch'), 0)
  assert.equal((await status(p, current)).result.status, 'ready')
  const send = () => p.call(tool, args, { ...next, ...ref(current) })
  const results = await Promise.all([send(), send()])
  assert.equal(results.filter((r) => r.result?.structuredContent?.status === 'pending').length, 1)
  assert.equal(s.count('applications'), 1)
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM audit WHERE kind='issued'").get().n, 1)
})

test('AC76 进程内待领分批核对，跨批清理仍复核续期并且只可领取一次', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 100000 })
  const db = new DatabaseSync(':memory:')
  installJournal(db)
  const cleaned = []
  const first = new FirstUse({
    db,
    cfg: {},
    check() {},
    write(action) {
      // Another writer renewed this claim between inspection and the fenced write.
      db.exec("UPDATE interactions SET expires=300 WHERE id='renewed'")
      return action()
    },
    audit(kind, id) {
      if (kind === 'first_cleanup_done') cleaned.push(id)
    },
  })
  t.after(() => {
    first.close()
    db.close()
  })
  db.exec("INSERT INTO calls VALUES('call','test','d','owner','read','hash',NULL,1,'processing',1,NULL)")
  const add = db.prepare(
    "INSERT INTO interactions VALUES(?,'call','d','owner','actor','test','test','read','ready',1,200,NULL,'hash','test','auth',NULL,?)",
  )
  const ids = ['expire', ...Array.from({ length: 63 }, (_, i) => 'live' + i), 'cancel', 'renewed']
  for (const [i, id] of ids.entries()) {
    add.run(id, i + 1)
    first.put(id, { expires: id === 'expire' ? 102 : 200, domain: 'd', token: random(), until: 0 })
  }
  const reads = t.mock.method(db, 'prepare')
  t.mock.timers.tick(1000)
  assert.ok(reads.mock.callCount() <= 4) // Two metadata batches, plus expiry and cleanup scans.
  assert.deepEqual(cleaned, [])
  db.exec("UPDATE interactions SET state='cancelled' WHERE id='cancel'")
  db.exec("UPDATE interactions SET state='consumed', expires=100 WHERE id='renewed'")
  t.mock.timers.tick(2000)
  assert.deepEqual(cleaned.sort(), ['cancel', 'expire'])
  assert.equal(first.take('cancel'), undefined)
  assert.ok(first.take('live62'))
  assert.equal(first.take('live62'), undefined)
  assert.ok(first.take('renewed'))
})

test('AC76/79 无流量时分别清理到期的交互和材料，保留有效轮及归属不明的隔离记录', async (t) => {
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, { gateway: { sharedVault: { path, key: random() } } })
  const p = await portalClient(s)
  const expired = await ask(p),
    stale = await ask(p),
    live = await ask(p, 'OAT-04')
  for (const i of [expired, stale, live]) await approve(p.b, s, i.url)
  const vault = new DatabaseSync(path),
    j = new DatabaseSync(join(s.cfg.folder, 'gateway.sqlite'))
  t.after(() => {
    vault.close()
    j.close()
  })
  const orphan = random()
  j.prepare('UPDATE interactions SET expires=1 WHERE id=?').run(expired.elicitationId)
  vault.prepare('UPDATE pending SET expiry=1,material=zeroblob(8) WHERE id=?').run(stale.elicitationId)
  vault.prepare('INSERT INTO pending VALUES(?,1,zeroblob(8))').run(orphan)
  const ids = () =>
    vault
      .prepare('SELECT id FROM pending ORDER BY rowid')
      .all()
      .map((row) => row.id)
  await eventually(() => ids().length === 2)
  assert.deepEqual(ids(), [live.elicitationId, orphan])
  for (const i of [expired, stale]) {
    assert.equal(
      j
        .prepare("SELECT count(*) n FROM audit WHERE kind='first_cleanup_done' AND correlation=?")
        .get(i.elicitationId).n,
      1,
    )
    assert.ok((await p.call('stock_lookup', lookup, ref(i))).result.isError)
  }
  assert.equal(s.count('dispatch'), 0)
  assert.equal(
    (await p.call('stock_lookup', { sku: 'OAT-04' }, ref(live))).result.structuredContent.available,
    8,
  )
  assert.equal(s.count('dispatch'), 1)
  assert.deepEqual(ids(), [orphan])
})

test('AC76 删除后确认提交中断，重启只补确认，旧取消重放不重复记账', async (t) => {
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, { gateway: { sharedVault: { path, key: random() } } })
  const p = await portalClient(s)
  const a = await ask(p)
  await approve(p.b, s, a.url)
  const vault = new DatabaseSync(path),
    j = new DatabaseSync(join(s.cfg.folder, 'gateway.sqlite'))
  t.after(() => {
    vault.close()
    j.close()
  })
  const count = (kind) =>
    j.prepare('SELECT count(*) n FROM audit WHERE kind=? AND correlation=?').get(kind, a.elicitationId).n
  j.exec(
    "CREATE TRIGGER lose_ack BEFORE INSERT ON audit WHEN NEW.kind='first_cleanup_done' BEGIN SELECT RAISE(ABORT,'lost'); END",
  )
  const command = {
    interactionId: a.elicitationId,
    interactionRevision: 1,
    stateRevision: 2,
    command: random(),
  }
  const cancel = async () => (await p.rpc('mira/interactions/cancel', command)).data.result.status
  assert.equal(await cancel(), 'cancelled')
  assert.equal(vault.prepare('SELECT count(*) n FROM pending').get().n, 0)
  assert.equal(count('first_cleanup_pending'), 1)
  assert.equal(count('first_cleanup_done'), 0)
  await s.gateway.close()
  j.exec('DROP TRIGGER lose_ack')
  const next = await serveGateway(s.cfg)
  t.after(next.close)
  assert.equal(count('first_cleanup_done'), 1)
  assert.equal(await cancel(), 'cancelled')
  assert.equal(count('first_cleanup_done'), 1)
  assert.equal(s.count('dispatch'), 0)
})

test('AC72/76 已占用但保管方未交付不重领，空闲到期后才清除', async (t) => {
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, { gateway: { sharedVault: { path, key: random() } } })
  const p = await portalClient(s)
  const a = await ask(p)
  await approve(p.b, s, a.url)
  const vault = new DatabaseSync(path)
  t.after(() => vault.close())
  vault.exec("CREATE TRIGGER offline BEFORE DELETE ON pending BEGIN SELECT RAISE(ABORT,'offline'); END")
  const used = await p.call('stock_lookup', lookup, ref(a))
  assert.ok(!used?.result?.structuredContent?.available)
  assert.equal(
    s.gdb.prepare('SELECT state FROM interactions WHERE id=?').get(a.elicitationId).state,
    'consumed',
  )
  await s.gateway.close()
  vault.exec('DROP TRIGGER offline')
  const restored = await serveGateway(s.cfg)
  t.after(restored.close)
  const count = () => vault.prepare('SELECT count(*) n FROM pending').get().n
  assert.equal(count(), 1)
  assert.equal((await p.call('stock_lookup', lookup, ref(a))).result.isError, true)
  assert.equal(count(), 1)
  vault.exec('UPDATE pending SET expiry=1, material=zeroblob(8)')
  await eventually(() => !count())
  assert.equal(s.count('dispatch'), 0)
})

test('AC76 保管目录未挂载不能以空库确认已清理，原库恢复后清理原轮', async (t) => {
  const { renameSync, existsSync } = await import('node:fs')
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, { gateway: { sharedVault: { path, key: random() } } })
  const p = await portalClient(s)
  const a = await ask(p)
  await approve(p.b, s, a.url)
  const vault = new DatabaseSync(path)
  vault.exec('CREATE TRIGGER prevent_delete BEFORE DELETE ON pending BEGIN SELECT RAISE(IGNORE); END')
  const cancel = await p.rpc('mira/interactions/cancel', {
    interactionId: a.elicitationId,
    interactionRevision: 1,
    stateRevision: 2,
    command: random(),
  })
  assert.equal(cancel.data.result.status, 'cancelled')
  const done = () =>
    s.gdb
      .prepare("SELECT count(*) n FROM audit WHERE kind='first_cleanup_done' AND correlation=?")
      .get(a.elicitationId).n
  vault.exec('DROP TRIGGER prevent_delete')
  vault.close()
  await s.gateway.close()
  assert.equal(done(), 0)
  renameSync(path, path + '.offline')
  await assert.rejects(serveGateway(s.cfg), /vault_unavailable/)
  assert.equal(existsSync(path), false)
  assert.equal(done(), 0)
  renameSync(path + '.offline', path)
  const restored = await serveGateway(s.cfg)
  t.after(restored.close)
  assert.equal(done(), 1)
  const check = new DatabaseSync(path, { readOnly: true })
  t.after(() => check.close())
  assert.equal(check.prepare('SELECT count(*) n FROM pending').get().n, 0)
  assert.equal(s.count('dispatch'), 0)
})

test('AC29/76 交换成功仍在回程时本人取消，回程不能写回待领材料', async (t) => {
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, { gateway: { sharedVault: { path, key: random() } } })
  const p = await portalClient(s)
  const i = await ask(p)
  const auth = await startConsent(p.b, s, i.url)
  const callback = await p.b.login(auth.location, 'operator', s.pw)
  assert.equal(callback.pathname, '/oauth/callback')
  const hold = Promise.withResolvers()
  const fetch = globalThis.fetch
  let issued = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const result = await fetch(url, init)
    if (url === s.issuer + '/token' && init.body.get('grant_type') === 'authorization_code') {
      issued = result.ok
      await hold.promise
    }
    return result
  })
  const late = p.b.go(callback.href)
  try {
    await eventually(() => issued)
    const cancel = await p.rpc('mira/interactions/cancel', {
      interactionId: i.elicitationId,
      interactionRevision: 1,
      stateRevision: 1,
      command: random(),
    })
    assert.equal(cancel.data.result.status, 'cancelled')
  } finally {
    hold.resolve()
  }
  assert.equal((await late).status, 409)
  const vault = new DatabaseSync(path, { readOnly: true })
  t.after(() => vault.close())
  assert.equal(vault.prepare('SELECT count(*) n FROM pending').get().n, 0)
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM audit WHERE kind='issued'").get().n, 0)
  assert.equal(s.count('dispatch'), 0)
})
