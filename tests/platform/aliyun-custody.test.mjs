import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { db03Fixture } from './db03-fixture.mjs'
import { queueTestRun, runNode, runtimeFaults } from './db03-runtime-helper.mjs'
import { startSandboxMock } from '../../platform/tools/aliyun-sandbox/mock.mjs'

const runtime = '/api/v1/runtime/'
async function setup(t, options) {
  const mock = await startSandboxMock(options)
  t.after(() => mock.close())
  const f = await db03Fixture(t, { capabilities: ['runtime'] })
  await f.start()
  return { f, sidecar: mock.sidecar(0) }
}

for (const suite of ['E1', 'E2'])
  test(
    'SA05/24–27/51 · ' + suite + ' saves, revokes, resumes and retires one cloud allocation',
    async (t) => {
      const { f, sidecar } = await setup(t)
      const first = await queueTestRun(f, suite, 'inventory', 'previous-724', 'stock=8', 300)
      const v1 = await runNode(f, 'node', first, sidecar)
      assert.equal(v1.retained, true)
      assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 0, revoked: 1 })
      const custody = (await f.ok(runtime + 'inspect', {})).resources[0]
      assert.equal(custody.state, 'custody')
      assert.equal(custody.ownerEpoch, 2)
      assert.ok(custody.holdUntil <= Date.now() + 300000)
      assert.equal((await f.ok('/api/v1/budget/balance', {})).heldE8, 100)
      const query = (sql) => f.sql((db) => db.prepare(sql).all())
      assert.equal(query('SELECT * FROM m_release_intent').length, 0)
      assert.equal(query('SELECT outcome FROM m_runtime_instance')[0].outcome, 'detached')
      assert.deepEqual(readdirSync(join(f.dir, 'vault')), [])
      rmSync(join(f.dir, 'node'), { recursive: true })
      await f.start()
      const second = await queueTestRun(f, suite, 'inventory', 'current-291', 'stock=6', 300)
      const v2 = await runNode(f, 'node2', second, sidecar, true)
      assert.equal(v2.version, 2)
      assert.equal(v2.threadId, v1.threadId)
      assert.notEqual(v2.instanceId, v1.instanceId)
      assert.equal(v2.retained, false)
      assert.equal((await f.ok(runtime + 'inspect', { jobId: second })).answer, '6')
      const connection = query('SELECT * FROM m_runtime_connection')
      assert.equal(connection.length, 1)
      assert.ok(connection[0].new_expiry <= connection[0].old_expiry && connection[0].new_expiry > Date.now())
      assert.equal(query('SELECT * FROM m_release_intent WHERE confirmed_ms IS NOT NULL').length, 1)
      assert.equal(query("SELECT * FROM m_resource_observation WHERE kind='handback'").length, 1)
      const resources = (await f.ok(runtime + 'inspect', {})).resources
      assert.equal(resources.length, 1)
      assert.equal(resources[0].state, 'released')
      await f.reject(
        409,
        'STALE_RUNTIME_LEASE',
        runtime + 'cleanup',
        {
          requestId: 'late-cleanup',
          resourceKey: custody.resourceKey,
          ownerEpoch: custody.ownerEpoch,
          expectedRevision: custody.revision,
          reason: 'retire',
        },
        'node',
      )
      assert.equal((await f.ok('/api/v1/budget/balance', {})).heldE8, 0)
      assert.deepEqual(sidecar.stats(), { create: 1, connect: 1, delete: 1, revoked: 1 })
    },
  )

test('SA05/41 · refusal before provider dispatch returns only the new compute reservation', async (t) => {
  const { f, sidecar } = await setup(t)
  const denied = {
    ...sidecar,
    async handle(input) {
      if (input.action === 'prepare') throw Error('storage unavailable')
      return sidecar.handle(input)
    },
  }
  const job = await queueTestRun(f, 'E1', 'denied', 'first', 'stock=8', 300)
  assert.deepEqual(await runNode(f, 'node', job, denied), { state: 'aborted' })
  assert.deepEqual(sidecar.stats(), { create: 0, connect: 0, delete: 0, revoked: 0 })
  const bill = await f.ok('/api/v1/budget/balance')
  assert.deepEqual([bill.heldE8, bill.spentE8], [0, 0])
  const compute = join(f.dir, 'compute')
  assert.deepEqual(readdirSync(compute), [])
  const observations = []
  const local = await runtimeFaults(t, f, {
    drop(op, data) {
      if (op !== 'observe') return false
      observations.push([data.outcome, data.finalRefusal])
      return true
    },
  })
  const lost = await queueTestRun(f, 'E1', 'denied-lost', 'first', 'stock=8', 300)
  await assert.rejects(runNode(local, 'node', lost, denied), /executor failed/)
  assert.equal(readdirSync(compute).length, 1)
  assert.deepEqual(await runNode(local, 'node', undefined, denied), { state: 'idle' })
  assert.deepEqual(observations, [['unallocated', true]])
  assert.deepEqual(readdirSync(compute), [])
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
  const first = await queueTestRun(f, 'E1', 'existing', 'first', 'stock=8', 300)
  assert.equal((await runNode(f, 'node', first, sidecar)).retained, true)
  const reuse = await queueTestRun(f, 'E1', 'existing', 'again', 'stock=7', 300)
  await assert.rejects(runNode(f, 'node', reuse, denied), /executor failed/)
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 0, revoked: 1 })
  expireInstance(f)
  assert.deepEqual(await runNode(f, 'node2', undefined, sidecar), { state: 'aborted' })
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 1 })
  const missing = await queueTestRun(f, 'E1', 'denied-missing', 'first', 'stock=8', 300)
  await assert.rejects(
    runNode(f, 'node', missing, {
      ...denied,
      handle(input) {
        if (input.action === 'prepare') rmSync(join(compute, readdirSync(compute)[0], 'opening'))
        return denied.handle(input)
      },
    }),
    /executor failed/,
  )
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 1 })
  const mismatched = await queueTestRun(f, 'E1', 'wrong-storage', 'first', 'stock=8', 300)
  await assert.rejects(
    runNode(f, 'node', mismatched, {
      ...sidecar,
      async handle(input) {
        const result = await sidecar.handle(input)
        return input.action === 'prepare' ? { ...result, binding: 'another-workspace' } : result
      },
    }),
    /executor failed/,
  )
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 200)
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 1 })
})

