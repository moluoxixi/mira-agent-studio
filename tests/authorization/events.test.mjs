import { backends } from '../platform/fixture.mjs'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { stack, portalClient, lookup, continueCall, confirmed, approve } from './stack.mjs'
import { browser, basic, random, eventually, data } from './support.mjs'
import { serveGateway } from '../../services/gateway/src/main.ts'

const admin = async (s) => {
  const b = browser()
  const change = async (input) => {
    const csrf = (await b.go(s.issuer + '/admin')).body.match(/name="csrf" value="([^"]+)"/)[1]
    assert.equal((await b.go(s.issuer + '/admin', { csrf, ...input })).status, 303)
  }
  await change({ action: 'login', account: 'owner', password: s.iamAdmin })
  return change
}
const request = async (s, route, who, key, data) => {
  const r = await fetch(s.g + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: basic(who, key) },
    body: JSON.stringify(data),
  })
  return { status: r.status, data: await r.json() }
}
const submit = async (s, p) => {
  const input = { ...lookup, quantity: 1 }
  const { result } = await continueCall(s, p, 'submit_outbound', input, await confirmed(s, input))
  return result.result.structuredContent.operationId
}
test('AC78 独立受限核对只核有投递依据的原单，撤门户后不向门户或工作台披露', async (t) => {
  const s = await stack(t, { events: true }),
    p = await portalClient(s)
  const operationId = await submit(s, p)
  await (
    await admin(s)
  )({ action: 'revoke', subject: 'operator', client: 'portal' })
  await eventually(() => s.gdb.prepare("SELECT 1 FROM audit WHERE kind='authority_event'").get())
  assert.equal((await p.rpc('ping')).status, 401)
  await s.decide(operationId, 'approve')
  assert.equal(s.stock(), 120)
  await s.decide(operationId, 'execute')
  const check = (v, key = s.cfg.reconcileKey) =>
    request(s, '/gateway/v1/operations/reconcile', 'reconcile', key, v)
  assert.notEqual((await check({ operationId }, random())).status, 200)
  assert.notEqual((await check({ operationId: random() })).status, 200)
  assert.notEqual((await check({ operationId, quantity: 2 })).status, 200)
  assert.equal(s.count('dispatch'), 1)
  assert.deepEqual((await check({ operationId })).data, { acknowledged: true })
  assert.equal(s.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(operationId).status, 'done')
  assert.equal(s.count('dispatch'), 2)
  assert.equal(s.count('applications'), 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM outbox').get().n, 0)
  assert.equal(s.stock(), 119)
})
test('AC79 企业终态优先关闭等待中的查单，网关恢复后按事件号去重', async (t) => {
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, { push: true, gateway: { sharedVault: { path, key: random() } } }),
    p = await portalClient(s)
  const vault = new DatabaseSync(path, { readOnly: true })
  t.after(() => vault.close())
  const pending = () =>
    vault
      .prepare('SELECT id FROM pending ORDER BY rowid')
      .all()
      .map((x) => x.id)
  const operationId = await submit(s, p)
  const wait = await p.call('get_outbound', { operationId })
  const i = wait.error.data.elicitations[0]
  await approve(p.b, s, i.url)
  const separate = (await p.call('stock_lookup', lookup)).error.data.elicitations[0]
  await approve(p.b, s, separate.url)
  assert.deepEqual(pending(), [i.elicitationId, separate.elicitationId])
  await s.gateway.close()
  await s.decide(operationId, 'approve')
  await s.decide(operationId, 'execute')
  const second = await serveGateway(s.cfg)
  t.after(second.close)
  await eventually(
    () => s.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(operationId).status === 'done',
  )
  assert.equal((await p.b.go(i.url)).status, 409)
  assert.deepEqual(pending(), [separate.elicitationId])
  assert.equal(s.count('dispatch'), 1)
  assert.equal((await p.call('get_outbound', { operationId })).result.structuredContent.after, 119)
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM outbox').get().n, 0)
})
test('AC49 独立撤销补投及乱序阻断，旧轮不再签发', async (t) => {
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, { events: true, gateway: { sharedVault: { path, key: random() } } }),
    p = await portalClient(s)
  const i = (await p.call('stock_lookup', lookup)).error.data.elicitations[0]
  const change = await admin(s)
  await approve(p.b, s, i.url)
  const vault = new DatabaseSync(path)
  t.after(() => vault.close())
  vault.exec("CREATE TRIGGER offline BEFORE DELETE ON pending BEGIN SELECT RAISE(ABORT,'offline'); END")
  await s.gateway.close()
  await change({ action: 'disable', subject: 'operator' })
  await change({ action: 'enable', subject: 'operator' })
  const second = await serveGateway(s.cfg)
  t.after(second.close)
  await eventually(
    () => s.gdb.prepare("SELECT count(*) n FROM audit WHERE kind='authority_event'").get().n === 2,
  )
  assert.notEqual((await p.b.go(i.url)).status, 303)
  assert.equal((await p.rpc('ping')).status, 401)
  assert.equal(vault.prepare('SELECT count(*) n FROM pending').get().n, 1)
  vault.exec('DROP TRIGGER offline')
  await eventually(() => !vault.prepare('SELECT count(*) n FROM pending').get().n)
  assert.equal(s.count('dispatch'), 0)
  const requestData = {
    issuer: s.issuer,
    tenant: 'org',
    audience: 'gateway',
    sequence: 5,
    revision: 5,
    subject: 'operator',
    target: null,
    eventId: random(),
    kind: 'disable',
    occurredAt: Math.floor(Date.now() / 1000),
  }
  const result = await request(s, '/gateway/v1/authority/events', 'authority', s.cfg.eventsKey, requestData)
  assert.equal(result.status, 409)
})
test('AC28/68 同一用户的第二个应用须独立同意，入口来源、原单、撤权均不串用', async (t) => {
  const { origin } = await import('./support.mjs')
  const redirect = (await origin()) + '/callback'
  const s = await stack(t, {
    events: true,
    logins: ['buyer'],
    identity(cfg, { mcp }) {
      cfg.clients.push({
        id: 'buyer',
        name: '门店补货',
        redirect,
        resource: mcp,
        scopes: ['mcp.read', 'mcp.write'],
      })
    },
    configure(cfg) {
      cfg.applications.push({
        id: 'buyer',
        actor: 'buyer',
        name: '门店补货',
        mode: 'portal',
        redirect,
        actions: ['stock.read', 'stock.receipt'],
      })
    },
  })
  const p = await portalClient(s)
  const q = await portalClient({ ...s, portal: redirect }, false, true, 'buyer')
  const name = 'stock_lookup'
  const first = await continueCall(s, p, name, lookup)
  assert.equal(first.result.result.structuredContent.available, 120)
  const operation = await submit(s, p)
  const denied = await q.call('get_outbound', { operationId: operation })
  assert.equal(denied.result.isError, true)
  const next = (await q.call(name, lookup)).error.data.elicitations[0]
  assert.equal(s.count('dispatch'), 2)
  const page = await p.b.go(next.url)
  assert.equal(page.status, 200)
  assert.match(page.body, /门店补货/)
  assert.ok(page.body.includes(redirect))
  const csrf = page.body.match(/name="csrf" value="([^"]+)"/)[1]
  const decision = await p.b.go(next.url, { csrf, decision: 'deny' })
  assert.equal(decision.status, 200)
  assert.equal((await p.b.go(next.url)).status, 409)
  assert.equal(s.count('dispatch'), 2)
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM audit WHERE kind='issued'").get().n, 2)
  assert.equal((await continueCall(s, q, name, lookup)).result.result.structuredContent.available, 120)
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM audit WHERE kind='issued'").get().n, 3)
  assert.equal((await q.rpc('ping', {}, { origin: new URL(s.portal).origin })).status, 403)
  await (
    await admin(s)
  )({ action: 'revoke', subject: 'operator', client: 'portal' })
  await eventually(() => s.gdb.prepare("SELECT 1 FROM authority WHERE client='portal'").get())
  assert.equal((await p.rpc('ping')).status, 401)
  assert.equal((await q.rpc('ping')).status, 200)
  assert.equal(s.count('applications'), 1)
  assert.equal(s.count('dispatch'), 3)
})
test('AC49/83 全局重新启用不得抵消单独撤销的应用，同秒新授权按资格修订核验', async (t) => {
  const { Journal } = await import('../../services/gateway/src/journal.ts')
  const { config } = await import('../../services/gateway/src/config.ts')
  const s = await stack(t, { events: true })
  const j = new Journal(config(s.cfg))
  t.after(() => j.db.close())
  const at = Math.floor(Date.now() / 1000)
  const event = (kind, target, sequence) =>
    request(s, '/gateway/v1/authority/events', 'authority', s.cfg.eventsKey, {
      issuer: s.issuer,
      tenant: 'org',
      audience: 'gateway',
      sequence,
      revision: sequence + 1,
      subject: 'operator',
      target,
      eventId: random(),
      kind,
      occurredAt: at,
    })
  assert.equal((await event('revoke', 'portal', 1)).status, 200)
  assert.equal((await event('disable', null, 2)).status, 200)
  assert.equal((await event('enable', null, 3)).status, 200)
  const valid = (client, issuedAt, authorityRevision) =>
    j.valid({ actor: 'operator', client, issuedAt, authorityRevision, authority: random() }, 1)
  assert.throws(() => valid('portal', at + 1, 4))
  assert.throws(() => valid('other', at, 3))
  assert.doesNotThrow(() => valid('other', at, 4))
  assert.throws(() => valid('other', at))
})

