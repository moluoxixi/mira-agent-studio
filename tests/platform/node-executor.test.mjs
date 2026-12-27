import test from 'node:test'
import assert from 'node:assert/strict'
import { db03Fixture } from './db03-fixture.mjs'
import { runNode, queueTestRun, runtimeFaults } from './db03-runtime-helper.mjs'
import { join } from 'node:path'
import { readdirSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'

for (const point of ['observe', 'renew', 'freeze', 'save', 'stopped'])
  test('SA17/22 · an interrupted Fast worker is recovered once at ' + point, async (t) => {
    const f = await db03Fixture(t, { capabilities: ['runtime'] })
    await f.start()
    const api = '/api/v1/runtime/'
    const jobId = await queueTestRun(f, 'E3', 'stock', 'What was saved?', 'stock=4')
    let worker, old
    const calls = []
    const local = await runtimeFaults(t, f, {
      reject(op, data) {
        calls.push(op)
        if (op === 'observe') old = data.ticket
        if (point === 'renew' && op === 'renew') return true
        if (!(
          (op === 'observe' && point === 'observe') ||
          (op === 'release' && !data.dispatch && point === 'stopped')
        ))
          return false
        worker.kill('SIGKILL')
        return true
      },
      async drop(op, _payload, response) {
        if (point === 'renew' && op === 'generate') {
          // Interrupt a partial body, before the original transport deadline.
          response.writeHead(200, { 'Cache-Control': 'no-store' })
          response.write('{"answer":')
          const closed = once(response, 'close')
          worker.send('advance')
          await closed
          return true
        }
        if (op !== point || op === 'observe') return false
        worker.kill('SIGKILL')
        return true
      },
    })
    await assert.rejects(
      runNode(local, 'node', jobId, undefined, false, {
        advanceClock: point === 'renew',
        onSpawn: (child) => {
          worker = child
        },
      }),
      /executor failed/,
    )
    assert.ok(old)
    if (point === 'renew') {
      assert.equal(worker.exitCode, 1)
      assert.deepEqual(calls.slice(calls.indexOf('generate')), ['generate', 'renew'])
    }
    assert.equal(readdirSync(join(f.dir, 'compute')).length, 1)
    assert.deepEqual(await f.ok(api + 'status', { sweep: true, provider: 'fast' }, 'node2'), {
      state: 'idle',
    })
    f.sql(
      (db) =>
        db
          .prepare('UPDATE m_instance_lease SET expires_ms=? WHERE instance_id=?')
          .run(Date.now() - 1, old.instanceId),
      false,
    )
    const due = await f.ok(api + 'status', { sweep: true, provider: 'fast' }, 'node2')
    assert.equal(due.state, 'reclaim')
    assert.deepEqual(await f.ok(api + 'status', { sweep: true, provider: 'aliyun' }, 'node2'), {
      state: 'idle',
    })
    const result = await runNode(f, 'node2')
    const delivered = ['save', 'stopped'].includes(point)
    assert.equal(result.state, delivered ? 'done' : 'aborted')
    await f.reject(409, 'STALE_RUNTIME_LEASE', api + 'status', { ticket: old }, 'node')
    assert.equal((await f.ok(api + 'inspect')).resources[0].state, 'released')
    assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
    assert.deepEqual(await runNode(f, 'node'), { state: 'idle' })
    assert.equal(
      f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_runtime_instance').get().n),
      1,
    )
    assert.equal(
      f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_checkpoint').get().n),
      delivered ? 1 : 0,
    )
    assert.deepEqual(readdirSync(join(f.dir, 'compute')), [])
  })

test('T36 · 1200 seconds of dual leases and one takeover after a lost save receipt', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['runtime'] })
  await f.start()
  const api = '/api/v1/runtime/'
  const jobId = await queueTestRun(f, 'E3', 'long', 'inventory', 'stock=6')
  let worker, ticket, generation, deadline
  const calls = []
  const wallClock = process.env.MIRA_TEST_DB03_WALL === '1'
  // Move the run and all three expiry clocks together. Only the control plane can renew a lease.
  const advance = (ms) =>
    f.sql((db) => {
      db.exec('BEGIN IMMEDIATE')
      db.prepare(
        'UPDATE m_execution_run SET started_ms=started_ms-?,deadline_ms=deadline_ms-? WHERE run_id=?',
      ).run(ms, ms, ticket.runId)
      db.prepare('UPDATE m_provider_resource SET expires_ms=expires_ms-? WHERE holder_id=?').run(
        ms,
        ticket.instanceId,
      )
      db.prepare('UPDATE m_job_lease SET expires_ms=expires_ms-? WHERE run_id=?').run(ms, ticket.runId)
      db.prepare('UPDATE m_instance_lease SET expires_ms=expires_ms-? WHERE instance_id=?').run(
        ms,
        ticket.instanceId,
      )
      db.exec('COMMIT')
    }, false)
  const local = await runtimeFaults(t, f, {
    reject(op, data) {
      calls.push(op)
      if (op === 'observe') ticket = data.ticket
      if (op === 'mount') deadline = data.expiresAt
      if (op === 'renew' && !wallClock) advance(25000)
      if (op === 'generate') generation = data
    },
    async drop(op) {
      if (op === 'generate') {
        if (wallClock) await wait(1128000, undefined, { ref: false })
        else {
          const renewed = once(worker, 'message')
          worker.send('advance')
          await renewed
        }
      }
      if (op === 'save') return worker.kill('SIGKILL')
    },
  })
  await assert.rejects(
    runNode(local, 'node', jobId, undefined, false, {
      advanceClock: !wallClock,
      wallClock,
      onSpawn: (child) => {
        worker = child
      },
    }),
    /executor failed/,
  )
  assert.equal(worker.signalCode, 'SIGKILL')
  assert.equal(calls.filter((op) => op === 'renew').length, 45)
  for (const op of ['claim', 'observe', 'mount', 'generate', 'freeze', 'save'])
    assert.equal(calls.filter((item) => item === op).length, 1)
  const active = () =>
    f.sql((db) => db.prepare('SELECT * FROM runtime_active WHERE run_id=?').get(ticket.runId))
  const saved = active()
  assert.equal(deadline - saved.deadline_ms, wallClock ? 0 : 1125000)
  assert.equal(saved.state, 'releasing')
  assert.equal(saved.version, 0)
  assert.equal(saved.job_until, saved.deadline_ms)
  assert.equal(saved.instance_until, saved.deadline_ms)
  assert.equal(saved.expires_ms, saved.deadline_ms)
  assert.ok(saved.deadline_ms > Date.now())
  assert.deepEqual(await runNode(f, 'node2'), { state: 'idle' })
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
  if (wallClock) await wait(Math.max(0, deadline - Date.now() + 250))
  else advance(75000)
  await f.start()
  await f.reject(409, 'STALE_RUNTIME_LEASE', api + 'renew', { requestId: 'late', ticket }, 'node')
  assert.equal((await runNode(f, 'node2')).state, 'done')
  await f.reject(409, 'STALE_RUNTIME_LEASE', api + 'status', { ticket }, 'node')
  await f.reject(
    409,
    'STALE_RUNTIME_LEASE',
    api + 'generate',
    { ...generation, requestId: 'late-generate' },
    'node',
  )
  assert.deepEqual(await runNode(f, 'node'), { state: 'idle' })
  const done = active()
  assert.equal(deadline - done.deadline_ms, wallClock ? 0 : 1200000)
  assert.equal(done.allocation_id, saved.allocation_id)
  assert.equal(done.provider_receipt, saved.provider_receipt)
  assert.equal(done.node_id, 'node2')
  assert.equal(done.job_epoch, ticket.jobEpoch + 1)
  assert.equal(done.instance_epoch, ticket.instanceEpoch + 1)
  assert.equal(done.state, 'released')
  assert.equal(done.version, 1)
  assert.equal((await f.ok(api + 'inspect', { jobId })).answer, '6')
  const bill = await f.ok('/api/v1/budget/balance')
  assert.deepEqual([bill.heldE8, bill.spentE8], [0, 60])
  f.sql((db) => {
    const run = db.prepare('SELECT started_ms,deadline_ms FROM m_execution_run').get()
    assert.equal(run.deadline_ms - run.started_ms, 1200000)
    assert.ok(done.instance_end >= run.deadline_ms)
    for (const table of [
      'm_runtime_instance',
      'm_runtime_turn',
      'm_checkpoint',
      'm_release_intent',
      'm_usage_report',
      'm_settlement',
    ])
      assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 1, table)
    assert.equal(
      db.prepare('SELECT count(*) AS n FROM m_capacity_claim WHERE released_ms IS NULL').get().n,
      0,
    )
  })
  assert.deepEqual(readdirSync(join(f.dir, 'compute')), [])
  if (wallClock)
    t.diagnostic(
      'WALL-LOCAL ' +
        JSON.stringify({
          backend: f.backend,
          renewals: calls.filter((op) => op === 'renew').length,
          elapsedMs: done.instance_end - (deadline - 1200000),
          owner: done.node_id,
          version: done.version,
          spentE8: bill.spentE8,
          heldE8: bill.heldE8,
        }),
    )
})

