import { test } from 'node:test'
import assert from 'node:assert/strict'
import { db03Fixture } from './db03-fixture.mjs'

const route = '/api/v1/enterprise/'
test('DB03 企业接入未配置，状态可识别，管理与调用不得绕过授权或假发件', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['enterprise'] })
  await f.start()
  const status = await f.ok(route + 'status', {})
  assert.equal(status.state, 'unconfigured')
  await f.reject(403, 'FORBIDDEN', route + 'policy', { op: 'probe', requestId: 'policy-1' }, 'reader')
  await f.reject(503, 'CAPABILITY_UNAVAILABLE', route + 'policy', { op: 'probe', requestId: 'policy-2' })
  const r = await fetch(f.base + '/api/gateway/dispatch-authorizations/consume', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.ok([401, 403, 503].includes(r.status))
})

import { startEnterprise } from './db03-enterprise-fixture.mjs'

test('AC92 按工具与接入职责分别维护、复核和裁剪，控制面与网关均须授权', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['enterprise'] })
  const [author, owner, reviewer] = f.config.tenants[0].members
  author.permissions = ['enterprise.admin', 'enterprise.tools.manage', 'enterprise.tools.review']
  owner.permissions = ['enterprise.policy.manage', 'enterprise.tools.review']
  reviewer.permissions = ['enterprise.review']
  await startEnterprise(t, f, {
    configure(cfg) {
      const install = cfg.installations[0]
      install.admins.push('reader')
      install.administration = [
        { actor: 'admin', rights: ['tools.manage', 'tools.review', 'policy.manage'] },
        { actor: 'reader', rights: ['policy.manage'] },
        { actor: 'reviewer', rights: ['tools.review', 'policy.review'] },
      ]
    },
  })
  await f.start()
  const read = (actor) => f.ok(route + 'status', {}, actor)
  const admin = await read('admin'),
    settings = await read('reader')
  assert.deepEqual(admin.management.sort(), ['tools.manage', 'tools.review'])
  assert.deepEqual(settings.management, ['policy.manage'])
  for (const key of ['rules', 'pending', 'version', 'issuer', 'packages', 'usage', 'client', 'measurements'])
    assert.ok(!(key in admin), key)
  for (const key of ['tools', 'eligible', 'pendingTools', 'toolVersion']) assert.ok(!(key in settings), key)
  await f.reject(403, 'FORBIDDEN', route + 'catalog', {}, 'admin')
  const policy = route + 'policy'
  const tool = { requestId: 't', op: 'proposeTools', version: 1, tools: admin.tools }
  const rule = { requestId: 'r', op: 'propose', version: 1, rules: settings.rules }
  await f.reject(403, 'FORBIDDEN', policy, rule)
  await f.reject(403, 'FORBIDDEN', policy, tool, 'reader')
  await f.reject(403, 'FORBIDDEN', policy, { requestId: 'check', op: 'probe' })
  await f.reject(400, 'INVALID_REQUEST', policy, { ...tool, rules: settings.rules })
  await f.reject(400, 'INVALID_REQUEST', policy, { ...rule, tools: admin.tools }, 'reader')
  const draft = await f.ok(policy, tool)
  const proposed = await f.ok(policy, rule, 'reader')
  assert.ok(!('rules' in draft) && !('tools' in proposed))
  const a = { requestId: 'at', op: 'approveTools', version: 2, digest: draft.pendingTools.digest }
  const b = { requestId: 'ar', op: 'approve', version: 2, digest: proposed.pending.digest }
  await f.reject(403, 'FORBIDDEN', policy, a)
  await f.reject(403, 'FORBIDDEN', policy, a, 'reader')
  await f.reject(403, 'FORBIDDEN', policy, b)
  await f.reject(403, 'FORBIDDEN', policy, tool, 'reviewer')
  assert.equal((await f.ok(policy, a, 'reviewer')).toolVersion, 2)
  assert.equal((await f.ok(policy, b, 'reviewer')).version, 2)
  await f.stop()
  await f.start()
  assert.equal((await read('admin')).toolVersion, 2)
  assert.equal((await read('reader')).version, 2)
})