test('SA05/41 · a failed AgenticFS probe is reclaimed before any guest work starts', async (t) => {
  const { f, sidecar } = await setup(t)
  const job = await queueTestRun(f, 'E1', 'probe', 'first', 'stock=8')
  const actions = []
  const failed = {
    ...sidecar,
    async handle(input) {
      actions.push(input.action)
      if (input.action === 'write') throw Error('storage unavailable')
      return sidecar.handle(input)
    },
  }
  await assert.rejects(runNode(f, 'node', job, failed), /executor failed/)
  assert.ok(actions.includes('write'))
  assert.ok(!actions.includes('hydrate'))
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 0, revoked: 0 })
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
  await f.start()
  expireInstance(f)
  assert.deepEqual(await runNode(f, 'node2', undefined, sidecar), { state: 'aborted' })
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
  assert.deepEqual(await runNode(f, 'node', undefined, sidecar), { state: 'idle' })
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 0 })
  assert.deepEqual(readdirSync(join(f.dir, 'compute')), [])
})

function expireInstance(f) {
  const expired = f.sql(
    (db) => db.prepare('UPDATE m_instance_lease SET expires_ms=? WHERE ended_ms IS NULL').run(Date.now() - 1),
    false,
  )
  assert.equal(expired.changes, 1)
}

for (const phase of ['create', 'connect']) {
  test(
    'SA05/26/41 · a lost ' + phase + ' response never sends a second request or starts a guest',
    async (t) => {
      const reuse = phase === 'connect'
      let lost = 0
      const { f, sidecar } = await setup(t, {
        drop(method, path, status) {
          if (method !== 'POST' || status >= 300) return false
          if (reuse ? !path.endsWith('/connect') : path !== '/v2/sandboxes') return false
          return ++lost === 1
        },
      })
      if (reuse) {
        const original = await queueTestRun(f, 'E2', phase, 'first', 'stock=3', 300)
        assert.equal((await runNode(f, 'node', original, sidecar)).retained, true)
      }
      const job = await queueTestRun(f, 'E2', phase, 'interrupted', 'stock=8', 300)
      const called = []
      const local = await runtimeFaults(t, f, {
        reject(op) {
          called.push(op)
        },
      })
      const storage = []
      const observer = {
        ...sidecar,
        handle(input) {
          storage.push(input.action)
          return sidecar.handle(input)
        },
      }
      await assert.rejects(runNode(local, 'node', job, observer), /executor failed/)
      assert.deepEqual(storage, ['prepare'])
      assert.equal(lost, 1)
      assert.ok(!called.some((op) => ['mount', 'context', 'generate', 'release'].includes(op)))
      const expected = { create: 1, connect: Number(reuse), delete: 0, revoked: Number(reuse) }
      assert.deepEqual(sidecar.stats(), expected)
      await f.start()
      expireInstance(f)
      const inconsistent = {
        ...sidecar,
        async handle(input) {
          const result = await sidecar.handle(input)
          return input.action === 'recovery' ? { ...result, id: 'another-instance' } : result
        },
      }
      assert.deepEqual(await runNode(f, 'node2', undefined, inconsistent), { state: 'pending' })
      assert.deepEqual(sidecar.stats(), expected)
      assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
      expireInstance(f)
      assert.deepEqual(await runNode(f, 'node2', undefined, sidecar), { state: 'aborted' })
      assert.deepEqual(await runNode(f, 'node', undefined, sidecar), { state: 'idle' })
      assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
      assert.deepEqual(sidecar.stats(), { ...expected, delete: 1 })
      assert.equal(lost, 1)
      await f.reject(404, 'NOT_VISIBLE', runtime + 'inspect', { jobId: job })
    },
  )
}

