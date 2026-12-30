import { stockBinding } from '../platform/db03-tool-samples.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { backends, workspace } from './workbench.mjs'
import { approve, lookup } from './stack.mjs'
import { eventually, random } from './support.mjs'

for (const backend of backends) {
  test(backend + ' AC21/24/74/75 授权等待禁止越过，重复继续只建一单，重启后只读原回执', async (t) => {
    const { b, s, f, login, ok, post, prepareCall } = await workspace(t, backend, {
      tools: [stockBinding('submit_outbound')],
      push: true,
    })
    assert.equal((await b.go(await login())).status, 303)
    const ready = await prepareCall('submit_outbound', { ...lookup, quantity: 1 })
    const api = 'v1/enterprise/'
    const waiting = await ok(api + 'dispatch', ready)
    assert.equal(waiting.status, 'interaction_required')
    const command = { id: waiting.id, requestId: random(), expectedRevision: waiting.revision }
    const early = await post(api + 'continue', command)
    assert.equal(early.status, 409)
    assert.equal(early.data.code, 'AUTHORIZATION_PENDING')
    for (const extra of [
      { leaseId: random() },
      { actor: 'other' },
      { agentId: 'alternate' },
      { args: { ...lookup, quantity: 9 } },
    ])
      assert.equal((await post(api + 'continue', { ...command, ...extra })).status, 400)
    assert.equal(s.count('dispatch'), 0)
    await approve(b, s, waiting.url)
    const attempts = await Promise.all([post(api + 'continue', command), post(api + 'continue', command)])
    const submitted = attempts.find((r) => r.status === 200 && r.data.status === 'enterprise_pending')
    assert.equal(submitted?.data.status, 'enterprise_pending')
    const { operationId } = submitted.data
    for (const response of attempts) {
      if (response.status === 409) continue
      assert.equal(response.status, 200)
      assert.equal(response.data.id, command.id)
      assert.ok(['sending', 'enterprise_pending'].includes(response.data.status))
      assert.equal(response.data.operationId, operationId)
    }
    assert.equal((await ok(api + 'continue', command)).operationId, operationId)
    assert.equal(s.count('dispatch'), 1)
    assert.equal(s.count('applications'), 1)
    await s.decide(operationId, 'approve')
    await s.decide(operationId, 'execute')
    await eventually(() =>
      s.gdb.prepare("SELECT 1 FROM orders WHERE operation=? AND status='done'").get(operationId),
    )
    const receipt = await ok(api + 'receipt', { operationId })
    assert.equal(receipt.status, 'succeeded')
    const before = s.count('dispatch')
    const attemptsBefore = f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_execution_run').get().n)
    await f.start()
    const recovered = await ok(api + 'receipt', { operationId })
    assert.equal(recovered.operationId, operationId)
    assert.equal(recovered.status, 'succeeded')
    assert.equal(s.count('dispatch'), before)
    assert.equal(s.count('applications'), 1)
    assert.equal(s.stock(), 119)
    assert.equal(
      f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_execution_run').get().n),
      attemptsBefore,
    )
  })
}

import { upgradeScenario } from '../platform/db03-upgrades.mjs'
import { bindingKey } from '@mira/contracts/tool-binding'
import { proposal } from './onboarding.mjs'

for (const backend of backends) {
  test(
    'T71 | ' + backend + ' 升级不改变在途单，倒序通知不降级，换路由停在待核，同名重授不恢复旧绑定',
    async (t) => {
      const registrations = []
      let offline = true
      const { f, ok, live, list, publish, begin, advance, frozen } = await upgradeScenario(t, {
        backend,
        observe(path, input) {
          if (path.endsWith('/invocations')) registrations.push(input.registration)
          return !(offline && ['checkUse', 'checkUses'].includes(input.op))
        },
      })
      const original = {
        agentId: 'clerk',
        submissionId: 'running',
        basisId: live.clerk.basisId,
        text: '查询本店库存',
        tool: frozen,
      }
      const submit = () => f.call('/api/jobs', original)
      const titles = () => f.call('/api/v1/agents/available', { basisIds: [original.basisId] })
      assert.equal((await titles()).status, 503)
      assert.equal((await submit()).status, 503)
      offline = false
      const available = await titles()
      assert.equal(available.status, 200)
      assert.deepEqual(
        available.body.items.map((item) => item.basisId),
        [original.basisId],
      )
      const { jobId } = await f.ok('/api/jobs', original)
      offline = true
      const offlineJob = await f.ok('/api/jobs', original)
      assert.equal(offlineJob.jobId, jobId)
      assert.ok(!('selection' in offlineJob))
      offline = false
      const path = '/api/v1/enterprise/'
      const prepare = await f.ok(path + 'prepare', {
        jobId,
        step: 'read',
        ordinal: 1,
        requestId: 'prepare',
        tool: bindingKey(frozen),
        args: { store: 'NB02' },
      })
      await publish()
      const page = await list()
      const pending = await begin(page.items)
      const result = await advance(pending.batchId, 0)
      assert.equal(result.phase, 'created')
      const receipt = await f.ok(path + 'dispatch', {
        id: prepare.id,
        requestId: 'dispatch',
        expectedRevision: prepare.revision,
      })
      assert.equal(receipt.status, 'succeeded')
      assert.deepEqual(receipt.result.rows, [{ sku: 'MILK-01', available: 64 }])
      assert.deepEqual(registrations, [frozen])
      await publish({ ...proposal, operation: 'fresh', path: '/fresh' }, 2)
      const next = await list()
      assert.equal(next.items.length, 1)
      assert.equal(next.items[0].service.to, 3)
      assert.equal(next.items[0].difference, 'route')
      const review = await begin(next.items)
      assert.deepEqual(await advance(review.batchId, 0), {
        batchId: review.batchId,
        slot: 0,
        phase: 'review',
      })
      assert.deepEqual(await advance(pending.batchId, 0), result)
      const policy = path + 'policy'
      const change = async (enabled) => {
        const current = await f.ok(path + 'status', {})
        const rule = current.rules.find((item) => item.mode === 'user' && item.action === 'stock.read')
        rule.enabled = enabled
        const { pending } = await f.ok(policy, {
          requestId: random(),
          op: 'propose',
          version: current.version,
          rules: current.rules,
        })
        await f.ok(
          policy,
          { requestId: random(), op: 'approve', version: pending.version, digest: pending.digest },
          'reviewer',
        )
      }
      await change(false)
      assert.equal((await ok('readResult', { serviceId: 'branches', version: 1 })).canBind, false)
      await change(true)
      const open = await publish(proposal, 3)
      assert.equal(open.canBind, true)
      assert.equal(open.tools[0].approvalRevision, 3)
      assert.equal((await ok('readResult', { serviceId: 'branches', version: 1 })).canUse, false)
      assert.deepEqual((await list()).items, [])
      assert.deepEqual(await advance(pending.batchId, 0), {
        batchId: pending.batchId,
        slot: 0,
        phase: 'denied',
      })
      const rejected = await f.call('/api/jobs', { ...original, submissionId: 'granted-again' })
      assert.ok([403, 404, 409].includes(rejected.status), JSON.stringify(rejected))
      const read = await f.call('/api/v1/jobs/read', { jobId })
      assert.ok([403, 404, 409].includes(read.status), JSON.stringify(read))
      assert.equal(
        f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_job').get().n),
        1,
      )
      assert.deepEqual(registrations, [frozen])
    },
  )
}
