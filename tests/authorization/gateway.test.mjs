import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stack, portalClient, lookup, continueCall } from './stack.mjs'
import { browser, origin, random } from './support.mjs'

test('AC134 · 预留清理按到期时间定位，只释放未发送的过期记录，重开不重建索引', async (t) => {
  const { Journal } = await import('../../services/gateway/src/journal.ts')
  const { config } = await import('../../services/gateway/src/config.ts')
  const s = await stack(t)
  const cfg = config(s.cfg)
  const j = new Journal(cfg)
  t.after(() => j.db.close())
  const now = Date.now()
  j.write(() => {
    const call = j.db.prepare(
      "INSERT INTO calls VALUES(?, 'external', 'test', 'test', 'stock.read', 'test', NULL, 1, 'processing', ?, NULL)",
    )
    for (const name of ['expired', 'sent', 'held', 'new']) call.run(name, now)
    const add = j.db.prepare("INSERT INTO external_usage VALUES(?, 'screen', ?, ?, ?)")
    const day = Math.floor(now / 86400000)
    add.run('expired', day - 1, null, now - 1)
    add.run('sent', day, now - 10, now - 1)
    add.run('held', day, null, now + 60_000)
    j.reserve('new', { channel: 'external', application: 'portal' })
  })
  assert.deepEqual(
    j.db
      .prepare('SELECT call FROM external_usage ORDER BY call')
      .all()
      .map((row) => row.call),
    ['held', 'new', 'sent'],
  )
  const plan = (db) =>
    db.prepare('EXPLAIN QUERY PLAN DELETE FROM external_usage WHERE sent IS NULL AND deadline <= ?').get(now)
  assert.match(plan(j.db).detail, /SEARCH external_usage USING INDEX external_usage_expiry/)
  j.write(() => j.db.exec('DROP INDEX external_usage_expiry'))
  const reopened = new Journal(cfg)
  t.after(() => reopened.db.close())
  assert.match(plan(reopened.db).detail, /SEARCH external_usage USING INDEX external_usage_expiry/)
  const revision = () => j.db.prepare('SELECT revision FROM watermark').get().revision
  const before = revision()
  new Journal(cfg).db.close()
  assert.equal(revision(), before)
})