test('SA41 · a lost delete needs independent cleanup confirmation even when compute has stopped', async (t) => {
  const { f, sidecar } = await setup(t, {
    drop: (method, _path, status) => method === 'DELETE' && status === 204,
  })
  const job = await queueTestRun(f, 'E1', 'cleanup', 'first', 'stock=8')
  await assert.rejects(runNode(f, 'node', job, sidecar), /executor failed/)
  assert.equal(sidecar.stats().delete, 1)
  await f.start()
  expireInstance(f)
  const evidence = []
  const blocked = {
    ...sidecar,
    async handle(input) {
      if (input.action === 'terminated') return false
      const result = await sidecar.handle(input)
      if (input.action === 'recovery') evidence.push(result.terminated)
      return result
    },
  }
  assert.deepEqual(await runNode(f, 'node2', undefined, blocked), { state: 'pending' })
  assert.deepEqual(evidence, [true])
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
  assert.equal((await f.ok(runtime + 'inspect')).resources[0].state, 'cleaning')
  expireInstance(f)
  assert.deepEqual(await runNode(f, 'node2', undefined, sidecar), { state: 'done' })
  assert.equal((await f.ok(runtime + 'inspect', { jobId: job })).answer, '8')
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 0 })
})

for (const action of ['terminated', 'revoke'])
  test('SA28/41 · malformed ' + action + ' confirmation cannot release or hand back a guest', async (t) => {
    const { f, sidecar } = await setup(t)
    const hold = action === 'revoke'
    const job = await queueTestRun(f, 'E1', 'unconfirmed', 'first', 'stock=8', hold ? 300 : 0)
    const malformed = {
      ...sidecar,
      handle(input) {
        if (input.action === action) return 'false'
        return sidecar.handle(input)
      },
    }
    await assert.rejects(runNode(f, 'node', job, malformed), /executor failed/)
    assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
    assert.equal((await f.ok(runtime + 'inspect')).resources[0].state, hold ? 'active' : 'cleaning')
    assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: hold ? 0 : 1, revoked: 0 })
    expireInstance(f)
    assert.deepEqual(await runNode(f, 'node2', undefined, sidecar), { state: 'done' })
    assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
    assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 0 })
  })

test('SA28/39 · hold disabled forces destruction and recovery from independent storage', async (t) => {
  const { f, sidecar } = await setup(t)
  const one = await queueTestRun(f, 'E1', 'inventory', 'before', 'stock=8')
  const v1 = await runNode(f, 'node', one, sidecar)
  assert.equal(v1.retained, false)
  const two = await queueTestRun(f, 'E1', 'inventory', 'after', 'stock=6')
  const v2 = await runNode(f, 'node2', two, sidecar)
  assert.equal(v1.threadId, v2.threadId)
  assert.equal(v2.version, 2)
  assert.deepEqual(sidecar.stats(), { create: 2, connect: 0, delete: 2, revoked: 0 })
})

// Drop only responses from the local test installation. No provider call is replayed.
async function interrupt(t, f, sidecar, jobId, action) {
  const saves = []
  let worker, identifiers
  const calls = []
  const local = await runtimeFaults(t, f, {
    drop(op, payload) {
      calls.push(op)
      if (op === 'save') {
        saves.push(payload.requestId)
        if (saves.length === 1) return true
      }
      if (op === action && !payload.dispatch && !identifiers) {
        const { runId, instanceId } = payload.ticket
        identifiers = { runId, instanceId }
        worker.kill('SIGKILL')
        return true
      }
      return false
    },
  })
  await assert.rejects(
    runNode(local, 'node', jobId, sidecar, false, {
      onSpawn: (child) => {
        worker = child
      },
    }),
    /executor failed/,
  )
  assert.equal(saves.length, 2, 'the interrupted save receipt must be read once under its original request')
  assert.equal(saves[0], saves[1])
  assert.ok(identifiers)
  return { local, calls, identifiers }
}

function receiptState(f, id) {
  const db = new DatabaseSync(join(f.dir, 'node', 'delivery.sqlite'), { readOnly: true })
  try {
    return db.prepare('SELECT state FROM localRuns WHERE id=?').get(id).state
  } finally {
    db.close()
  }
}