test('AC51/83 单独恢复门户准入要求重新登录，旧票和旧授权轮次不能复活', async (t) => {
  const s = await stack(t, { events: true })
  const p = await portalClient(s)
  const change = await admin(s)
  const start = (await p.call('stock_lookup', lookup)).error.data.elicitations[0]
  const subject = 'operator',
    client = 'portal'
  await change({ action: 'revoke', subject, client })
  await eventually(() =>
    s.gdb.prepare("SELECT 1 FROM authority WHERE client='portal' AND kind='revoke'").get(),
  )
  assert.equal((await p.rpc('ping')).status, 401)
  await change({ action: 'restore', subject, client })
  await eventually(() =>
    s.gdb.prepare("SELECT 1 FROM authority WHERE client='portal' AND kind='enable'").get(),
  )
  assert.equal((await p.rpc('ping')).status, 401)
  assert.equal((await p.b.go(start.url)).status, 409)
  const next = await portalClient(s)
  const r = await continueCall(s, next, 'stock_lookup', lookup)
  assert.equal(r.result.result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 1)
})

test('AC79 已发回执查询返回旧进度时，先到的正式终态优先，查询按实际计量', async (t) => {
  const s = await stack(t, { push: true }),
    p = await portalClient(s)
  const operationId = await submit(s, p)
  const send = globalThis.fetch
  let delivered = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    if (url === s.resource + '/receipt') {
      const stale = await r.clone().json()
      assert.equal(stale.status, 'pending')
      await s.decide(operationId, 'approve')
      await s.decide(operationId, 'execute')
      await eventually(
        () => s.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(operationId).status === 'done',
      )
      delivered = true
    }
    return r
  })
  const check = await continueCall(s, p, 'get_outbound', { operationId })
  assert.ok(delivered)
  assert.equal(check.result.result.structuredContent.after, 119)
  assert.equal((await p.call('get_outbound', { operationId }, check.continued)).result.isError, true)
  assert.equal(s.count('dispatch'), 2)
  assert.equal(s.count('applications'), 1)
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM dispatches WHERE outcome='received'").get().n, 2)
})

