import { backends } from '../platform/fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workspace } from './workbench.mjs'
import { lookup, portalClient, continueCall, approve, omitCustodyAudience } from './stack.mjs'
import { random, origin, browser, eventually } from './support.mjs'

for (const backend of backends)
  test(
    backend + ' AC28/31/57/60 保持网关热缓存，停业务后端，门户和看板分别授权，恢复后按入口对账',
    async (t) => {
      const redirect = (await origin()) + '/callback'
      const { s, b, f, post, login } = await workspace(t, backend, {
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
            actions: ['stock.read'],
          })
        },
      })
      assert.equal((await b.go(await login())).status, 303)
      const read = async () => {
        const id = random()
        const work = async (op, data = {}) => {
          const r = await post('business', { op, id, ...data })
          assert.equal(r.status, 200)
          return r.data
        }
        const draft = await work('prepare', { action: 'stock.read', args: lookup })
        const r = await work('confirm', { revision: draft.revision })
        if (r.state !== 'waiting') return r
        await approve(b, s, r.url)
        const ready = await work('status')
        return work('continue', { revision: ready.revision })
      }
      assert.equal((await read()).result.available, 120)
      assert.equal(s.count('dispatch'), 1)
      await f.stop()
      const p = await portalClient(s)
      const pending = await p.call('stock_lookup', lookup)
      assert.equal(pending.error?.code, -32042)
      assert.equal(s.count('dispatch'), 1)
      const first = await continueCall(s, p, 'stock_lookup', lookup, {}, pending)
      assert.equal(first.result.result.structuredContent.available, 120)
      assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.available, 120)
      const d = await portalClient(s, true)
      assert.equal((await d.call('stock_lookup', lookup)).result.structuredContent.available, 120)
      assert.equal(s.count('dispatch'), 4)
      const q = await portalClient({ ...s, portal: redirect }, false, true, 'buyer')
      const other = await q.call('stock_lookup', lookup)
      assert.equal(other.error?.code, -32042)
      assert.equal(
        (await continueCall(s, q, 'stock_lookup', lookup, {}, other)).result.result.structuredContent
          .available,
        120,
      )
      const admin = browser()
      for (const command of [
        { action: 'login', account: 'owner', password: s.iamAdmin },
        { action: 'revoke', subject: 'operator', client: 'portal' },
      ]) {
        const addr = s.issuer + '/admin'
        const csrf = (await admin.go(addr)).body.match(/name="csrf" value="([^"]+)"/)[1]
        assert.equal((await admin.go(addr, { csrf, ...command })).status, 303)
      }
      await eventually(() => s.gdb.prepare("SELECT 1 FROM authority WHERE client='portal'").get())
      assert.equal((await p.rpc('tools/call', { name: 'stock_lookup', arguments: lookup })).status, 401)
      assert.equal((await q.call('stock_lookup', lookup)).result.structuredContent.available, 120)
      assert.equal((await d.call('stock_lookup', lookup)).result.structuredContent.available, 120)
      assert.equal(s.count('dispatch'), 7)
      assert.equal(s.wdb.prepare('SELECT count(DISTINCT credential) n FROM dispatch').get().n, 4)
      await f.start()
      assert.equal((await read()).result.available, 120)
      const view = await post('gateway-admin', { op: 'status' })
      assert.equal(view.status, 200)
      const counters = view.data.usage
      assert.deepEqual(
        counters.map((x) => [x.channel, x.sent, x.received, x.cacheHits, x.merged, x.unconfirmed]),
        [
          ['external', 6, 6, 3, 0, 0],
          ['internal', 2, 2, 1, 0, 0],
        ],
      )
      assert.equal(s.count('dispatch'), 8)
      assert.equal(s.count('applications'), 0)
      assert.ok(!JSON.stringify(counters).includes('operator'))
      const measured = Object.fromEntries(view.data.measurements.map((x) => [x.kind, x.count]))
      assert.equal(measured.internal_consume, 2)
      assert.equal(measured.decision, 8)
      assert.equal(measured.warehouse_http, 8)
      assert.equal(measured.resolution, 4)
      assert.equal(measured.hit, 4)
      assert.ok(measured.external_introspection > 6)
      assert.ok(measured.downstream_introspection >= 8)
    },
  )