for (const interrupted of [false, true])
  test(
    'SA17/37 ·撤权晚于停机时只核销原终止回执' + (interrupted ? '（接手节点）' : '（原节点）'),
    async (t) => {
      const { f, sidecar } = await setup(t)
      const jobId = await queueTestRun(f, 'E1', 'revoked', 'before', 'stock=8')
      let worker, revocation
      const revoke = {
        ...sidecar,
        async handle(input) {
          const result = await sidecar.handle(input)
          if (input.action === 'terminated' && result === true && !revocation) {
            revocation = await f.call(runtime + 'withdraw', {
              requestId: 'withdraw-after-save',
              suiteId: 'E1',
              expectedRevision: 1,
            })
            if (interrupted) worker.kill('SIGKILL')
          }
          return result
        },
      }
      await assert.rejects(
        runNode(f, 'node', jobId, revoke, false, {
          onSpawn(child) {
            worker = child
          },
        }),
        /executor failed/,
      )
      assert.equal(revocation?.status, 200)
      if (interrupted) {
        assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
        assert.equal(
          f.sql(
            (db) =>
              db
                .prepare('UPDATE m_instance_lease SET expires_ms=? WHERE ended_ms IS NULL')
                .run(Date.now() - 1).changes,
            false,
          ),
          1,
        )
        assert.deepEqual(await runNode(f, 'node2', undefined, sidecar), { state: 'aborted' })
      }
      assert.equal((await f.ok(runtime + 'inspect')).resources[0].state, 'released')
      assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
      assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 0 })
      const row = (sql) => f.sql((db) => db.prepare(sql).get())
      assert.equal(row('SELECT COUNT(*) AS n FROM m_checkpoint').n, 0)
      assert.equal(row('SELECT COUNT(*) AS n FROM m_capacity_claim WHERE released_ms IS NULL').n, 0)
      assert.equal(row('SELECT state FROM m_runtime_queue').state, 'aborted')
      assert.deepEqual(await runNode(f, 'node', undefined, sidecar), { state: 'idle' })
      assert.equal(receiptState(f, row('SELECT run_id FROM m_execution_run').run_id), 'released')
    },
  )

for (const point of ['observe', 'freeze', 'save', 'termination'])
  test('SA17/37 · replacement reconciles original allocation after interruption at ' + point, async (t) => {
    const { f, sidecar } = await setup(t)
    const jobId = await queueTestRun(f, 'E1', 'interrupted', 'before', 'stock=8')
    let worker, old
    const local = await runtimeFaults(t, f, {
      reject(op, data) {
        if (op === 'observe') old = data.ticket
        if (op !== point || op !== 'observe') return false
        worker.kill('SIGKILL')
        return true
      },
      drop(op) {
        if (op !== point || point === 'observe') return false
        worker.kill('SIGKILL')
        return true
      },
    })
    const first = {
      ...sidecar,
      async handle(input) {
        const result = await sidecar.handle(input)
        if (point === 'termination' && input.action === 'terminated' && result === true)
          worker.kill('SIGKILL')
        return result
      },
    }
    await assert.rejects(
      runNode(local, 'node', jobId, first, false, {
        onSpawn: (child) => {
          worker = child
        },
      }),
      /executor failed/,
    )
    assert.ok(old)
    const [resource] = (await f.ok(runtime + 'inspect')).resources
    const reclaim = {
      requestId: 'takeover',
      resourceKey: resource.resourceKey,
      ownerEpoch: resource.ownerEpoch,
      expectedRevision: resource.revision,
    }
    await f.reject(
      409,
      'STALE_RUNTIME_LEASE',
      runtime + 'reclaim',
      { ...reclaim, requestId: 'early' },
      'node2',
    )
    // Expire only the fixture's instance lease. The job lease and cloud resource remain live.
    assert.equal(
      f.sql(
        (db) =>
          db
            .prepare('UPDATE m_instance_lease SET expires_ms=? WHERE instance_id=? AND ended_ms IS NULL')
            .run(Date.now() - 1, old.instanceId).changes,
        false,
      ),
      1,
    )
    const result = await runNode(
      f,
      'node2',
      undefined,
      sidecar,
      false,
      point === 'observe' ? {} : { reclaim },
    )
    const complete = ['save', 'termination'].includes(point)
    assert.deepEqual(result, { state: complete ? 'done' : 'aborted' })
    await f.reject(409, 'STALE_RUNTIME_LEASE', runtime + 'status', { ticket: old }, 'node')
    // A restarted original node may close its WAL only using its original claim receipt.
    await f.reject(
      404,
      'NOT_VISIBLE',
      runtime + 'status',
      { runId: old.runId, instanceId: old.instanceId },
      'node',
    )
    assert.deepEqual(await runNode(f, 'node', undefined, sidecar), { state: 'idle' })
    assert.equal(receiptState(f, old.runId), 'released')
    assert.equal((await f.ok(runtime + 'inspect')).resources[0].state, 'released')
    assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
    if (complete) assert.equal((await f.ok(runtime + 'inspect', { jobId })).answer, '8')
    else await f.reject(404, 'NOT_VISIBLE', runtime + 'inspect', { jobId })
    assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 0 })
    assert.equal(
      f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_runtime_turn').get().n),
      point === 'observe' ? 0 : 1,
    )
    assert.equal(
      f.sql(
        (db) =>
          db
            .prepare(
              'SELECT COUNT(*) AS n FROM m_release_intent WHERE dispatched_ms IS NOT NULL AND confirmed_ms IS NOT NULL',
            )
            .get().n,
      ),
      1,
    )
  })