for (const backend of backends)
  test(backend + ' AC78 新策略停用原工具且撤销门户，断工作台和数据库后仅受限服务核单', async (t) => {
    const { reviewWorkspace } = await import('./workbench.mjs')
    const { renameSync } = await import('node:fs')
    const { s, f, author, reviewer } = await reviewWorkspace(t, backend)
    const p = await portalClient(s)
    const operationId = await submit(s, p)
    const second = await submit(s, p)
    const before = (await author({ op: 'status' })).data
    const write = before.rules.find((x) => x.mode === 'portal' && x.action === 'stock.submit')
    const read = before.rules.find((x) => x.mode === 'reconcile' && x.action === 'stock.receipt')
    write.enabled = false
    read.readReuseSeconds = 0
    const draft = await author({ op: 'propose', rules: before.rules, version: before.version })
    assert.equal(draft.status, 200)
    const { version, digest } = draft.data.pending
    assert.equal((await reviewer({ op: 'approve', version, digest })).status, 200)
    assert.equal(version, before.version + 1)
    assert.ok(!(await p.rpc('tools/list')).data.result.tools.some((x) => x.name === 'submit_outbound'))
    await (
      await admin(s)
    )({ action: 'revoke', subject: 'operator', client: 'portal' })
    await eventually(() => s.gdb.prepare("SELECT 1 FROM authority WHERE client='portal'").get())
    assert.equal((await p.rpc('ping')).status, 401)
    await f.stop()
    renameSync(f.database, f.database + '.offline')
    for (const id of [operationId, second]) {
      await s.decide(id, 'approve')
      await s.decide(id, 'execute')
    }
    assert.equal(s.stock(), 118)
    assert.equal(s.count('dispatch'), 2)
    const check = (operationId) =>
      request(s, '/gateway/v1/operations/reconcile', 'reconcile', s.cfg.reconcileKey, { operationId })
    const status = (id) => s.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(id).status
    assert.equal(status(operationId), 'pending')
    assert.deepEqual((await check(operationId)).data, { acknowledged: true })
    assert.equal(status(operationId), 'done')
    const log = s.gdb
      .prepare(
        `
    SELECT c.origin,c.policy,c.action,c.operation,d.outcome FROM calls c
    JOIN dispatches d ON c.id=d.call ORDER BY d.rowid`,
      )
      .all()
    assert.deepEqual(
      log.map((x) => [x.origin, x.policy, x.action, x.operation, x.outcome]),
      [
        ['external', before.version, 'stock.submit', operationId, 'received'],
        ['external', before.version, 'stock.submit', second, 'received'],
        ['reconcile', version, 'stock.receipt', operationId, 'received'],
      ],
    )
    const reader = s.wdb.prepare("SELECT actor,client FROM dispatch WHERE action='receipt'").get()
    assert.equal(reader.actor, s.cfg.reconciler.id)
    assert.equal(reader.client, s.cfg.reconciler.id)
    const fetchOriginal = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const response = await fetchOriginal(url, init)
      if (url === s.resource + '/capabilities')
        return Response.json({ ...(await response.json()), reconciler: 'retired' })
      return response
    })
    assert.notEqual((await check(second)).status, 200)
    assert.equal(status(second), 'pending')
    assert.equal((await p.rpc('ping')).status, 401)
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM outbox').get().n, 0)
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM receipts WHERE operation=?').get(operationId).n, 2)
    assert.equal(s.count('dispatch'), 3)
    assert.equal(s.count('applications'), 2)
    assert.equal(s.stock(), 118)
  })

