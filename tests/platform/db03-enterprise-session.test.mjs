import { stockBinding } from './db03-tool-samples.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentId, allow, baseConfig, journey, readyRelease } from './db03-journey.mjs'
import { startEnterprise } from './db03-enterprise-fixture.mjs'
import { browser, eventually } from '../authorization/support.mjs'

const api = '/api/v1/enterprise/'

for (const withNumber of [true, false])
  test(
    'T09/T24 首次授权不等于提交，退出后原单仍收企业推送，重新登录按原号查单 · ' +
      (withNumber ? '事件附仓储回执号' : '旧事件待核后补票号'),
    { timeout: 120000 },
    async (t) => {
      let enterprise
      const { f } = await journey(t, {
        capabilities: ['jobs', 'enterprise'],
        async setup(f) {
          allow(f, 'reader', 'agents', 'decide')
          const employee = f.config.tenants[0].members.find((item) => item.actor === 'admin')
          enterprise = await startEnterprise(t, f, {
            oidc: true,
            configure(cfg) {
              cfg.installations[0].receiptIds = withNumber
            },
            actions: ['app.enter', ...employee.permissions],
          })
        },
      })
      const { basisId } = await readyRelease(f, {
        config: { ...baseConfig, tools: ['submit_outbound'].map(stockBinding) },
        fields: ['text', 'tools'],
        second: 'reader',
      })
      const session = browser()
      const call = (path, input = {}) => session.go(f.base + path, input, { 'X-Mira-Space': 'sales' }, true)
      const post = async (path, input = {}) => {
        const response = await call(path, input)
        assert.equal(response.status, 200, path + ' ' + (response.data?.code ?? ''))
        return response.data
      }
      async function signIn() {
        const start = await post('/api/oidc', { tenant: 'north', returnTo: 'business' })
        const callback = await session.login(start.url, enterprise.subject, enterprise.pw)
        assert.equal((await session.go(callback.href)).status, 303)
        assert.equal((await post('/api/v1/session')).actor, 'admin')
      }

      await signIn()
      const initial = enterprise.stock()
      const tool = 'submit_outbound'
      const first = {
        agentId,
        basisId,
        tool: stockBinding(tool),
        submissionId: 'one',
        text: '只出一盒',
      }
      const selection = (await post('/api/v1/agents/available')).items.find((row) => row.basisId === basisId)
      assert.ok(selection)
      for (const [input, code] of [
        [first, 'ROUTE_REQUIRED'],
        [{ ...first, selection: { ...selection, payer: 'source' } }, 'ROUTE_CHANGED'],
      ]) {
        const rejected = await call('/api/jobs', input)
        assert.equal(rejected.status, 409)
        assert.equal(rejected.data.code, code)
      }
      assert.equal((await post('/api/v1/jobs/list')).items.length, 0)
      const checkedInput = { ...first, selection }
      const accepted = await post('/api/jobs', checkedInput)
      const { jobId } = accepted
      assert.deepEqual(accepted.selection, selection)
      assert.deepEqual(await post('/api/jobs', checkedInput), accepted)
      const conflict = await call('/api/jobs', { ...first, selection: { ...selection, payer: 'source' } })
      assert.equal(conflict.status, 409)
      assert.equal(conflict.data.code, 'SUBMISSION_CONFLICT')
      const prepared = await post(api + 'prepare', {
        requestId: 'initial',
        jobId,
        tool,
        ordinal: 1,
        step: 'stock',
        args: { sku: 'MILK-01', quantity: 1 },
      })
      const { id } = prepared
      assert.deepEqual((await post(api + 'todo', {})).items, [{ jobId, tool, state: 'confirm' }])
      const ready = await post(api + 'confirm', {
        id,
        requestId: 'confirm',
        decision: 'confirm',
        expectedRevision: prepared.revision,
      })
      const waiting = await post(api + 'dispatch', {
        id,
        requestId: 'send',
        expectedRevision: ready.revision,
      })
      assert.equal(waiting.status, 'interaction_required')
      const resume = { id, requestId: 'continue', expectedRevision: waiting.revision }
      const tooSoon = await call(api + 'continue', resume)
      assert.equal(tooSoon.status, 409)
      assert.equal(tooSoon.data.code, 'AUTHORIZATION_PENDING')
      await enterprise.authorize(waiting.url)
      assert.equal(enterprise.count('dispatch'), 0)
      const submitted = await post(api + 'continue', resume)
      const { operationId } = submitted
      assert.equal(submitted.status, 'enterprise_pending')
      assert.equal(enterprise.stock(), initial)
      assert.ok((await post('/api/logout', { enterprise: false })).local)
      for (const [route, input] of [
        ['todo', {}],
        ['continue', resume],
        ['receipt', { operationId }],
      ]) {
        assert.equal((await call(api + route, input)).status, 401)
      }
      await f.reject(404, 'NOT_VISIBLE', api + 'receipt', { operationId }, 'reader')
      const deliveries = []
      let acknowledge = !withNumber
      const request = globalThis.fetch
      t.mock.method(globalThis, 'fetch', async (url, init) => {
        if (String(url) !== f.base + '/api/gateway/events' || typeof init.body !== 'string')
          return request(url, init)
        const body = JSON.parse(init.body)
        if (body.kind !== 'done') return request(url, init)
        deliveries.push(body)
        // An in-flight attempt already counted in seen must still lose its acknowledgement.
        if (acknowledge) return request(url, init)
        const result = await request(url, init)
        await result.arrayBuffer()
        return new Response('', { status: 503 })
      })
      await enterprise.decide(operationId, 'approve')
      await enterprise.decide(operationId, 'execute')
      const state = () =>
        f.sql((db) => db.prepare('SELECT state FROM m_job WHERE job_id=?').get(jobId)?.state)
      await eventually(() => state() === (withNumber ? 'receipt' : 'unknown'))
      assert.equal(
        f.sql((db) => db.prepare('SELECT count(*) n FROM m_enterprise_receipt').get().n),
        withNumber ? 1 : 0,
      )
      assert.equal(enterprise.stock(), initial - 1)
      await f.stop()
      await f.start()
      await signIn()
      assert.equal(state(), withNumber ? 'receipt' : 'unknown')
      const receipt = await post(api + 'receipt', { operationId })
      assert.equal(receipt.id, id)
      assert.equal(receipt.businessStatus, 'done')
      assert.equal(receipt.status, 'succeeded')
      const receiptId = JSON.parse(
        enterprise.gdb.prepare('SELECT fact FROM orders WHERE operation=?').get(operationId).fact,
      ).receipt
      assert.ok(receiptId && receiptId !== operationId && receiptId !== id)
      assert.equal(receipt.receiptId, receiptId)
      assert.deepEqual(await post(api + 'receipt', { receiptId }), receipt)
      const audits = f.sql((db) =>
        db
          .prepare(
            "SELECT action,actor FROM m_audit_event WHERE action LIKE 'enterprise.receipt.%' ORDER BY action",
          )
          .all(),
      )
      assert.deepEqual(
        audits.map(({ action, actor }) => [action, actor]),
        [
          ['enterprise.receipt.operationId', 'admin'],
          ['enterprise.receipt.receiptId', 'admin'],
        ],
      )
      await f.reject(404, 'NOT_VISIBLE', api + 'receipt', { receiptId }, 'reader')
      assert.equal((await call(api + 'receipt', { receiptId: id })).status, 404)
      assert.equal((await call(api + 'receipt', { receiptId, operationId })).status, 400)
      assert.deepEqual((await post(api + 'todo', {})).items, [{ jobId, tool, state: 'receipt' }])
      if (withNumber) {
        const narrow = async (version, enabled) => {
          const { tools } = await f.ok(api + 'status', {})
          const query = tools.find((entry) => entry.tool === 'get_outbound' && entry.mode === 'user')
          query.enabled = enabled
          query.fields = ['operationId', 'status', 'revision']
          const { pendingTools } = await f.ok(api + 'policy', {
            op: 'proposeTools',
            requestId: 'p' + version,
            tools,
            version,
          })
          await f.ok(
            api + 'policy',
            {
              op: 'approveTools',
              requestId: 'a' + version,
              version: pendingTools.version,
              digest: pendingTools.digest,
            },
            'reviewer',
          )
        }
        const before = await post('/api/v1/budget/balance')
        await narrow(1, true)
        const seen = deliveries.length
        acknowledge = true
        await eventually(() => deliveries.length > seen)
        assert.ok(seen > 0)
        assert.deepEqual(deliveries.at(-1), deliveries[0], '丢回执后转发同一事实，不能用新授权改写历史投递')
        await eventually(
          () =>
            enterprise.gdb.prepare('SELECT confirmed FROM outbox WHERE id=?').get(deliveries[0].eventId)
              ?.confirmed,
        )
        const progress = await post(api + 'receipt', { operationId })
        assert.equal(progress.businessStatus, 'done')
        assert.ok(!('receiptId' in progress))
        assert.deepEqual(progress.args, {})
        assert.equal((await call(api + 'receipt', { receiptId })).status, 403)
        await narrow(2, false)
        for (const input of [{ id }, { operationId }, { receiptId }])
          assert.equal((await call(api + 'receipt', input)).status, 403)
        assert.equal((await post('/api/v1/budget/balance')).spentE8, before.spentE8)
        assert.equal(enterprise.stock(), initial - 1)
      } else {
        await enterprise.gateway.close()
        const offline = await call(api + 'receipt', { receiptId })
        assert.equal(offline.status, 503)
        assert.equal(offline.data.code, 'RECEIPT_AUTHORITY_UNAVAILABLE')
        assert.ok(!JSON.stringify(offline.data).includes(receiptId))
      }
      assert.equal(enterprise.count('dispatch'), 1)
    },
  )