for (const action of ['handback', 'release'])
  test(
    'SA37–39 · ' + action + ' survives a lost save and power loss before terminal acknowledgement',
    async (t) => {
      const { f, sidecar } = await setup(t)
      const hold = action === 'handback'
      const jobId = await queueTestRun(f, 'E1', 'count', 'before', 'stock=8', hold ? 300 : 0)
      const { local, calls, identifiers } = await interrupt(t, f, sidecar, jobId, action)
      assert.notEqual(receiptState(f, identifiers.runId), 'released')
      const terminal = await f.ok(runtime + 'status', identifiers, 'node')
      assert.deepEqual(terminal, { state: hold ? 'detached' : 'released' })
      await f.reject(404, 'NOT_VISIBLE', runtime + 'status', identifiers, 'node2')
      await f.reject(404, 'NOT_VISIBLE', runtime + 'status', { ...identifiers, instanceId: 'other' }, 'node')
      await f.reject(403, 'FORBIDDEN', runtime + 'status', identifiers, 'admin')
      assert.equal(calls.filter((op) => op === 'generate').length, 1)
      const stats = sidecar.stats()
      assert.equal(stats.delete, hold ? 0 : 1)
      assert.equal(
        f.sql(
          (db) =>
            db.prepare('SELECT COUNT(*) AS n FROM m_release_intent WHERE dispatched_ms IS NOT NULL').get().n,
        ),
        hold ? 0 : 1,
      )
      calls.length = 0
      assert.deepEqual(await runNode(local, 'node', undefined, sidecar), { state: 'idle' })
      assert.deepEqual(calls, ['status', 'status', 'claim'])
      assert.equal(receiptState(f, identifiers.runId), 'released')
      assert.deepEqual(sidecar.stats(), stats)
      assert.equal(
        f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_execution_run').get().n),
        1,
      )
      if (hold) {
        const follow = await queueTestRun(f, 'E1', 'count', 'after', 'stock=6', 300)
        assert.equal((await runNode(local, 'node', follow, sidecar, true)).version, 2)
        assert.equal(sidecar.stats().delete, 1)
      }
      assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
    },
  )

test('SA26–30 · once cleanup has won, another node cannot reconnect or replay deletion after a lost receipt', async (t) => {
  const { f, sidecar } = await setup(t)
  const first = await queueTestRun(f, 'E2', 'inventory', 'previous', 'stock=8', 300)
  assert.equal((await runNode(f, 'node', first, sidecar)).retained, true)
  const { resourceKey, revision, ownerEpoch } = (await f.ok(runtime + 'inspect')).resources[0]
  const cleanup = {
    resourceKey,
    ownerEpoch,
    expectedRevision: revision,
    requestId: 'retire-once',
    reason: 'retire',
  }
  await f.reject(
    409,
    'RUNTIME_STATE_CONFLICT',
    runtime + 'cleanup',
    { ...cleanup, requestId: 'early', reason: 'expired' },
    'node',
  )
  const plan = await f.ok(runtime + 'cleanup', cleanup, 'node')
  const receipt = {
    resourceKey,
    ownerEpoch,
    expectedRevision: plan.revision,
    cleanupRequest: cleanup.requestId,
  }
  assert.deepEqual(await f.ok(runtime + 'status', receipt, 'node'), { state: 'cleaning', sent: false })
  await f.reject(404, 'NOT_VISIBLE', runtime + 'status', receipt, 'node2')
  await f.reject(
    409,
    'RUNTIME_STATE_CONFLICT',
    runtime + 'cleanup',
    {
      ...receipt,
      requestId: 'too-early',
      providerReceipt: plan.providerReceipt,
      stop: true,
      detached: true,
      terminated: true,
      cleaned: true,
    },
    'node',
  )
  const second = await queueTestRun(f, 'E2', 'inventory', 'current', 'stock=6', 300)
  assert.deepEqual(await runNode(f, 'node2', second, sidecar), { state: 'idle' })
  const lossy = {
    ...sidecar,
    async handle(input) {
      const result = await sidecar.handle(input)
      if (input.action === 'terminated' && result === true) throw Error('drop')
      return result
    },
  }
  await assert.rejects(runNode(f, 'node', undefined, lossy, false, { cleanup }), /executor failed/)
  assert.deepEqual(await f.ok(runtime + 'status', receipt, 'node'), { state: 'cleaning', sent: true })
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 1 })
  assert.deepEqual(await runNode(f, 'node', undefined, sidecar, false, { cleanup }), { state: 'released' })
  await assert.rejects(runNode(f, 'node', undefined, sidecar, false, { cleanup }), /executor failed/)
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 1 })
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
  assert.equal(
    f.sql(
      (db) => db.prepare('SELECT COUNT(*) AS n FROM m_release_intent WHERE confirmed_ms IS NOT NULL').get().n,
    ),
    1,
  )
  assert.equal((await runNode(f, 'node2', second, sidecar, true)).version, 2)
  assert.deepEqual(sidecar.stats(), { create: 2, connect: 0, delete: 2, revoked: 1 })
})

test('SA26–30 · provider expiry is confirmed by the independent witness without issuing a guessed delete', async (t) => {
  let advance = 0
  const { f, sidecar } = await setup(t, { now: () => Date.now() + advance })
  const first = await queueTestRun(f, 'E1', 'inventory', 'previous', 'stock=8', 300)
  assert.equal((await runNode(f, 'node', first, sidecar)).retained, true)
  const { resourceKey, revision, ownerEpoch } = (await f.ok(runtime + 'inspect')).resources[0]
  advance = 1200001
  const cleanup = {
    resourceKey,
    ownerEpoch,
    expectedRevision: revision,
    requestId: 'expire-once',
    reason: 'retire',
  }
  assert.deepEqual(await runNode(f, 'node2', undefined, sidecar, false, { cleanup }), { state: 'released' })
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 0, revoked: 1 })
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
})

