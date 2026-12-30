import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { db03Fixture } from './db03-fixture.mjs'
import { runNode } from './db03-runtime-helper.mjs'

const env = '/api/v1/environments/'
const runtime = '/api/v1/runtime/'
const fast = {
  suiteId: 'E3',
  expectedRevision: 0,
  timeoutSeconds: 1200,
  saveReserveSeconds: 60,
  idleDestroySeconds: 0,
}

test('T12 · a full page of future turns cannot claim early or hide a ready turn on another workspace', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['runtime'] })
  await f.start()
  await f.ok(env + 'configure', { ...fast, requestId: 'prepare' })
  const enqueue = (index) => ({
    requestId: 'turn-' + index,
    suiteId: 'E3',
    expectedRevision: 1,
    sessionId: 'session-' + index,
  })
  await f.reject(400, 'INVALID_REQUEST', runtime + 'enqueue', { ...enqueue(0), notBeforeMs: 100 })
  const { jobId } = await f.ok(runtime + 'enqueue', enqueue(0))
  for (let i = 1; i < 33; i++) await f.ok(runtime + 'enqueue', enqueue(i))
  const deadline = Date.now() + 1200000
  assert.equal(
    f.sql(
      (db) =>
        db
          .prepare("UPDATE m_runtime_queue SET not_before_ms=? WHERE state='queued' AND not_before_ms=0")
          .run(deadline).changes,
      false,
    ),
    33,
  )
  assert.deepEqual(await runNode(f, 'node', jobId), { state: 'idle' })
  assert.deepEqual(await runNode(f, 'node'), { state: 'idle' })
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
  assert.deepEqual((await f.ok(runtime + 'inspect')).resources, [])
  const other = await f.ok(runtime + 'enqueue', enqueue(33))
  assert.equal((await runNode(f)).jobId, other.jobId)
  await f.start()
  assert.deepEqual(await runNode(f, 'node2', jobId), { state: 'idle' })
  assert.equal(
    f.sql(
      (db) =>
        db
          .prepare(
            "UPDATE m_runtime_queue SET not_before_ms=? WHERE job_id=? AND not_before_ms=? AND state='queued'",
          )
          .run(Date.now(), jobId, deadline).changes,
      false,
    ),
    1,
  )
  assert.equal((await runNode(f, 'node2')).jobId, jobId)
  assert.deepEqual(await runNode(f, 'node2'), { state: 'idle' })
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_execution_run').get().n),
    2,
  )
})

test('SA10–12/56 · the catalog and dispatch reject drift in a rehearsed template, policy or proof', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['runtime'] })
  await f.start()
  const request = { ...fast, requestId: 'first' }
  for (const field of ['timeoutSeconds', 'saveReserveSeconds', 'idleDestroySeconds'])
    for (const invalid of [-1, 0.5, 86401, Number.MAX_SAFE_INTEGER])
      await f.reject(400, 'INVALID_REQUEST', env + 'configure', { ...request, [field]: invalid })
  for (const option of ['suspendOnTimeout', 'volumes', 'idlePolicy', 'renewalPolicy', 'secureAccess'])
    await f.reject(400, 'INVALID_REQUEST', env + 'configure', { ...request, [option]: true })
  const result = await f.ok(env + 'configure', { ...request, timeoutSeconds: 86400 })
  assert.equal(result.timeoutSeconds, 86400)
  const version = { suiteId: 'E3', expectedRevision: 1 }
  await f.ok(env + 'publish', { ...version, requestId: 'publish' })
  await f.ok(env + 'bind', { ...version, requestId: 'binding', environmentId: 'stock' })
  const rows = [
    ["UPDATE m_sandbox_template SET engine='dsh'", "UPDATE m_sandbox_template SET engine='codex'"],
    ["UPDATE m_sandbox_template SET provider='aliyun'", "UPDATE m_sandbox_template SET provider='fast'"],
    ['UPDATE m_runtime_suite SET reserve_seconds=300', 'UPDATE m_runtime_suite SET reserve_seconds=60'],
    [
      'UPDATE m_suite_check SET expires_ms=expires_ms+1000',
      'UPDATE m_suite_check SET expires_ms=expires_ms-1000',
    ],
  ]
  for (const [drift, restore] of rows) {
    f.sql((db) => db.exec(drift), false)
    const rejected = await f.ok(env + 'catalog')
    assert.equal(rejected.suites[2].canBind, false, drift)
    assert.equal(rejected.suites[2].evidence, 'unverified')
    assert.deepEqual(rejected.bindings, [])
    await f.reject(409, 'SUITE_NOT_PUBLISHED', env + 'bind', {
      ...version,
      requestId: 'other',
      environmentId: 'new',
    })
    await f.reject(403, 'FORBIDDEN', runtime + 'enqueue', {
      ...version,
      requestId: 'drift',
      sessionId: 'refuse',
    })
    f.sql((db) => db.exec(restore), false)
    assert.deepEqual((await f.ok(env + 'catalog')).bindings, [
      { environmentId: 'stock', suiteId: 'E3', revision: 1 },
    ])
  }
  f.sql((db) => db.exec('UPDATE m_suite_check SET expires_ms=1'), false)
  const expired = await f.ok(env + 'catalog')
  assert.equal(expired.suites[2].evidence, 'expired')
  assert.deepEqual(expired.bindings, [])
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_runtime_queue').get().n),
    0,
  )
})

