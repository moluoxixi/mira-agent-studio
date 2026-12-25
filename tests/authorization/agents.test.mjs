import { backends } from '../platform/fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { writeFileSync, readFileSync, mkdirSync, renameSync, unlinkSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { workspace } from './workbench.mjs'
import { approve } from './stack.mjs'
import { random, basic, sha } from './support.mjs'
import { startSandboxMock } from '../../platform/tools/aliyun-sandbox/mock.mjs'
import { openTrial } from '../../platform/tools/aliyun-sandbox/trial.mjs'
import {
  configureEnvironments,
  createAgent,
  createEnvironment,
  scopeHash,
} from '../platform/environments-fixture.mjs'
async function setup(t, backend, options = {}) {
  const controller = {
    id: 'runner',
    key: random(),
    grants: ['A', 'B'].map((agentId) => ({
      agentId,
      agentVersion: 1,
      actions: options.actions ?? ['stock.submit'],
      until: Math.floor(Date.now() / 1000) + 300,
    })),
  }
  const { s, f, b, base, post, login } = await workspace(t, backend, {
    setup(f, c) {
      const registry = configureEnvironments(f, backend)
      if (options.single) {
        const suite = registry.data.suites.find((x) => x.suiteId === options.sandbox + '-codex')
        suite.storageMode = options.sandbox === 'opensandbox' ? 'copy' : 'volume'
        suite.storageBackend = options.sandbox === 'opensandbox' ? 'test-node-store' : 'test-agenticfs'
        suite.mountProfile = options.sandbox === 'opensandbox' ? 'test-fast-copy' : 'test-named-volume'
        suite.check.scopeHash = scopeHash(suite)
        registry.save()
      }
      c.controller = controller
    },
  })
  await b.go(await login())
  const ok = async (path, value) => {
    const r = await post(path.replace(/^\/api\//, ''), value)
    assert.equal(r.status, 200, JSON.stringify([path, r.data]))
    return r.data
  }
  const ctrl = async (data, key = controller.key) => {
    const response = await fetch(base + '/api/agent-tools', {
      method: 'POST',
      headers: { authorization: basic(controller.id, key), 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    return { status: response.status, data: await response.json() }
  }
  await createEnvironment({ ok }, 'first', options.sandbox ?? 'opensandbox', 'codex')
  await createEnvironment({ ok }, 'second', 'aliyun', 'dsh')
  await createAgent({ ok }, 'B', 'second')
  await createAgent({ ok }, 'A', 'first', options.single ? [] : [{ agentId: 'B', agentVersion: 1 }])
  const job = await ok('v1/conversations/submit', {
    submissionId: random(),
    agentId: 'A',
    agentVersion: 1,
    text: options.text ?? '请让仓储协作员申请 MILK-01 一箱。',
  })
  const db = new DatabaseSync(f.database)
  t.after(() => db.close())
  const count = (table) => db.prepare('SELECT count(*) n FROM ' + table).get().n
  const request = {
    op: 'propose',
    jobId: job.jobId,
    attempt: job.attempt,
    agentId: options.single ? 'A' : 'B',
    action: 'stock.submit',
    args: { sku: 'MILK-01', quantity: 1 },
    id: random(),
  }
  const release = async (plan, run, overrides = {}) => {
    const path = join(f.dir, 'agent-' + run.runId)
    mkdirSync(path, { recursive: true })
    writeFileSync(
      join(path, 'state.json'),
      JSON.stringify({ job: job.jobId, run: run.runId, binding: run.suiteId }),
    )
    const saved = path + '-saved'
    renameSync(path, saved)
    const checkpoint = sha(readFileSync(join(saved, 'state.json')))
    const releaseRef = sha(JSON.stringify([checkpoint, run.runId, plan.leaseId]))
    return ctrl({
      op: 'release',
      jobId: job.jobId,
      attempt: plan.attempt ?? 1,
      runId: run.runId,
      leaseId: plan.leaseId,
      checkpoint,
      releaseRef,
      ...overrides,
    })
  }
  return { request, job, s, f, b, post, ok, ctrl, db, count, release, controller, login }
}
for (const backend of backends) {
  test(backend + ' AC21/74/75 协作 Agent 按各自环境交接，早到授权、伪造租约、双击继续', async (t) => {
    const { request, s, f, b, post, ok, ctrl, db, count, release, job } = await setup(t, backend)
    assert.notEqual((await ctrl(request, random())).status, 200)
    assert.notEqual((await ctrl({ ...request, completion: 'receipt' })).status, 200)
    assert.notEqual((await ctrl({ ...request, action: 'stock.read', args: { sku: 'MILK-01' } })).status, 200)
    assert.notEqual((await ctrl({ ...request, agentId: 'C' })).status, 200)
    assert.equal(count('m_execution_run'), 0)
    const claimed = await ctrl(request)
    assert.equal(claimed.status, 200, JSON.stringify(claimed.data))
    const plan = claimed.data
    assert.deepEqual(
      plan.runs.map((r) => r.suiteId),
      ['opensandbox-codex', 'aliyun-dsh'],
    )
    assert.equal((await ctrl(request)).data.leaseId, plan.leaseId)
    assert.equal(count('m_delegation'), 1)
    const id = request.id
    const waiting = await ok('business', { op: 'confirm', id, revision: 1 })
    assert.equal(waiting.state, 'waiting')
    await approve(b, s, waiting.url)
    const early = await ok('business', { op: 'status', id })
    assert.equal(early.state, 'waiting')
    assert.equal(early.handoverPending, true)
    assert.equal(early.url, undefined)
    assert.equal((await post('business', { op: 'continue', id, revision: early.revision })).status, 409)
    const released = await release(plan, plan.runs[1])
    assert.equal(released.status, 200, JSON.stringify(released.data))
    assert.equal((await ok('business', { op: 'status', id })).state, 'waiting')
    assert.equal(s.count('dispatch'), 0)
    assert.notEqual(
      (
        await ctrl({
          op: 'release',
          jobId: job.jobId,
          attempt: 1,
          runId: plan.runs[0].runId,
          leaseId: random(),
          checkpoint: random(),
          releaseRef: random(),
        })
      ).status,
      200,
    )
    assert.equal((await release(plan, plan.runs[0])).status, 200)
    assert.equal(count('m_finish_intent'), 2)
    await f.stop()
    await f.start()
    const ready = await ok('business', { op: 'status', id })
    assert.equal(ready.state, 'ready')
    const send = () => post('business', { op: 'continue', id, revision: ready.revision })
    const results = await Promise.all([send(), send()])
    assert.equal(
      results.filter((r) => r.status === 200).length,
      1,
      JSON.stringify(results.map((r) => r.data.code)),
    )
    assert.equal(s.count('applications'), 1)
    assert.equal(s.count('dispatch'), 1)
    assert.equal(count('m_execution_run'), 2)
    assert.equal(count('m_job_attempt'), 1)
    assert.equal(count('m_delegation'), 1)
    assert.equal(db.prepare('SELECT state FROM m_job_wait').get().state, 'consumed')
    assert.equal(db.prepare('SELECT state FROM m_delegation').get().state, 'done')
    assert.equal(db.prepare('SELECT state FROM m_job_attempt').get().state, 'done')
    assert.equal(s.stock(), 120)
    assert.equal((await ok('v1/conversations/list', {})).items[0].state, 'done')
    const item = (await ok('business', { op: 'list' })).items[0]
    assert.equal(item.jobId, job.jobId)
    assert.equal(item.agentId, 'B')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  })
}
for (const backend of backends) {
  for (const end of ['cancel', 'logout'])
    test(backend + ' AC75 ' + end + ' 后允许原控制端完成交接，但不能继续发件', async (t) => {
      const { request, post, ok, ctrl, db, release, job, s } = await setup(t, backend)
      const plan = (await ctrl(request)).data
      const waiting = await ok('business', { op: 'confirm', id: request.id, revision: 1 })
      if (end === 'logout') await ok('logout', {})
      else
        assert.equal(
          (await ok('business', { op: 'cancel', id: request.id, revision: waiting.revision })).state,
          'cancelled',
        )
      assert.notEqual((await ctrl(request)).status, 200)
      for (const run of plan.runs) assert.equal((await release(plan, run)).status, 200)
      assert.equal(db.prepare('SELECT state FROM m_job_attempt').get().state, 'cancelled')
      assert.equal(db.prepare('SELECT state FROM m_job_wait').get().state, 'cancelled')
      assert.notEqual(
        (await post('business', { op: 'continue', id: request.id, revision: waiting.revision })).status,
        200,
      )
      assert.equal(s.count('dispatch'), 0)
      assert.equal(s.count('applications'), 0)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    })
}

async function execute({ ok, b, s }, id) {
  const wait = await ok('business', { op: 'confirm', id, revision: 1 })
  assert.equal(wait.state, 'waiting')
  await approve(b, s, wait.url)
  const ready = await ok('business', { op: 'status', id })
  assert.equal(ready.state, 'ready')
  return ok('business', { op: 'continue', id, revision: ready.revision })
}
for (const backend of backends)
  for (const sandbox of ['aliyun', 'opensandbox']) {
    test(
      backend + ' ' + sandbox + ' · AC24/BA49 保存正式回执后重启，原人只补办结，无新运行、取票和出库',
      async (t) => {
        const context = await setup(t, backend, {
          single: true,
          sandbox,
          text: '申请 MILK-01 一箱，等回执后办结。',
        })
        const { s, request, ctrl, release, ok, b, f, post, login, count, db } = context
        const id = request.id
        const claimed = await ctrl({ ...request, completion: 'receipt' })
        assert.equal(claimed.status, 200, JSON.stringify(claimed.data))
        const plan = claimed.data
        assert.equal(plan.runs.length, 1)
        assert.equal(plan.runs[0].suiteId, sandbox + '-codex')
        assert.notEqual((await ctrl(request)).status, 200)
        assert.equal((await release(plan, plan.runs[0])).status, 200)
        const submitted = await execute(context, id)
        assert.equal(submitted.result.status, 'pending')
        assert.equal(submitted.answer, 'awaiting_receipt')
        const command = { op: 'complete', id, revision: submitted.revision }
        assert.notEqual((await post('business', command)).status, 200)
        const op = submitted.operationId
        await s.decide(op, 'approve')
        assert.equal(s.stock(), 120)
        assert.notEqual((await post('business', command)).status, 200)
        await s.decide(op, 'execute')
        assert.equal(s.stock(), 119)
        const query = await ok('business', {
          op: 'prepare',
          id: random(),
          action: 'stock.receipt',
          args: { operationId: op },
        })
        const receipt = await execute(context, query.id)
        assert.equal(receipt.result.after, 119)
        assert.equal((await ok('business', { op: 'status', id })).answer, 'available')
        assert.equal(db.prepare('SELECT state FROM m_job_attempt').get().state, 'paused')
        await f.stop()
        await f.start()
        await ok('logout', {})
        await b.go(await login())
        const counters = () => [
          s.stock(),
          s.count('applications'),
          s.count('dispatch'),
          count('m_execution_run'),
          count('m_job_attempt'),
          s.gdb.prepare("SELECT count(*) AS n FROM audit WHERE kind='issued'").get().n,
        ]
        const before = counters()
        assert.deepEqual(before, [119, 1, 2, 1, 1, 2])
        assert.equal((await post('business', { ...command, revision: 1 })).status, 409)
        assert.notEqual((await post('business', { ...command, receipt: 'invented' })).status, 200)
        for (let i = 0; i < 2; i++) {
          const done = await ok('business', command)
          assert.equal(done.answer, 'closed')
          assert.equal(done.result.receipt, receipt.result.receipt)
          assert.equal(done.operationId, op)
        }
        assert.equal(db.prepare('SELECT state FROM m_job_attempt').get().state, 'done')
        assert.equal((await ok('v1/conversations/list', {})).items[0].state, 'done')
        assert.deepEqual(counters(), before)
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
      },
    )
  }

// Aliyun's existing local HTTP volume service and the isolated guest-copy
// profile are acceptance fixtures. Neither is provider performance evidence.
async function checkpointFixture(t, sandbox, f, job) {
  const workspaceId = job.sessionId
  const disk = join(f.dir, 'trusted')
  mkdirSync(disk, { mode: 0o700 })
  let trial
  if (sandbox === 'aliyun') {
    const mock = await startSandboxMock({ teams: 1 })
    t.after(() => mock.close())
    trial = openTrial({ apiUrl: mock.apiUrl, apiKey: mock.keys[0], templateID: 'template-aliyun' })
  }
  return async (runId) => {
    const instanceId = random(),
      guest = join(f.dir, 'guest-' + instanceId)
    mkdirSync(guest, { mode: 0o700 })
    const file = join(guest, 'session.json')
    const box = await trial?.create({ runId, instanceId, workspaceId })
    const path = (id) => join(disk, id + '.snapshot')
    return {
      instanceId,
      async restore(id, digest) {
        const bytes = trial ? await trial.read(box, workspaceId, id) : readFileSync(path(id))
        assert.equal(sha(bytes), digest)
        writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
        return JSON.parse(readFileSync(file, 'utf8'))
      },
      async finish(doc) {
        const data = Buffer.from(JSON.stringify(doc))
        writeFileSync(file, data, { mode: 0o600 })
        if (trial) {
          await trial.save(box, workspaceId, runId, data)
          await trial.terminate(box)
          await assert.rejects(trial.read(box, workspaceId, runId))
        } else writeFileSync(path(runId), data, { flag: 'wx', mode: 0o600 })
        unlinkSync(file)
        assert.deepEqual(readdirSync(guest), [])
        return sha(data)
      },
    }
  }
}
for (const backend of backends)
  for (const sandbox of ['aliyun', 'opensandbox']) {
    test(
      backend + ' ' + sandbox + ' · AC24 原绑定恢复后用新租约再查，恢复零取票，旧证明不能发件',
      async (t) => {
        const context = await setup(t, backend, {
          single: true,
          sandbox,
          actions: ['stock.read'],
          text: '继续盘点，请按工作区里的商品编码查库存。',
        })
        const { s, ctrl, post, f, count, job, db } = context
        const allocate = await checkpointFixture(t, sandbox, f, job)
        const req = { ...context.request, action: 'stock.read', args: { sku: 'MILK-01' } }
        const before = await ctrl(req)
        assert.equal(before.status, 200)
        const plan = before.data,
          old = plan.runs[0].runId
        const first = await allocate(old)
        const session = {
          sessionId: job.sessionId,
          jobId: job.jobId,
          suite: plan.runs[0].suiteId,
          sku: req.args.sku,
        }
        const checkpoint = await first.finish(session),
          releaseRef = sha(JSON.stringify([checkpoint, old, plan.leaseId]))
        const handover = {
          op: 'release',
          jobId: job.jobId,
          attempt: 1,
          runId: old,
          leaseId: plan.leaseId,
          checkpoint,
          releaseRef,
        }
        assert.equal((await ctrl(handover)).data.complete, true)
        await f.stop()
        await f.start()
        const resume = { task: req.id, runId: old, checkpoint, releaseRef }
        const second = { ...req, id: random(), attempt: 2, resume }
        for (const invalid of [
          { args: { sku: 'OAT-04' } },
          { resume: { ...resume, checkpoint: random() } },
          { action: 'stock.submit', args: { ...req.args, quantity: 1 } },
        ])
          assert.notEqual((await ctrl({ ...second, ...invalid })).status, 200)
        assert.equal(count('m_job_attempt'), 1)
        const next = await ctrl(second)
        assert.equal(next.status, 200, JSON.stringify(next.data))
        assert.equal((await ctrl(second)).data.leaseId, next.data.leaseId)
        const run = next.data.runs[0],
          runId = run.runId
        assert.notEqual(runId, old)
        assert.equal(run.environmentId, plan.runs[0].environmentId)
        assert.equal(run.environmentVersion, plan.runs[0].environmentVersion)
        assert.equal(run.suiteId, session.suite)
        const current = await allocate(runId)
        assert.notEqual(current.instanceId, first.instanceId)
        const loaded = await current.restore(old, checkpoint)
        assert.deepEqual(loaded, session)
        for (const id of [req.id, second.id])
          assert.notEqual((await post('business', { op: 'confirm', id, revision: 1 })).status, 200)
        const ack = {
          op: 'restored',
          jobId: job.jobId,
          attempt: 2,
          checkpoint,
          runId,
          leaseId: next.data.leaseId,
          instanceId: current.instanceId,
        }
        assert.notEqual((await ctrl({ ...ack, leaseId: plan.leaseId })).status, 200)
        assert.notEqual((await ctrl({ ...ack, checkpoint: random() })).status, 200)
        assert.equal((await ctrl(ack)).status, 200)
        assert.equal((await ctrl(ack)).status, 200)
        assert.notEqual((await ctrl({ ...ack, instanceId: random() })).status, 200)
        assert.equal(s.gdb.prepare('SELECT COUNT(*) n FROM calls').get().n, 0)
        assert.equal(s.count('dispatch'), 0)
        assert.equal((await ctrl(handover)).status !== 200, true)
        const saved = await current.finish({ ...loaded, calculated: true })
        assert.equal(
          (
            await ctrl({
              ...handover,
              attempt: 2,
              runId,
              leaseId: ack.leaseId,
              checkpoint: saved,
              releaseRef: sha(JSON.stringify([saved, runId, ack.leaseId])),
            })
          ).data.complete,
          true,
        )
        const result = await execute(context, second.id)
        assert.equal(result.result.available, 120)
        assert.equal(count('m_job_attempt'), 2)
        assert.equal(count('m_execution_run'), 2)
        assert.equal(s.count('dispatch'), 1)
        assert.equal(s.gdb.prepare("SELECT count(*) n FROM audit WHERE kind='issued'").get().n, 1)
        assert.equal(db.prepare('SELECT successor FROM m_job_attempt WHERE attempt=1').get().successor, 2)
        assert.equal(db.prepare('SELECT state FROM m_job_attempt WHERE attempt=2').get().state, 'done')
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
      },
    )
  }