test('DB03 网关管理只允许适格人复核，工具和策略分开发布并持久化', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['enterprise'] })
  const s = await startEnterprise(t, f)
  await f.start()
  const status = () => f.ok(route + 'status', {})
  const base = await status()
  assert.deepEqual([base.version, base.toolVersion], [1, 1])
  assert.equal((await f.ok(route + 'status', {}, 'southAdmin')).state, 'unconfigured')
  const visible = await f.ok(route + 'status', {}, 'reader')
  assert.equal(visible.state, 'ready')
  assert.ok(visible.tools.every((x) => x.mode === 'user' && x.enabled))
  assert.ok(!('rules' in visible))
  assert.deepEqual(await f.ok(route + 'catalog', {}), visible)
  assert.ok(visible.tools.every((x) => !('clients' in x)))
  const narrow = base.tools.find((x) => x.mode === 'user' && x.tool === 'stock_availability')
  assert.equal(narrow.enabled, false)
  narrow.enabled = true
  const proposal = { requestId: 'p-1', op: 'proposeTools', version: 1, tools: base.tools }
  const draft = (await f.ok(route + 'policy', proposal)).pendingTools
  assert.equal(draft.version, 2)
  assert.equal((await f.ok(route + 'policy', proposal)).pendingTools.digest, draft.digest)
  const approval = { requestId: 'p-2', op: 'approveTools', version: 2, digest: draft.digest }
  await f.reject(403, 'FORBIDDEN', route + 'policy', approval)
  await f.reject(403, 'FORBIDDEN', route + 'policy', approval, 'reader')
  await f.reject(409, 'SUBMISSION_CONFLICT', route + 'policy', { ...proposal, version: 2 })
  await f.reject(
    409,
    'REVISION_CONFLICT',
    route + 'policy',
    { ...approval, requestId: 'bad', digest: 'x'.repeat(43) },
    'reviewer',
  )
  const active = await f.ok(route + 'policy', approval, 'reviewer')
  assert.deepEqual([active.version, active.toolVersion], [1, 2])
  assert.equal((await f.ok(route + 'policy', approval, 'reviewer')).toolVersion, 2)
  await f.start()
  assert.equal((await status()).toolVersion, 2)
  assert.equal(s.count('dispatch'), 0)
  assert.equal(
    (await f.ok(route + 'status', {}, 'reader')).tools.find((x) => x.tool === 'stock_availability').enabled,
    true,
  )
})

test('T43 同一安装按租户分发工作台请求与网关回验，禁止重复租户、来源或凭据', async (t) => {
  const { join } = await import('node:path')
  const { writeFileSync } = await import('node:fs')
  const { once } = await import('node:events')
  const { createServer } = await import('node:http')
  const { random, basic } = await import('../authorization/support.mjs')
  const f = await db03Fixture(t, { capabilities: ['enterprise'] })
  const sendTo = []
  const deployments = []
  for (const tenant of ['north', 'south']) {
    const clientId = 'workbench',
      gatewayKey = random(),
      callbackKey = random()
    const server = createServer(async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const input = JSON.parse(Buffer.concat(chunks))
      const matched = req.headers.authorization === basic(clientId, gatewayKey) && input.tenant === tenant
      sendTo.push([tenant, matched])
      res.writeHead(matched ? 200 : 403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ state: 'ready', actions: [], tools: [], tenant }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.close()
      server.closeAllConnections()
    })
    deployments.push({
      tenant,
      clientId,
      gatewayKey,
      callbackKey,
      gateway: 'http://127.0.0.1:' + server.address().port,
    })
  }
  const location = (f.env.MIRA_DB03_GATEWAY_CONFIG = join(f.dir, 'enterprise.json'))
  const save = (installations) => writeFileSync(location, JSON.stringify({ installations }), { mode: 0o600 })
  const [n, s] = deployments
  for (const entry of [
    { tenant: n.tenant },
    { tenant: 'unregistered' },
    { gateway: n.gateway },
    { gatewayKey: n.callbackKey },
    { callbackKey: n.gatewayKey },
  ]) {
    save([n, { ...s, ...entry }])
    await f.refuseStart()
  }
  save(deployments)
  await f.start()
  assert.equal((await f.ok(route + 'catalog', {})).tenant, 'north')
  assert.equal((await f.ok(route + 'catalog', {}, 'southAdmin')).tenant, 'south')
  assert.deepEqual(sendTo, [
    ['north', true],
    ['south', true],
  ])
  for (const path of [
    '/api/gateway/events',
    '/api/gateway/dispatch-authorizations/check',
    '/api/gateway/dispatch-authorizations/consume',
  ]) {
    const wrongTenant = await fetch(f.base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: basic(n.clientId, n.callbackKey) },
      body: JSON.stringify(path.endsWith('/events') ? { tenantRef: 'south' } : { tenant: 'south' }),
    })
    assert.equal(wrongTenant.status, 401)
  }
})