test('AC78/79 受限核单先到，保管方中断不回滚终态，重启后原轮只确认清理一次', async (t) => {
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, { gateway: { sharedVault: { path, key: random() } } })
  const p = await portalClient(s)
  const operationId = await submit(s, p)
  const i = (await p.call('get_outbound', { operationId })).error.data.elicitations[0]
  const separate = (await p.call('stock_lookup', lookup)).error.data.elicitations[0]
  for (const x of [i, separate]) await approve(p.b, s, x.url)
  const vault = new DatabaseSync(path)
  t.after(() => vault.close())
  const pending = () =>
    vault
      .prepare('SELECT id FROM pending ORDER BY rowid')
      .all()
      .map((x) => x.id)
  const count = (kind) =>
    s.gdb.prepare('SELECT count(*) n FROM audit WHERE kind=? AND correlation=?').get(kind, i.elicitationId).n
  vault.exec("CREATE TRIGGER offline BEFORE DELETE ON pending BEGIN SELECT RAISE(ABORT,'offline'); END")
  await s.decide(operationId, 'approve')
  await s.decide(operationId, 'execute')
  const check = () =>
    request(s, '/gateway/v1/operations/reconcile', 'reconcile', s.cfg.reconcileKey, { operationId })
  assert.deepEqual((await check()).data, { acknowledged: true })
  assert.equal(s.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(operationId).status, 'done')
  assert.equal(
    s.gdb.prepare('SELECT state FROM interactions WHERE id=?').get(i.elicitationId).state,
    'closed',
  )
  assert.deepEqual(pending(), [i.elicitationId, separate.elicitationId])
  assert.equal(count('first_cleanup_pending'), 1)
  assert.equal(count('first_cleanup_done'), 0)
  assert.equal((await p.b.go(i.url)).status, 409)
  await s.gateway.close()
  const retry = await serveGateway(s.cfg)
  t.after(retry.close)
  assert.equal(count('first_cleanup_done'), 0)
  vault.exec('DROP TRIGGER offline')
  await eventually(() => count('first_cleanup_done') === 1)
  assert.deepEqual(pending(), [separate.elicitationId])
  await retry.close()
  const again = await serveGateway(s.cfg)
  t.after(again.close)
  assert.equal(count('first_cleanup_pending'), 1)
  assert.equal(count('first_cleanup_done'), 1)
  assert.equal(s.count('dispatch'), 2)
  const headers = { 'Mira-Interaction-Ref': [separate.elicitationId, 1, 2, random()].join(':') }
  assert.equal((await p.call('stock_lookup', lookup, headers)).result.structuredContent.available, 119)
  assert.deepEqual(pending(), [])
  assert.equal(s.count('dispatch'), 3)
  assert.equal(s.count('applications'), 1)
  assert.equal(s.stock(), 119)
})