for (const backend of backends)
  test(backend + ' AC01/13/15/16 内部本人三类预授权包，保管和换票只在第一次实际访问时发生', async (t) => {
    const { config, rules, packageHash } = await import('../../services/gateway/src/config.ts')
    const { browser, sha } = await import('./support.mjs')
    const { DatabaseSync } = await import('node:sqlite')
    const { user } = await import('../platform/fixture.mjs')
    const password = random()
    const packs = ['existing', 'exchange', 'enterprise']
    const { s, b, post, login, base } = await workspace(t, backend, {
      subjects: [{ sub: 'reviewer', actor: 'reviewer' }],
      accounts: [
        { id: 'reviewer', name: '复核人', password, clients: ['workbench'], actions: ['gateway.admin'] },
      ],
      setup(f, c) {
        c.subjects.push({ actor: 'reviewer', sub: 'reviewer' })
        f.config.actors.push(user('org', 'REVIEWER', 'reviewer'))
      },
      identity(cfg, { resource }) {
        cfg.custody = packs.map((adapter) => ({
          id: adapter,
          adapter,
          subject: 'operator',
          application: 'workbench',
          scope: 'stock.read',
          resource,
          client: 'gateway',
          mode: 'user',
          chain: sha(JSON.stringify(['sales', 'workbench'])),
        }))
      },
      configure(cfg) {
        for (const adapter of packs)
          cfg[adapter] = {
            client: cfg.downstream,
            url: cfg.issuer + '/iam/v1/' + (adapter === 'enterprise' ? 'delegations' : 'custody/' + adapter),
          }
        const policy = rules(config(cfg))
        const r = policy.find((x) => x.mode === 'user' && x.action === 'stock.read')
        Object.assign(r, { adapter: 'existing', digest: packageHash('existing') })
        cfg.policy = policy
      },
    })
    const db = new DatabaseSync(s.config.folder + '/authority.sqlite', { readOnly: true })
    t.after(() => db.close())
    const counter = (kind, adapter) =>
      db.prepare('SELECT count(*) n FROM custody_log WHERE kind=? AND approval=?').get(kind, adapter).n
    assert.equal((await b.go(await login())).status, 303)
    assert.equal((await post('gateway-admin', { op: 'probe' })).status, 200)
    assert.equal(db.prepare('SELECT count(*) n FROM custody_log').get().n, 0)
    const reviewer = browser()
    const loginUrl = (await reviewer.go(base + '/api/oidc', {}, {}, true)).data.url
    const callback = await reviewer.login(loginUrl, 'reviewer', password)
    assert.equal((await reviewer.go(callback.href)).status, 303)
    for (const adapter of packs) {
      if (adapter !== 'existing') {
        const view = (await post('gateway-admin', { op: 'status' })).data
        const policy = view.rules
        Object.assign(
          policy.find((x) => x.mode === 'user' && x.action === 'stock.read'),
          { adapter, digest: packageHash(adapter) },
        )
        const proposed = await post('gateway-admin', { op: 'propose', version: view.version, rules: policy })
        assert.equal(proposed.status, 200)
        const { version, digest } = proposed.data.pending
        const r = await reviewer.go(base + '/api/gateway-admin', { op: 'approve', version, digest }, {}, true)
        assert.equal(r.status, 200)
      }
      const url = s.issuer + '/delegations/' + adapter
      const consent = await b.go(url)
      const csrf = consent.body.match(/name="csrf" value="([^"]+)"/)[1]
      assert.equal(
        (await b.go(url, { csrf, account: 'operator', password: s.pw, decision: 'allow' })).status,
        200,
      )
      assert.equal(counter('resolve', adapter), 0)
      assert.equal(counter('issue', adapter), adapter === 'existing' ? 1 : 0)
      if (adapter === 'exchange') {
        const missing = omitCustodyAudience(t, s)
        const id = random()
        const draft = await post('business', { op: 'prepare', action: 'stock.read', id, args: lookup })
        const r = await post('business', { op: 'confirm', id, revision: draft.data.revision })
        missing.mock.restore()
        assert.equal(r.status, 503)
        assert.deepEqual(r.data, { code: 'TARGET_AUTHORIZATION_UNAVAILABLE' })
        assert.equal(
          (await post('business', { op: 'list' })).data.items.find((x) => x.id === id).state,
          'failed',
        )
        assert.equal(counter('issue', adapter), 0)
        assert.equal(s.count('dispatch'), 2)
      }
      for (let i = 0; i < 2; i++) {
        const id = random()
        const draft = await post('business', { op: 'prepare', action: 'stock.read', id, args: lookup })
        const r = await post('business', { op: 'confirm', id, revision: draft.data.revision })
        assert.equal(r.status, 200, adapter)
        assert.equal(r.data.result.available, 120)
      }
      assert.equal(counter('issue', adapter), 1)
      assert.equal(counter('resolve', adapter), adapter === 'exchange' ? 2 : 1)
    }
    assert.equal(s.count('dispatch'), 6)
  })