test('AC85 · 代次按已批策略和客户范围推进，跨实例重开、回滚与损坏历史均重验', async (t) => {
  const { Journal } = await import('../../services/gateway/src/journal.ts')
  const { config } = await import('../../services/gateway/src/config.ts')
  const { sha } = await import('./support.mjs')
  const s = await stack(t, {
    installations: await Promise.all(
      ['desk', 'other'].map(async (id) => ({
        id,
        origin: await origin(),
        secret: random(),
        callbackSecret: random(),
        admins: [],
        actions: ['stock.read'],
      })),
    ),
  })
  const reader = new Journal(config(s.cfg))
  const writer = new Journal(config(s.cfg))
  t.after(() => reader.db.close())
  t.after(() => writer.db.close())
  const target = () => reader.generation('portal', 'stock.read', false)
  const original = reader.published().rules
  const other = original.map((r) => (r.action === 'stock.submit' ? { ...r, enabled: false } : r))
  const closed = other.map((r) => (r.action === 'stock.read' ? { ...r, enabled: false } : r))
  const propose = writer.db.prepare("INSERT INTO policies VALUES (?, ?, ?, 'author', NULL, 1)")
  const approve = writer.db.prepare("UPDATE policies SET approver='review' WHERE version=?")
  const save = (version, rules) => {
    const text = JSON.stringify(rules)
    propose.run(version, text, sha(text))
  }
  assert.equal(target(), 1)
  writer.write(() => save(2, other))
  assert.equal(target(), 1)
  writer.write(() => approve.run(2))
  assert.equal(target(), 1)
  assert.equal(reader.generation('portal', 'stock.submit', false), 2)
  writer.write(() => {
    save(3, closed)
    approve.run(3)
  })
  assert.equal(target(), 3)
  writer.write(() => {
    save(4, other)
    approve.run(4)
  })
  assert.equal(target(), 4)
  writer.write(() => {
    save(5, original)
    approve.run(5)
  })
  assert.equal(target(), 4)
  writer.write(() => writer.db.prepare("UPDATE policies SET digest='broken' WHERE version=4").run())
  assert.throws(target, /policy_unavailable/)
  writer.write(() =>
    writer.db.prepare('UPDATE policies SET digest=? WHERE version=4').run(sha(JSON.stringify(other))),
  )
  assert.equal(target(), 4)
  assert.throws(
    () =>
      reader.write(() => {
        reader.db.prepare('DELETE FROM policies WHERE version=4').run()
        assert.equal(target(), 5)
        throw Error('rollback')
      }),
    /rollback/,
  )
  assert.equal(target(), 4)
  const grant = (id) => reader.generation('user', 'stock_lookup', true, id)
  const all = reader.openings().tools
  const text = JSON.stringify(
    all.map((r) => (r.mode === 'user' && r.tool === 'stock_lookup' ? { ...r, clients: ['desk'] } : r)),
  )
  assert.equal(grant('desk'), 1)
  assert.equal(grant('other'), 1)
  writer.write(() =>
    writer.db
      .prepare("INSERT INTO tool_revisions VALUES(2, ?, ?, 'author', 'review', 2)")
      .run(text, sha(text)),
  )
  assert.equal(grant('desk'), 1)
  assert.equal(grant('other'), 2)
  assert.throws(
    () =>
      reader.requireTool(
        { mode: 'user', actions: ['stock.read'], application: 'other' },
        'stock.read',
        'stock_lookup',
      ),
    /not_authorized/,
  )
  const fresh = new Journal(config(s.cfg))
  t.after(() => fresh.db.close())
  assert.equal(fresh.generation('portal', 'stock.read', false), 4)
  assert.equal(fresh.generation('user', 'stock_lookup', true, 'other'), 2)
  writer.write(() => writer.db.exec('DELETE FROM approval_history'))
  assert.throws(target, /policy_unavailable/)
  assert.throws(() => new Journal(config(s.cfg)), /policy_unavailable/)
})

test('AC131 原号核对未发先封存旧代，晚到的发送与失败不能覆盖新许可', async (t) => {
  const { Journal } = await import('../../services/gateway/src/journal.ts')
  const { config } = await import('../../services/gateway/src/config.ts')
  const s = await stack(t, {
    installations: [
      {
        id: 'workbench',
        origin: await origin(),
        secret: random(),
        callbackSecret: random(),
        admins: [],
        actions: ['stock.submit'],
      },
    ],
  })
  const j = new Journal(config(s.cfg))
  t.after(() => j.db.close())
  const p = {
    channel: 'internal',
    client: 'workbench',
    application: 'workbench',
    mode: 'user',
    actor: 'operator',
    actions: ['stock.submit'],
    authority: random(),
    chain: 'job',
  }
  const key = random(),
    digest = random(),
    call = random(),
    old = random(),
    latest = random()
  const { rule, version } = j.rule(p, 'stock.submit')
  const scope = j.scope(p, rule, 'submit_outbound')
  const order = j.order(p, key, digest, 'stock.submit', random(), Math.floor(Date.now() / 1000) + 120, 0)
  j.record(p, scope, digest, order.action, version, order.operation, call, false, 'submit_outbound', old)
  assert.equal(j.resolveOrder(p, call, key, digest).status, 'unsent')
  assert.equal(s.gdb.prepare('SELECT state FROM calls WHERE id=?').get(call).state, 'sealed')
  j.record(p, scope, digest, order.action, version, order.operation, call, true, 'submit_outbound', latest)
  const input = {
    p,
    call,
    order,
    rule,
    version,
    action: order.action,
    token: random(),
    deadline: Date.now() + 10000,
    source: 'first',
    epoch: random(),
    proof: random(),
  }
  assert.throws(() => j.send({ ...input, generation: old }), /stale_attempt/)
  j.fail(call, old, 'target_unavailable')
  assert.equal(s.gdb.prepare('SELECT state FROM calls WHERE id=?').get(call).state, 'processing')
  j.send({ ...input, generation: latest })
  assert.equal(j.resolveOrder(p, call, key, digest).status, 'unknown')
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM dispatches').get().n, 1)
  assert.throws(
    () =>
      j.record(
        p,
        scope,
        digest,
        order.action,
        version,
        order.operation,
        call,
        true,
        'submit_outbound',
        random(),
      ),
    /renew_denied/,
  )
})