test('SA27 · simultaneous retirement and a follow-up claim cannot both win the same allocation', async (t) => {
  const { f, sidecar } = await setup(t)
  const jobId = await queueTestRun(f, 'E2', 'race', 'first', 'stock=4', 300)
  await runNode(f, 'node', jobId, sidecar)
  const [held] = (await f.ok(runtime + 'inspect')).resources
  const followUp = await queueTestRun(f, 'E2', 'race', 'second', 'stock=3', 300)
  const retire = {
    requestId: 'retire-race',
    reason: 'retire',
    resourceKey: held.resourceKey,
    ownerEpoch: held.ownerEpoch,
    expectedRevision: held.revision,
  }
  let retirement
  const local = await runtimeFaults(t, f, {
    reject(op) {
      if (op === 'claim') retirement = f.call(runtime + 'cleanup', retire, 'node2')
      return false
    },
  })
  const claim = await runNode(local, 'node', followUp, sidecar, true)
  const cleanup = await retirement
  if (claim.state === 'idle') {
    assert.equal(cleanup.status, 200)
    assert.equal(cleanup.body.state, 'cleaning')
    assert.deepEqual(await runNode(f, 'node2', undefined, sidecar), { state: 'released' })
  } else {
    assert.equal(claim.state, 'done')
    assert.equal(claim.version, 2)
    assert.equal((await f.ok(runtime + 'inspect')).resources[0].ownerEpoch, held.ownerEpoch + 1)
    assert.deepEqual(cleanup, { status: 409, body: { code: 'STALE_RUNTIME_LEASE' } })
    await assert.rejects(
      runNode(f, 'node2', undefined, sidecar, false, { cleanup: retire }),
      /executor failed/,
    )
  }
  assert.deepEqual(sidecar.stats(), {
    create: 1,
    connect: claim.state === 'idle' ? 0 : 1,
    delete: 1,
    revoked: 1,
  })
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
})

for (const cause of ['expired', 'withdrawn', 'budget'])
  test('SA26–30 · idle scan respects ' + cause + ' custody and cannot reissue a delete', async (t) => {
    const { f, sidecar } = await setup(t)
    const first = await queueTestRun(f, 'E1', 'count', 'first', 'stock=4', 300)
    const saved = await runNode(f, 'node', first, sidecar)
    assert.equal(saved.retained, true)
    const [held] = (await f.ok(runtime + 'inspect')).resources
    assert.deepEqual(await f.ok(runtime + 'status', { sweep: true }, 'node2'), { state: 'idle' })
    assert.equal((await f.ok(runtime + 'inspect')).resources[0].holdUntil, held.holdUntil)
    await f.reject(403, 'FORBIDDEN', runtime + 'status', { sweep: true })
    if (cause === 'expired') {
      f.sql(
        (db) =>
          db
            .prepare('UPDATE m_provider_resource SET hold_until_ms=? WHERE resource_key=?')
            .run(Date.now(), held.resourceKey),
        false,
      )
    } else if (cause === 'budget') {
      f.sql((db) => {
        db.exec(
          "INSERT INTO m_budget_rule(tenant_id,revision,limit_e8,currency) SELECT tenant_id,revision+1,100,currency FROM m_budget_rule WHERE tenant_id='north' AND revision=1",
        )
        db.exec("UPDATE m_budget_ledger SET rule_rev=rule_rev+1 WHERE tenant_id='north'")
      }, false)
    } else await f.ok(runtime + 'withdraw', { requestId: 'withdraw', suiteId: 'E1', expectedRevision: 1 })
    const due = await f.ok(runtime + 'status', { sweep: true }, 'node2')
    assert.equal(due.state, 'cleanup')
    assert.equal(due.reason, cause === 'expired' ? 'expired' : 'retire')
    const lost = {
      ...sidecar,
      async handle(input) {
        const result = await sidecar.handle(input)
        if (input.action === 'terminated' && result === true) throw Error('drop')
        return result
      },
    }
    await assert.rejects(runNode(f, 'node2', undefined, lost), /executor failed/)
    assert.equal((await f.ok(runtime + 'status', { sweep: true }, 'node2')).state, 'resume')
    assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
    assert.deepEqual(await runNode(f, 'node2', undefined, sidecar), { state: 'released' })
    assert.deepEqual(await runNode(f, 'node2', undefined, sidecar), { state: 'idle' })
    assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 1 })
    assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
  })