test('SA09–12/56 · rehearsal cannot register provider proof, and release binds an immutable version', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['runtime', 'budget'] })
  await f.start()
  const options = await f.ok(env + 'catalog', {}, 'reader')
  assert.equal(options.rehearsal, true)
  assert.deepEqual(
    options.suites.map((row) => row.suiteId),
    ['E1', 'E2', 'E3', 'E4'],
  )
  assert.ok(options.suites.every((row) => !row.canBind && row.recheck === 'none' && !('reason' in row)))
  const onlyBindings = (actor = 'reader', space = 'sales') =>
    f.ok(env + 'catalog', { view: 'bindings' }, actor, space)
  const empty = { rehearsal: true, bindings: [] }
  assert.deepEqual(await onlyBindings(), empty)
  await f.reject(403, 'FORBIDDEN', env + 'catalog', { view: 'bindings' }, 'reviewer')
  for (const body of [{ view: 'all' }, { view: null }, { view: 'bindings', spaceId: 'store' }])
    await f.reject(400, 'INVALID_REQUEST', env + 'catalog', body)
  const input = { requestId: 'fast-1', ...fast }
  await f.reject(403, 'FORBIDDEN', env + 'configure', input, 'reader')
  await f.reject(400, 'INVALID_REQUEST', env + 'configure', { ...input, proof: true })
  await f.reject(400, 'INVALID_REQUEST', env + 'configure', { ...input, idleDestroySeconds: 30 })
  await f.reject(400, 'INVALID_REQUEST', env + 'configure', { ...input, saveReserveSeconds: 1200 })
  const first = await f.ok(env + 'configure', input)
  assert.equal(first.revision, 1)
  assert.ok(!('reason' in first))
  assert.deepEqual(await f.ok(env + 'configure', input), first)
  await f.reject(409, 'SUBMISSION_CONFLICT', env + 'configure', { ...input, timeoutSeconds: 1800 })
  await f.reject(409, 'REVISION_CONFLICT', env + 'configure', { ...input, requestId: 'other' })
  const release = { requestId: 'pub-1', suiteId: 'E3', expectedRevision: 1 }
  const bind = { ...release, requestId: 'bind-1', environmentId: 'stock' }
  await f.reject(409, 'SUITE_NOT_PUBLISHED', env + 'bind', bind)
  await f.ok(env + 'publish', release)
  await f.ok(env + 'bind', bind)
  const available = await f.ok(runtime + 'catalog', {})
  assert.equal(available.suites[2].evidence, 'simulated')
  assert.equal(available.suites[2].canBind, true)
  assert.deepEqual(available.bindings, [{ environmentId: 'stock', suiteId: 'E3', revision: 1 }])
  const summary = { rehearsal: true, bindings: available.bindings }
  assert.deepEqual(await onlyBindings(), summary)
  assert.deepEqual(await onlyBindings('reader', 'store'), empty)
  await f.ok(env + 'configure', { ...input, requestId: 'fast-2', expectedRevision: 1 })
  assert.deepEqual(await onlyBindings(), summary)
  await f.ok(env + 'withdraw', { ...release, requestId: 'stop' })
  const catalog = await f.ok(env + 'catalog', {})
  assert.equal(catalog.suites[2].revision, 2)
  assert.equal(catalog.suites[2].canBind, false)
  assert.deepEqual(await onlyBindings(), empty)
  await f.ok(env + 'configure', { ...input, requestId: 'cloud', suiteId: 'E1', idleDestroySeconds: 300 })
  await f.reject(409, 'UNVERIFIED_SUITE', env + 'publish', {
    ...release,
    requestId: 'publish-cloud',
    suiteId: 'E1',
  })
  await f.stop()
  await f.start()
  assert.deepEqual((await f.ok(env + 'catalog', {})).bindings, [])
})