test('外部 MCP 独立发现、受众、URL 同意、明确继续、热读和纯机器授权', async (t) => {
  const s = await stack(t)
  for (const path of ['/mcp', '/api/mcp/t/else/svc-stock/v1', '/api/mcp/t/org/svc-stock/v2'])
    assert.equal((await browser().go(s.g + path)).status, 404)
  const challenge = await browser().go(s.mcp)
  assert.equal(challenge.status, 401)
  assert.ok(
    challenge.headers
      .get('www-authenticate')
      .includes(s.g + '/.well-known/oauth-protected-resource' + new URL(s.mcp).pathname),
  )
  const metadata = (
    await browser().go(s.g + '/.well-known/oauth-protected-resource' + new URL(s.mcp).pathname)
  ).data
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
  assert.deepEqual(recovered.result.structuredContent, {
    operationId: operation.operationId,
    status: operation.status,
    revision: operation.revision,
  })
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

test('AC85/86 旧策略、缺少相容证明、高敏工具 C 和过宽的授权不得发布', async (t) => {
  const { config, rules, validate } = await import('../../services/gateway/src/config.ts')
  const s = await stack(t)
  const cfg = config(s.cfg),
    policy = rules(cfg)
  assert.ok(
    policy.every((r) => r.reuseMode === 'C' && !r.coalesceReads && !r.writeReuse && !r.evidenceReuseSeconds),
  )
  for (const invalid of [
    { readGroup: 'stock_lookup@1+stock_availability@1' },
    { reuseMode: 'B' },
    { reuseMode: '' },
    { cache: 10 },
    { merge: true },
    { readReuseSeconds: 301 },
  ])
    assert.throws(() => validate(cfg, [{ ...policy[0], ...invalid }, ...policy.slice(1)]))
  const previous = random()
  const fixed = [{ ...policy[0], digest: previous }, ...policy.slice(1)]
  assert.throws(() => config({ ...s.cfg, policy: fixed }), /package_mismatch/)
  const expired = structuredClone(s.cfg.compatibility)
  for (const proof of expired.adapters) if (proof.name === policy[0].adapter) proof.digest = previous
  assert.throws(() => config({ ...s.cfg, compatibility: expired }), /compatibility_review_required/)
  assert.throws(() => config({ ...s.cfg, compatibility: undefined }), /compatibility_review_required/)
  assert.throws(() => config({ ...s.cfg, toolBound: ['stock.read'] }), /compatibility_review_required/)
  assert.throws(() => config({ ...s.cfg, quota: 1001 }))
  assert.throws(() => config({ ...s.cfg, externalDays: 91 }))
  const allA = policy.map((r) => ({ ...r, reuseMode: 'A' }))
  const replacement = config({ ...s.cfg, compatibility: undefined, toolBound: ['stock.read'], policy: allA })
  const { Journal } = await import('../../services/gateway/src/journal.ts')
  assert.throws(() => new Journal(replacement), /deployment_changed/)
  new Journal(cfg).db.close()
})

test('AC86 复核工具时限制到已登记的具体应用，同行应用不能继承', async (t) => {
  const { config, toolRules, validateTools } = await import('../../services/gateway/src/config.ts')
  const s = await stack(t)
  const cfg = config({
    ...s.cfg,
    applications: [
      ...s.cfg.applications,
      { ...s.cfg.applications.find((x) => x.id === 'screen'), id: 'dashboard', actor: 'dashboard' },
    ],
  })
  const openings = toolRules(cfg)
  const row = openings.find((x) => x.mode === 'machine' && x.tool === 'stock_lookup')
  assert.deepEqual(row.clients, ['dashboard', 'screen'])
  row.clients = ['screen']
  assert.doesNotThrow(() => validateTools(cfg, openings))
  for (const invalid of [[], ['portal'], ['screen', 'screen'], ['unknown']]) {
    row.clients = invalid
    assert.throws(() => validateTools(cfg, openings))
  }
})