for (const sent of [false, true])
  test(
    'SA30/51 · detached cleanup fails over after the cleaner disappears ' +
      (sent ? 'after' : 'before') +
      ' dispatch',
    async (t) => {
      const { f, sidecar } = await setup(t)
      const first = await queueTestRun(f, 'E2', 'failover', 'first', 'stock=7', 300)
      assert.equal((await runNode(f, 'node', first, sidecar)).retained, true)
      const [held] = (await f.ok(runtime + 'inspect')).resources
      const cleanup = {
        requestId: 'detached-cleanup',
        reason: 'retire',
        resourceKey: held.resourceKey,
        ownerEpoch: held.ownerEpoch,
        expectedRevision: held.revision,
      }
      const plan = await f.ok(runtime + 'cleanup', cleanup, 'node2')
      if (sent) {
        const lost = {
          ...sidecar,
          async handle(input) {
            const result = await sidecar.handle(input)
            if (input.action === 'terminated' && result === true) throw Error('drop')
            return result
          },
        }
        await assert.rejects(runNode(f, 'node2', undefined, lost), /executor failed/)
      }
      const sweep = () => f.ok(runtime + 'status', { sweep: true }, 'node')
      assert.deepEqual(await sweep(), { state: 'idle' })
      assert.equal(sidecar.stats().delete, sent ? 1 : 0)
      assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
      f.sql((db) => db.exec('UPDATE m_release_intent SET created_ms=created_ms-91000'), false)
      await f.start()
      const due = await sweep()
      assert.equal(due.state, 'takeover')
      assert.equal(due.cleanupRequest, cleanup.requestId)
      assert.equal(due.expectedRevision, plan.revision)
      assert.deepEqual(await runNode(f, 'node', undefined, sidecar), { state: 'released' })
      assert.deepEqual(await runNode(f, 'node2', undefined, sidecar), { state: 'idle' })
      assert.deepEqual(sidecar.stats(), { create: 1, connect: 0, delete: 1, revoked: 1 })
      assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
      f.sql((db) => {
        const rows = db.prepare('SELECT * FROM m_release_intent').all()
        assert.equal(rows.length, 1)
        assert.equal(rows[0].holder, 'node')
        assert.equal(rows[0].request_id, cleanup.requestId)
        assert.ok(rows[0].confirmed_ms && rows[0].dispatched_ms)
        assert.equal(
          db.prepare('SELECT count(*) n FROM m_capacity_claim WHERE released_ms IS NULL').get().n,
          0,
        )
      })
    },
  )

test('SA27/30 · cleanup takeover fences the prior cleaner and concurrent scans without reopening execution', async (t) => {
  const { f, sidecar } = await setup(t)
  const first = await queueTestRun(f, 'E1', 'lost-cleaner', 'first', 'stock=7', 300)
  await runNode(f, 'node', first, sidecar)
  const [held] = (await f.ok(runtime + 'inspect')).resources
  const request = {
    resourceKey: held.resourceKey,
    ownerEpoch: held.ownerEpoch,
    expectedRevision: held.revision,
    requestId: 'cleanup-origin',
    reason: 'retire',
  }
  const plan = await f.ok(runtime + 'cleanup', request, 'node2')
  const stale = {
    resourceKey: held.resourceKey,
    ownerEpoch: held.ownerEpoch,
    expectedRevision: plan.revision,
    cleanupRequest: request.requestId,
  }
  const claim = { ...stale, takeover: true, requestId: 'cleanup-takeover' }
  await f.reject(409, 'STALE_RUNTIME_LEASE', runtime + 'cleanup', claim, 'node')
  f.sql((db) => db.exec('UPDATE m_release_intent SET created_ms=created_ms-91000'), false)
  await f.reject(409, 'STALE_RUNTIME_LEASE', runtime + 'status', stale, 'node2')
  await f.reject(
    409,
    'RUNTIME_STATE_CONFLICT',
    runtime + 'cleanup',
    { ...claim, cleanupRequest: 'wrong-origin' },
    'node',
  )
  const contenders = await Promise.all(
    ['node', 'node2'].map((actor) =>
      f.call(runtime + 'cleanup', { ...claim, requestId: 'race-' + actor }, actor),
    ),
  )
  assert.deepEqual(contenders.map((r) => r.status).sort(), [200, 409])
  const winner = contenders[0].status === 200 ? 'node' : 'node2'
  const other = winner === 'node' ? 'node2' : 'node'
  const replacement = await f.ok(runtime + 'status', { sweep: true }, winner)
  assert.equal(replacement.state, 'resume')
  assert.equal(replacement.plan.revision, plan.revision + 1)
  assert.equal(replacement.cleanupRequest, request.requestId)
  assert.deepEqual(await f.ok(runtime + 'status', { sweep: true }, other), { state: 'idle' })
  await f.reject(
    409,
    'STALE_RUNTIME_LEASE',
    runtime + 'cleanup',
    { ...stale, dispatch: true, requestId: 'late-dispatch' },
    'node2',
  )
  await f.reject(
    409,
    'STALE_RUNTIME_LEASE',
    runtime + 'cleanup',
    { ...claim, expectedRevision: replacement.plan.revision },
    other,
  )
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
  assert.equal(sidecar.stats().delete, 0)
  f.sql(
    (db) =>
      db.exec(
        "UPDATE m_resource_observation SET observed_ms=observed_ms-91000 WHERE kind='cleanup_takeover'",
      ),
    false,
  )
  assert.deepEqual(await runNode(f, other, undefined, sidecar), { state: 'released' })
  assert.equal(sidecar.stats().delete, 1)
  f.sql((db) => {
    assert.equal(
      db.prepare("SELECT count(*) n FROM m_resource_observation WHERE kind='cleanup_takeover'").get().n,
      2,
    )
    assert.equal(db.prepare('SELECT count(*) n FROM m_job_lease WHERE ended_ms IS NULL').get().n, 0)
    assert.equal(db.prepare('SELECT count(*) n FROM m_instance_lease WHERE ended_ms IS NULL').get().n, 0)
    assert.equal(
      db.prepare('SELECT count(*) n FROM m_release_intent WHERE confirmed_ms IS NOT NULL').get().n,
      1,
    )
  })
})