test('SA15/37/38/41 · one allocation, both leases and the current actor fence each transition', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['runtime'] })
  await f.start()
  await f.ok(env + 'configure', { requestId: 'setup', ...fast })
  const { jobId } = await f.ok(runtime + 'enqueue', {
    requestId: 'new',
    suiteId: 'E3',
    expectedRevision: 1,
    sessionId: 'demo',
  })
  const request = { requestId: 'claim', jobId }
  await f.reject(403, 'FORBIDDEN', runtime + 'claim', request, 'admin')
  const [first, repeated] = await Promise.all([1, 2].map(() => f.ok(runtime + 'claim', request, 'node')))
  assert.deepEqual(first, repeated)
  assert.equal(first.state, 'creating')
  const { ticket } = first
  assert.equal(ticket.jobId, jobId)
  const lookup = { runId: ticket.runId, instanceId: ticket.instanceId }
  assert.deepEqual(await f.ok(runtime + 'status', lookup, 'node'), { state: 'pending' })
  await f.reject(404, 'NOT_VISIBLE', runtime + 'status', lookup, 'southNode')
  await f.reject(400, 'INVALID_REQUEST', runtime + 'status', { ...lookup, ticket }, 'node')
  assert.equal((await f.ok(runtime + 'claim', { requestId: 'other' }, 'node2')).state, 'idle')
  await f.reject(404, 'NOT_VISIBLE', runtime + 'status', { ticket }, 'southNode')
  await f.reject(409, 'STALE_RUNTIME_LEASE', runtime + 'renew', { requestId: 'intruder', ticket }, 'node2')
  for (const field of ['instanceEpoch', 'jobEpoch', 'writerEpoch', 'ownerEpoch']) {
    await f.reject(
      409,
      'STALE_RUNTIME_LEASE',
      runtime + 'renew',
      {
        requestId: 'wrong-' + field,
        ticket: { ...ticket, [field]: 99 },
      },
      'node',
    )
  }
  const heartbeat = await f.ok(runtime + 'renew', { requestId: 'renew', ticket }, 'node')
  assert.ok(heartbeat.jobExpiresAt > 0 && heartbeat.instanceExpiresAt > 0)
  await f.ok(runtime + 'observe', { requestId: 'lost', ticket, outcome: 'unknown' }, 'node')
  await f.reject(
    409,
    'RUNTIME_STATE_CONFLICT',
    runtime + 'observe',
    {
      requestId: 'unconfirmed',
      ticket,
      outcome: 'unallocated',
      finalRefusal: false,
    },
    'node',
  )
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 100)
  await f.stop()
  await f.start()
  assert.equal((await f.ok(runtime + 'status', { ticket }, 'node')).state, 'pending')
  const blocked = await f.ok(runtime + 'claim', { requestId: 'not-again' }, 'node')
  assert.equal(blocked.state, 'idle')
  assert.equal((await f.ok(runtime + 'inspect', {})).resources[0].state, 'pending')
  await f.reject(409, 'RUNTIME_STATE_CONFLICT', runtime + 'context', { ticket }, 'node')
  await f.ok(
    runtime + 'observe',
    { requestId: 'found', ticket, outcome: 'unique', providerReceipt: 'fast-uid' },
    'node',
  )
  assert.equal((await f.ok(runtime + 'status', { ticket }, 'node')).state, 'allocated')
  const abort = await f.ok(runtime + 'abort', { requestId: 'abort', ticket }, 'node')
  assert.equal(abort.state, 'releasing')
  await f.reject(
    409,
    'RUNTIME_STATE_CONFLICT',
    runtime + 'release',
    {
      requestId: 'early',
      ticket,
      stop: true,
      detached: true,
      terminated: false,
      cleaned: true,
      providerReceipt: 'fast-uid',
    },
    'node',
  )
  const done = await f.ok(
    runtime + 'release',
    {
      requestId: 'late',
      ticket,
      stop: true,
      detached: true,
      terminated: true,
      cleaned: true,
      providerReceipt: 'fast-uid',
    },
    'node',
  )
  assert.equal(done.state, 'aborted')
  assert.deepEqual(await f.ok(runtime + 'status', lookup, 'node'), { state: 'aborted' })
  assert.equal((await f.ok(runtime + 'inspect', {})).resources[0].state, 'released')
  f.sql((db) => {
    for (const table of ['m_provider_resource', 'm_runtime_instance']) {
      assert.equal(db.prepare('SELECT pool_id FROM ' + table).get().pool_id, null)
      assert.throws(
        () => db.prepare('UPDATE ' + table + ' SET pool_id=?').run('unsupported'),
        /CHECK constraint failed/,
      )
    }
  }, false)
})