test('SA17 · independent executor uses a signed DB03 grant without a Docker daemon', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['runtime'] })
  await f.start()
  assert.deepEqual(await runNode(f), { state: 'idle' })
  const runtime = '/api/v1/runtime/'
  await f.ok(runtime + 'configure', {
    requestId: 'setup',
    suiteId: 'E3',
    expectedRevision: 0,
    timeoutSeconds: 1200,
    saveReserveSeconds: 60,
    idleDestroySeconds: 0,
  })
  const { jobId } = await f.ok(runtime + 'enqueue', {
    requestId: 'start',
    suiteId: 'E3',
    expectedRevision: 1,
    sessionId: 'basic',
  })
  const [one, two] = await Promise.all([runNode(f, 'node'), runNode(f, 'node2')])
  const result = [one, two].find((row) => row.state === 'done')
  assert.equal(result.jobId, jobId)
  assert.equal(result.simulated, true)
  assert.equal([one, two].filter((row) => row.state === 'idle').length, 1)
  const data = await f.ok(runtime + 'inspect', {})
  assert.equal(data.resources.length, 1)
  assert.equal(data.resources[0].state, 'released')
  const balance = await f.ok('/api/v1/budget/balance', {})
  assert.equal(balance.heldE8, 0)
  assert.equal(balance.spentE8, 60)
})