test('SA05–08 · each AgenticFS writer sees only the approved active copy, not sealed or abandoned files', async (t) => {
  const { f, sidecar } = await setup(t)
  const captures = []
  const contents = []
  const remnants = []
  let prior
  const traced = {
    ...sidecar,
    async handle(input) {
      const result = await sidecar.handle(input)
      if (input.action === 'prepare') {
        captures.push(input)
        if (prior) {
          for (const name of ['artifacts/not-approved', 'harness/' + prior + '-0']) {
            const value = await sidecar.handle({ ...input, action: 'read', name })
            if (value !== null) remnants.push(name)
          }
        } else {
          await sidecar.handle({
            ...input,
            action: 'write',
            name: 'artifacts/not-approved',
            value: Buffer.from('discard').toString('base64'),
          })
        }
      }
      if (input.action === 'hydrate') contents.push(input.entries.map((entry) => entry.name))
      return result
    },
  }
  const first = await queueTestRun(f, 'E1', 'rewrite', 'first', 'stock=8', 300)
  const v1 = await runNode(f, 'node', first, traced)
  prior = f.sql((db) => db.prepare('SELECT copy_id FROM m_storage_copy').get().copy_id)
  rmSync(join(f.dir, 'node'), { recursive: true })
  const second = await queueTestRun(f, 'E1', 'rewrite', 'second', 'stock=4', 300)
  const v2 = await runNode(f, 'node2', second, traced, true)
  assert.equal(v2.version, 2)
  assert.equal(v2.threadId, v1.threadId)
  assert.deepEqual(remnants, [])
  assert.deepEqual(contents[0], [])
  assert.ok(contents[1].length > 0 && !contents[1].includes('artifacts/not-approved'))
  assert.equal(captures[1].writerEpoch, captures[0].writerEpoch + 1)
  assert.equal(captures[1].base.id, prior)
  for (const action of ['read', 'write', 'remove', 'restore', 'seal']) {
    await assert.rejects(
      sidecar.handle({ ...captures[0], version: 2, action, name: 'workspace/x', value: 'eA==' }),
    )
  }
  assert.deepEqual(sidecar.stats(), { create: 1, connect: 1, delete: 1, revoked: 1 })
})

test('SA05–08 · a failed sealing acknowledgement never selects the uncommitted candidate as a base', async (t) => {
  const { f, sidecar } = await setup(t)
  const first = await queueTestRun(f, 'E2', 'orphan', 'first', 'stock=8')
  const v1 = await runNode(f, 'node', first, sidecar)
  assert.equal(v1.version, 1)
  const committed = () =>
    f.sql((db) => db.prepare('SELECT copy_id,digest,thread_id,native_offset FROM m_storage_copy').all())
  const original = committed()
  assert.equal(original.length, 1)
  const second = await queueTestRun(f, 'E2', 'orphan', 'second', 'stock=4')
  let dropped = 0
  const lost = {
    ...sidecar,
    async handle(input) {
      const result = await sidecar.handle(input)
      if (input.action === 'seal') {
        dropped++
        throw Error('drop')
      }
      return result
    },
  }
  await assert.rejects(runNode(f, 'node2', second, lost), /executor failed/)
  assert.equal(dropped, 1)
  await f.start()
  assert.equal(
    f.sql((db) => db.prepare('SELECT version FROM m_workspace_head').get().version),
    1,
  )
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
  const { workspaces, resources } = await f.ok(runtime + 'inspect')
  assert.equal(workspaces[0].checkpointState, 'gap')
  assert.ok(resources.every((resource) => resource.state === 'released'))
  const counts = sidecar.stats()
  await f.reject(409, 'WORKSPACE_RECOVERY_REQUIRED', runtime + 'enqueue', {
    suiteId: 'E2',
    sessionId: 'orphan',
    question: 'third',
    requestId: 'blocked',
    expectedRevision: 1,
  })
  assert.deepEqual(sidecar.stats(), counts)
  assert.deepEqual(committed(), original)
  assert.equal((await f.ok(runtime + 'inspect', { jobId: first })).answer, '8')
  await f.reject(404, 'NOT_VISIBLE', runtime + 'inspect', { jobId: second })
})