test('AC27/31/32 两个获批库存工具同域共享短票，提案不生效，撤销后旧目录、旧交互与缓存不可用', async (t) => {
  const { browser } = await import('./support.mjs')
  const { user } = await import('../platform/fixture.mjs')
  const password = random()
  const { s, post, login, b, base } = await workspace(t, 'java', {
    subjects: [{ sub: 'reviewer', actor: 'reviewer' }],
    accounts: [
      { id: 'reviewer', name: '策略复核', password, clients: ['workbench'], actions: ['gateway.admin'] },
    ],
    setup(f, c) {
      c.subjects.push({ sub: 'reviewer', actor: 'reviewer' })
      f.config.actors.push(user('org', 'REVIEWER', 'reviewer'))
    },
  })
  await b.go(await login())
  const review = browser(),
    url = base + '/api/gateway-admin'
  const cb = await review.login(
    (await review.go(base + '/api/oidc', {}, {}, true)).data.url,
    'reviewer',
    password,
  )
  await review.go(cb.href)
  const portal = await portalClient(s),
    r1 = 'stock_lookup',
    r2 = 'stock_availability'
  const list = async () => (await portal.rpc('tools/list')).data.result.tools.map((x) => x.name)
  const publish = async (enable) => {
    const current = (await post('gateway-admin', { op: 'status' })).data
    const tool = current.tools.find((r) => r.mode === 'portal' && r.tool === r2)
    tool.enabled = enable
    const request = { op: 'proposeTools', version: current.toolVersion, tools: current.tools }
    if (enable) {
      const bad = structuredClone(request)
      bad.tools.find((r) => r.mode === 'portal' && r.tool === r2).fields.push('bin')
      assert.notEqual((await post('gateway-admin', bad)).status, 200)
    }
    const proposal = await post('gateway-admin', request)
    assert.equal(proposal.status, 200, JSON.stringify(proposal.data?.code))
    assert.equal((await list()).includes(r2), !enable)
    const { version, digest } = proposal.data.pendingTools
    assert.equal((await review.go(url, { op: 'approveTools', version, digest }, {}, true)).status, 200)
    assert.equal((await list()).includes(r2), enable)
  }
  await publish(true)
  assert.equal(s.count('dispatch'), 0)
  const req = await portal.call(r1, lookup)
  const first = await continueCall(s, portal, r1, lookup, {}, req)
  assert.equal(first.result.result.structuredContent.available, 120)
  const second = await portal.call(r2, { sku: 'TEA-03' })
  assert.deepEqual(second.result.structuredContent, { sku: 'TEA-03', available: 36, unit: '箱' })
  assert.ok(!JSON.stringify(second).includes('B-02-06'))
  assert.equal((await portal.call(r1, { sku: 'OAT-04' })).result.structuredContent.available, 8)
  assert.equal(s.gdb.prepare("SELECT COUNT(*) n FROM audit WHERE kind='issued'").get().n, 1)
  const calls = s.gdb
    .prepare("SELECT source,id,domain FROM calls WHERE state='finished' ORDER BY rowid")
    .all()
  assert.deepEqual(
    calls.map((x) => x.source),
    ['first', 'hit', 'hit'],
  )
  assert.equal(new Set(calls.map((x) => x.id)).size, 3)
  assert.equal(new Set(calls.map((x) => x.domain)).size, 1)
  assert.equal(s.count('dispatch'), 3)
  assert.equal(s.wdb.prepare('SELECT COUNT(DISTINCT credential) n FROM dispatch').get().n, 1)
  const usage = (await post('gateway-admin', { op: 'status' })).data.usage[0]
  assert.deepEqual([usage.sent, usage.received, usage.cacheHits], [3, 3, 2])
  const other = await portalClient(s)
  const waiting = await other.call(r2, lookup)
  const prompt = waiting.error.data.elicitations[0]
  await approve(other.b, s, prompt.url)
  const continuation = { 'Mira-Interaction-Ref': [prompt.elicitationId, 1, 2, random()].join(':') }
  const change = await other.call(r1, lookup, continuation)
  assert.ok(change.result?.isError || change.error)
  await publish(false)
  assert.ok((await portal.call(r2, lookup)).result?.isError)
  assert.ok((await other.call(r2, lookup, continuation)).result?.isError)
  assert.equal((await portal.call(r1, lookup)).result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 4)
})
