import { stockBinding } from '../platform/db03-tool-samples.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workspace, reviewWorkspace, backends } from './workbench.mjs'
import { lookup, portalClient, continueCall, approve } from './stack.mjs'
import { random, origin, browser, eventually } from './support.mjs'

for (const backend of backends)
  test(
    backend + ' AC28/31/57/60 保持网关热缓存，停业务后端，门户和看板分别授权，恢复后按入口对账',
    async (t) => {
      const redirect = (await origin()) + '/callback'
      const { s, b, f, post, login, prepareCall, ok } = await workspace(t, backend, {
        tools: [stockBinding('stock_lookup')],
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
        const first = await ok('v1/enterprise/dispatch', await prepareCall())
        if (first.status === 'succeeded') return first
        assert.equal(first.status, 'interaction_required')
        await approve(b, s, first.url)
        return ok('v1/enterprise/continue', {
          id: first.id,
          expectedRevision: first.revision,
          requestId: random(),
        })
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
      const view = await post('v1/enterprise/status')
      assert.equal(view.status, 200)
      const counters = view.data.usage
      assert.deepEqual(
        counters.map((x) => [x.channel, x.sent, x.received, x.cacheHits, x.merged, x.unconfirmed]),
        [
          ['external', 6, 6, 3, 0, 0],
          // Each job has its own grant chain. A new job may not borrow the previous job’s ticket.
          ['internal', 2, 2, 0, 0, 0],
        ],
      )
      assert.equal(s.count('dispatch'), 8)
      assert.equal(s.count('applications'), 0)
      assert.ok(!JSON.stringify(counters).includes('operator'))
      const measured = Object.fromEntries(view.data.measurements.map((x) => [x.kind, x.count]))
      assert.equal(measured.internal_consume, 2)
      assert.equal(measured.decision, 8)
      assert.equal(measured.warehouse_http, 8)
      assert.equal(measured.resolution, 5)
      assert.equal(measured.hit, 3)
      assert.ok(measured.external_introspection > 6)
      assert.ok(measured.downstream_introspection >= 8)
    },
  )

for (const backend of backends)
  test(
    backend + ' AC27/31/32 两个获批库存工具同域共享短票，提案不生效，撤销后旧目录、旧交互与缓存不可用',
    async (t) => {
      const { s, author, reviewer } = await reviewWorkspace(t, backend)
      const portal = await portalClient(s),
        r1 = 'stock_lookup',
        r2 = 'stock_availability'
      const list = async () => (await portal.rpc('tools/list')).data.result.tools.map((x) => x.name)
      const publish = async (enable) => {
        const current = (await author({ op: 'status' })).data
        const tool = current.tools.find((r) => r.mode === 'portal' && r.tool === r2)
        tool.enabled = enable
        const request = { op: 'proposeTools', version: current.toolVersion, tools: current.tools }
        if (enable) {
          const bad = structuredClone(request)
          bad.tools.find((r) => r.mode === 'portal' && r.tool === r2).fields.push('bin')
          assert.notEqual((await author(bad)).status, 200)
        }
        const proposal = await author(request)
        assert.equal(proposal.status, 200, JSON.stringify(proposal.data?.code))
        assert.equal((await list()).includes(r2), !enable)
        const { version, digest } = proposal.data.pendingTools
        assert.equal((await reviewer({ op: 'approveTools', version, digest })).status, 200)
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
      const usage = (await author({ op: 'status' })).data.usage[0]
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
    },
  )