test('T35 SA56 · a new Fast release of the same revision needs a fresh two-node save and restore', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['runtime'] })
  await f.start()
  const suite = { suiteId: 'E3', expectedRevision: 1 }
  const review = { ...suite, expectedSequence: 2, expectedCheck: 1 }
  const catalog = async () => (await f.ok(env + 'catalog')).suites[2]
  const submit = async (op, input) => {
    const url = env + op
    const lookup = { ...input, lookupOnly: true }
    await f.reject(409, 'DELIVERY_UNKNOWN', url, lookup)
    const value = await f.ok(url, input)
    assert.deepEqual(await f.ok(url, lookup), value)
    return value
  }
  await submit('configure', { ...fast, requestId: 'configure' })
  await submit('publish', { ...suite, requestId: 'first' })
  await submit('bind', { ...suite, requestId: 'bind', environmentId: 'before' })
  const stale = await f.ok(runtime + 'enqueue', { ...suite, requestId: 'old', sessionId: 'before' })
  await submit('withdraw', { ...suite, requestId: 'withdraw' })
  assert.equal((await catalog()).recheck, 'create')
  const first = { ...review, requestId: 'save', phase: 'create' }
  await f.reject(403, 'FORBIDDEN', env + 'check', first, 'reader')
  await f.reject(400, 'INVALID_REQUEST', env + 'check', { ...first, passed: true })
  await f.reject(409, 'UNVERIFIED_SUITE', env + 'publish', { ...review, requestId: 'too-early' })
  const queues = () => f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_runtime_queue').get().n)
  const before = queues()
  await f.reject(400, 'INVALID_REQUEST', env + 'check', { ...first, lookupOnly: false })
  await f.reject(403, 'FORBIDDEN', env + 'check', { ...first, lookupOnly: true }, 'reader')
  await f.reject(409, 'DELIVERY_UNKNOWN', env + 'check', { ...first, lookupOnly: true })
  assert.equal(queues(), before)
  const start = await f.ok(env + 'check', first)
  assert.deepEqual(await f.ok(env + 'check', { ...first, lookupOnly: true }), start)
  await f.reject(409, 'SUBMISSION_CONFLICT', env + 'check', { ...first, phase: 'restore', lookupOnly: true })
  assert.equal(queues(), before + 1)
  assert.equal(start.checkNo, 2)
  assert.deepEqual(await f.ok(env + 'check', first), start)
  assert.equal((await catalog()).recheck, 'running')
  const pin = { ...review, expectedCheck: 2 }
  const second = { ...pin, requestId: 'restore', phase: 'restore' }
  await f.reject(409, 'REVISION_CONFLICT', env + 'check', second)
  assert.equal((await runNode(f, 'node', start.jobId)).version, 1)
  await f.start()
  assert.equal((await catalog()).recheck, 'restore')
  const restore = await f.ok(env + 'check', second)
  await f.reject(409, 'UNVERIFIED_SUITE', env + 'publish', { ...pin, requestId: 'still-early' })
  assert.deepEqual(await runNode(f, 'node', restore.jobId), { state: 'idle' })
  assert.equal((await runNode(f, 'node2', restore.jobId)).version, 2)
  assert.equal((await catalog()).recheck, 'ready')
  await f.reject(409, 'REVISION_CONFLICT', env + 'publish', { ...review, requestId: 'stale' })
  const release = { ...pin, requestId: 'republish' }
  const result = await f.ok(env + 'publish', release)
  assert.equal(result.sequence, 3)
  assert.deepEqual(await f.ok(env + 'publish', release), result)
  assert.deepEqual((await f.ok(env + 'catalog')).bindings, [])
  assert.deepEqual(await runNode(f, 'node', stale.jobId), { state: 'idle' })
  await f.reject(409, 'REVISION_CONFLICT', env + 'withdraw', { ...suite, requestId: 'old-ui' })
  await f.ok(env + 'bind', { ...pin, expectedSequence: 3, requestId: 'new-bind', environmentId: 'after' })
  assert.deepEqual((await f.ok(env + 'catalog')).bindings, [
    { environmentId: 'after', suiteId: 'E3', revision: 1, sequence: 3, checkNo: 2 },
  ])
  assert.deepEqual(
    f.sql((db) =>
      db
        .prepare('SELECT check_no FROM m_suite_release ORDER BY sequence')
        .all()
        .map((r) => r.check_no),
    ),
    [1, 1, 2],
  )
})

