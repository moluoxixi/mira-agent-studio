import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { db03Fixture } from './db03-fixture.mjs'
import { queueTestRun, runNode, runtimeFaults } from './db03-runtime-helper.mjs'

for (const suite of ['E3', 'E4'])
  test('SA31–36 · ' + suite + ' resumes one authorized history on an empty host', async (t) => {
    const f = await db03Fixture(t, { capabilities: ['runtime'] })
    await f.start()
    const first = await queueTestRun(f, suite, 'story', 'remember-previous-238', 'stock=8')
    const v1 = await runNode(f)
    assert.equal(v1.state, 'done')
    assert.equal(v1.jobId, first)
    assert.equal(v1.version, 1)
    assert.equal(v1.offset, 1)
    assert.equal(v1.simulated, true)
    const previous = await f.ok('/api/v1/runtime/inspect', { jobId: first })
    assert.equal(previous.answer, '8')
    rmSync(join(f.dir, 'node'), { recursive: true })
    await f.start()
    const second = await queueTestRun(f, suite, 'story', 'read-current-371', 'stock=6')
    const v2 = await runNode(f, 'node2')
    assert.equal(v2.version, 2)
    assert.equal(v2.offset, 2)
    assert.equal(v2.threadId, v1.threadId)
    assert.notEqual(v2.instanceId, v1.instanceId)
    assert.deepEqual(await runNode(f, 'node2'), { state: 'idle' })
    const actual = await f.ok('/api/v1/runtime/inspect', { jobId: second })
    assert.equal(actual.answer, '6')
    assert.equal(
      actual.input,
      '用户\nremember-previous-238\n助手\n8\n用户\nread-current-371\n获准私稿\nstock=6',
    )
    assert.deepEqual(await f.ok('/api/v1/runtime/inspect', { jobId: second }), actual)
    await f.reject(403, 'FORBIDDEN', '/api/v1/runtime/inspect', { jobId: second }, 'reader')
    const states = (await f.ok('/api/v1/runtime/inspect', {})).resources
    assert.deepEqual(
      states.map((row) => row.state),
      ['released', 'released'],
    )
    for (const folder of ['node2', 'vault'])
      for (const file of readdirSync(join(f.dir, folder))) {
        const bytes = readFileSync(join(f.dir, folder, file))
        assert.ok(!bytes.includes('remember-previous-238') && !bytes.includes('read-current-371'))
        assert.ok(!bytes.includes(f.headers('node2').Authorization.slice(7)))
      }
  })

test('SA17/22 · missing trusted storage on a replacement host never produces a fresh empty turn', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['runtime'] })
  await f.start()
  const first = await queueTestRun(f, 'E4', 'inventory', 'committed', 'stock=8')
  assert.equal((await runNode(f, 'node', first)).version, 1)
  const vault = join(f.dir, 'vault')
  assert.equal(readdirSync(vault).length, 1)
  rmSync(join(f.dir, 'node'), { recursive: true })
  rmSync(vault, { recursive: true })
  await f.start()
  const second = await queueTestRun(f, 'E4', 'inventory', 'must-not-run', 'stock=6')
  await assert.rejects(runNode(f, 'node2', second), /executor failed/)
  assert.deepEqual(readdirSync(vault), [])
  const state = await f.ok('/api/v1/runtime/inspect')
  assert.equal(state.workspaces[0].headVersion, 1)
  assert.deepEqual(
    state.resources.map((item) => item.state),
    ['released', 'released'],
  )
  const row = (table) => f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n)
  assert.equal(row('m_checkpoint'), 1)
  assert.equal(row('m_runtime_turn'), 1)
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
  assert.equal((await f.ok('/api/v1/runtime/inspect', { jobId: first })).answer, '8')
  await f.reject(404, 'NOT_VISIBLE', '/api/v1/runtime/inspect', { jobId: second })
})

test('SA14–17 · a refused V2 is visible as a gap and V1 is never silently selected for a new turn', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['runtime'] })
  await f.start()
  const runtime = '/api/v1/runtime/'
  let rejected = 0
  const local = await runtimeFaults(t, f, {
    reject(op, body) {
      if (op !== 'save' || body.checkpoint.version !== 2) return false
      rejected++
      return true
    },
  })
  const one = await queueTestRun(f, 'E3', 'inventory', 'first', 'stock=8')
  assert.equal((await runNode(local, 'node', one)).version, 1)
  const two = await queueTestRun(f, 'E3', 'inventory', 'second', 'stock=6')
  await assert.rejects(runNode(local, 'node', two), /executor failed/)
  assert.equal(rejected, 1)
  await f.start()
  const { workspaces, resources } = await f.ok(runtime + 'inspect')
  assert.ok(resources.every((r) => r.state === 'released'))
  assert.equal(workspaces[0].headVersion, 1)
  assert.equal(workspaces[0].checkpointState, 'gap')
  await f.reject(409, 'WORKSPACE_RECOVERY_REQUIRED', runtime + 'enqueue', {
    suiteId: 'E3',
    sessionId: 'inventory',
    expectedRevision: 1,
    question: 'do not repeat',
    requestId: 'follow',
  })
  assert.equal((await f.ok(runtime + 'inspect', { jobId: one })).answer, '8')
  await f.reject(404, 'NOT_VISIBLE', runtime + 'inspect', { jobId: two })
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_checkpoint').get().n),
    1,
  )
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
})