for (const [payer, member, space] of [
  ['source', 'admin', 'sales'],
  ['consumer', 'reader', 'store'],
]) {
  test('SA17 · remote workspace stays with its reader when the ' + payer + ' pays', async (t) => {
    const { journey, openJob } = await import('./db03-journey.mjs')
    const { f } = await journey(t, { capabilities: ['jobs'] })
    const { jobId } = await openJob(f, { target: 'store', actor: 'reader', payer })
    const input = f.sql((db) =>
      db
        .prepare(
          "SELECT q.space_id,w.owner_id,q.consumer_space FROM m_runtime_queue q JOIN m_workspace w USING(tenant_id,space_id,workspace_id) WHERE q.tenant_id='north' AND q.job_id=?",
        )
        .get(jobId),
    )
    assert.deepEqual({ ...input }, { space_id: 'sales', owner_id: 'reader', consumer_space: 'store' })
    assert.equal((await runNode(f, 'node', jobId)).state, 'done')
    const rows = f.sql((db) =>
      db
        .prepare(
          "SELECT purpose,producer,payer,space_id,state FROM m_metered_call WHERE tenant_id='north' AND scoped_job=? ORDER BY purpose",
        )
        .all(jobId)
        .map((row) => Object.values(row)),
    )
    assert.deepEqual(
      rows,
      ['model.chat', 'runtime.compute'].map((purpose) => [purpose, 'reader', member, space, 'settled']),
    )
  })
}

test('SA17/28 · revocation during generation withholds the answer while the cleanup ticket closes the guest', async (t) => {
  const { journey, openJob } = await import('./db03-journey.mjs')
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  const { jobId } = await openJob(f)
  const count = provider.calls.length
  let revocation
  provider.state.pause = async () => {
    revocation = await f.call('/api/v1/runtime/withdraw', {
      requestId: 'withdraw',
      suiteId: 'E3',
      expectedRevision: 1,
    })
  }
  await assert.rejects(runNode(f, 'node', jobId), /executor failed/)
  assert.equal(revocation?.status, 200)
  assert.equal(provider.calls.length, count + 1)
  const state = await f.ok('/api/v1/runtime/inspect')
  assert.equal(state.resources[0].state, 'released')
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_checkpoint').get().n),
    0,
  )
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_capacity_claim WHERE released_ms IS NULL').get().n),
    0,
  )
  assert.equal(
    f.sql((db) => db.prepare("SELECT state FROM m_metered_call WHERE purpose='runtime.compute'").get().state),
    'settled',
  )
})