test('T35 SA12/56 · a deployment profile change closes only that lane and E4 recheck cannot sign E1/E2', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['runtime'] })
  const scope = (region) =>
    createHash('sha256')
      .update(
        JSON.stringify({
          account: 'fixture',
          region,
          template: 'dsh',
          home: 'local-v1',
          network: 'deny',
          storage: 'vault',
          channel: 'local',
          image: 'rehearsal',
        }),
      )
      .digest('hex')
  f.env.MIRA_DB03_REHEARSAL_E4_SCOPE = scope('a')
  await f.start()
  for (const suiteId of ['E1', 'E2', 'E3', 'E4']) {
    await f.ok(env + 'configure', { ...fast, suiteId, requestId: 'config-' + suiteId })
    const pin = { suiteId, expectedRevision: 1 }
    if (suiteId === 'E1' || suiteId === 'E2') {
      await f.reject(409, 'UNVERIFIED_SUITE', env + 'publish', { ...pin, requestId: 'cloud-' + suiteId })
      await f.reject(409, 'UNVERIFIED_SUITE', env + 'check', {
        ...pin,
        requestId: 'cloud-check-' + suiteId,
        expectedSequence: 0,
        expectedCheck: 1,
        phase: 'create',
      })
    } else {
      await f.ok(env + 'publish', { ...pin, requestId: 'publish-' + suiteId })
      await f.ok(env + 'bind', { ...pin, requestId: 'bind-' + suiteId, environmentId: 'env-' + suiteId })
    }
  }
  f.env.MIRA_DB03_REHEARSAL_E4_SCOPE = scope('b')
  await f.start()
  const drift = await f.ok(env + 'catalog')
  assert.equal(drift.suites[3].evidence, 'unverified')
  assert.deepEqual((await f.ok(env + 'catalog', { view: 'bindings' })).bindings, drift.bindings)
  assert.deepEqual(
    drift.bindings.map((row) => row.suiteId),
    ['E3'],
  )
  const pin = { suiteId: 'E4', expectedRevision: 1 }
  await f.reject(409, 'SUITE_NOT_PUBLISHED', env + 'bind', {
    ...pin,
    requestId: 'stale',
    environmentId: 'drift',
  })
  await f.ok(env + 'withdraw', { ...pin, requestId: 'withdraw' })
  const check = { ...pin, expectedSequence: 2, expectedCheck: 1, phase: 'create', requestId: 'check' }
  await f.reject(409, 'UNVERIFIED_SUITE', env + 'check', { ...check, requestId: 'bad-scope' })
  f.env.MIRA_DB03_REHEARSAL_E4_SCOPE = scope('a')
  await f.start()
  const first = await f.ok(env + 'check', check)
  await f.reject(409, 'REVISION_CONFLICT', env + 'check', { ...check, requestId: 'duplicate' })
  const v1 = await runNode(f, 'node2', first.jobId)
  const next = { ...pin, expectedSequence: 2, expectedCheck: first.checkNo }
  const second = await f.ok(env + 'check', { ...next, phase: 'restore', requestId: 'next' })
  const v2 = await runNode(f, 'node', second.jobId)
  assert.equal(v2.threadId, v1.threadId)
  assert.equal(v2.offset, 2)
  const publish = { ...next, requestId: 'approved' }
  await f.reject(403, 'FORBIDDEN', env + 'publish', publish, 'reader')
  await f.reject(400, 'INVALID_REQUEST', env + 'publish', { ...publish, passed: true })
  assert.equal((await f.ok(env + 'publish', publish)).sequence, 3)
  await f.ok(env + 'withdraw', { ...next, expectedSequence: 3, requestId: 'again' })
  await f.reject(409, 'UNVERIFIED_SUITE', env + 'publish', {
    ...next,
    requestId: 'replay',
    expectedSequence: 4,
  })
  assert.equal((await f.ok(env + 'catalog')).suites[3].recheck, 'create')
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_execution_run').get().n),
    2,
  )
})