test('T43 两租户各自连接独立授权网关、企业目录与库存客户端，审核互不生效', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['enterprise'] })
  const north = await startEnterprise(t, f)
  const south = await startEnterprise(t, f, { tenant: 'south' })
  await f.start()
  const before = await f.ok(route + 'status')
  const other = await f.ok(route + 'status', {}, 'southAdmin')
  assert.equal(before.issuer, north.issuer)
  assert.equal(other.issuer, south.issuer)
  assert.notEqual(before.issuer, other.issuer)
  const external = before.tools.find((r) => r.mode === 'user' && r.tool === 'stock_availability')
  external.enabled = true
  const proposed = await f.ok(route + 'policy', {
    op: 'proposeTools',
    version: 1,
    tools: before.tools,
    requestId: 'scoped',
  })
  const { version, digest } = proposed.pendingTools
  const approve = { op: 'approveTools', version, digest, requestId: 'approve' }
  await f.reject(409, 'REVISION_CONFLICT', route + 'policy', approve, 'southReviewer')
  await f.ok(route + 'policy', approve, 'reviewer')
  await f.start()
  assert.equal(
    (await f.ok(route + 'catalog', {})).tools.some((t) => t.tool === external.tool),
    true,
  )
  assert.equal(
    (await f.ok(route + 'catalog', {}, 'southAdmin')).tools.some((t) => t.tool === external.tool),
    false,
  )
  assert.equal(north.count('dispatch') + south.count('dispatch'), 0)
})

import { approvedOrder } from './db03-tool-samples.mjs'
test('T58 两端与网关的订单复核绑定同一原号，权限收窄后不得沿用原票', async (t) => {
  const { callId, vote, dispatch, s, f } = await approvedOrder(t)
  const { answer: first, review } = await vote('reader')
  assert.deepEqual(review.args, { sku: 'MILK-01', quantity: 1 })
  assert.equal(review.policy.action, 'stock.submit')
  assert.equal(review.policy.reviews, 2)
  assert.ok(!('intentRef' in review))
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal((await dispatch()).status, 403)
  assert.equal((await vote('reviewer')).answer.body.votes, 2)
  const old = await f.ok('/api/v1/onboarding/readResult', { requestId: first.body.requestId }, 'reader')
  assert.deepEqual(old, first.body)
  const status = await f.ok('/api/v1/enterprise/status', {})
  const tools = status.tools.map((t) =>
    t.mode === 'user' && t.tool === 'submit_outbound' ? { ...t, enabled: false } : t,
  )
  const pending = await f.ok('/api/v1/enterprise/policy', {
    op: 'proposeTools',
    version: status.toolVersion,
    tools,
    requestId: 'scope-down',
  })
  await f.ok(
    '/api/v1/enterprise/policy',
    {
      op: 'approveTools',
      version: pending.pendingTools.version,
      digest: pending.pendingTools.digest,
      requestId: 'approved',
    },
    'reviewer',
  )
  assert.ok([403, 409].includes((await dispatch()).status))
  assert.equal(s.count('applications'), 0)
  assert.equal(s.gdb.prepare('SELECT COUNT(*) n FROM onboarding_reviews WHERE call_id=?').get(callId).n, 2)
})