test('AI10/T59 | retired service blocks a pending read after restart without discovering a replacement', async (t) => {
  const { frozenScenario } = await import('./db03-tool-samples.mjs')
  const { f, ok, tool, key, create, service, calls, observed, disconnect } = await frozenScenario(t)
  const { basisId } = await create()
  const { jobId } = await f.ok('/api/jobs', {
    agentId: 'clerk',
    submissionId: 'read',
    text: '门店余量',
    basisId,
    tool,
  })
  const { id, revision } = await f.ok('/api/v1/enterprise/prepare', {
    jobId,
    requestId: 'branches',
    step: 'read',
    ordinal: 1,
    tool: key,
    args: { store: 'NB02' },
  })
  assert.equal(
    (await f.ok('/api/v1/enterprise/dispatch', { requestId: 'dispatch', id, expectedRevision: revision }))
      .status,
    'succeeded',
  )
  const saved = await f.ok('/api/v1/jobs/read', { jobId })
  assert.equal(saved.state, 'receipt')
  assert.deepEqual(saved.registration, tool)
  const { serviceId, version, digest } = service
  await ok('retireService', { serviceId, version, digest, requestId: 'retire' })
  disconnect()
  await f.stop()
  await f.start()
  const n = calls.length
  const read = await f.call('/api/v1/jobs/read', { jobId })
  const resume = await f.call('/api/v1/jobs/resume', {
    jobId,
    requestId: 'resume',
    expectedRevision: saved.revision,
    receiptOnly: true,
  })
  for (const response of [read, resume]) {
    assert.equal(response.status, 404, JSON.stringify(response.body))
    assert.ok(!JSON.stringify(response.body).includes('MILK-01'))
  }
  assert.equal(calls.length, n)
  assert.equal(observed.filter((o) => o.discovery).length, 0)
})
