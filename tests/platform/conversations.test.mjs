import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { backends, fixture, user, hit, mapping } from './fixture.mjs'
import { configureEnvironments, createAgent, createEnvironment } from './environments-fixture.mjs'

const route = '/api/v1/conversations/'
const submit = route + 'submit',
  commands = '/api/v1/approvals/'
const changed = [409, 'RECONFIRM_REQUIRED']
const original = { submissionId: 's1', agentId: 'alpha', agentVersion: 1, text: '  采购清单 🦉\n 保留格式  ' }
async function setup(t, backend) {
  const f = await fixture(t, backend)
  f.config.actors.push(
    user('org', 'ADMIN'),
    user('org', 'READER', 'reader', false),
    user('north', 'OTHER', 'reader'),
  )
  const registry = configureEnvironments(f, backend)
  f.config.sources.push(mapping('org', 'ragflow', f.upstream))
  f.setProvider(() => ({ response: hit('ragflow', 'dataset-org') }))
  await f.start()
  await createEnvironment(f, 'main', 'opensandbox', 'codex')
  await createEnvironment(f, 'collab', 'aliyun', 'dsh')
  await createAgent(f, 'beta', 'collab')
  await createAgent(f, 'alpha', 'main', [{ agentId: 'beta', agentVersion: 1 }])
  const all = (query, ...params) =>
    f.sql((db) =>
      db
        .prepare(query)
        .all(...params)
        .map((v) => ({ ...v })),
    )
  return { f, registry, all }
}
async function matrix(t, backend) {
  const { f, all } = await setup(t, backend)
  const { items } = await f.ok(route + 'agents', {}, 'READER')
  assert.deepEqual(items, [
    { agentId: 'alpha', agentVersion: 1, name: 'alpha', useKnowledge: false },
    { agentId: 'beta', agentVersion: 1, name: 'beta', useKnowledge: false },
  ])
  for (const extra of [
    { sandbox: 'aliyun' },
    { environmentId: 'collab' },
    { tenant: 'north' },
    { harness: 'dsh' },
    { attempt: 2 },
    { sourceId: 'guide' },
    { sessionId: null },
    { text: ' \n\t' },
    { text: '𠮷'.repeat(5001) },
    { text: null },
  ]) {
    await f.reject(400, 'INVALID_REQUEST', submit, { ...original, ...extra }, 'READER')
  }
  assert.equal(all('SELECT * FROM m_job').length, 0)
  const [created, ...same] = await Promise.all(
    Array.from({ length: 5 }, () => f.ok(submit, original, 'READER')),
  )
  for (const row of same) assert.deepEqual(row, created)
  const { jobId, sessionId } = created
  assert.deepEqual(created, { jobId, sessionId, attempt: 1, revision: 1, round: 1, state: 'queued' })
  const rows = all(
    'SELECT path_id,parent_path,agent_id,agent_ver,environment_id,env_ver,suite_id FROM m_session_binding ORDER BY agent_id',
  )
  assert.deepEqual(rows[0], {
    path_id: 'root',
    parent_path: null,
    agent_id: 'alpha',
    agent_ver: 1,
    environment_id: 'main',
    env_ver: 1,
    suite_id: 'opensandbox-codex',
  })
  assert.match(rows[1].path_id, /^[0-9a-f]{64}$/)
  assert.deepEqual(rows[1], {
    path_id: rows[1].path_id,
    parent_path: 'root',
    agent_id: 'beta',
    agent_ver: 1,
    environment_id: 'collab',
    env_ver: 1,
    suite_id: 'aliyun-dsh',
  })
  for (const table of ['submission', 'conversation', 'job', 'job_attempt', 'task_event'])
    assert.equal(all('SELECT COUNT(*) AS n FROM m_' + table)[0].n, 1)
  for (const table of ['job_lease', 'execution_run', 'runtime_instance', 'delegation'])
    assert.equal(all('SELECT COUNT(*) AS n FROM m_' + table)[0].n, 0)
  await f.reject(409, 'SUBMISSION_CONFLICT', submit, { ...original, text: original.text.trim() }, 'READER')
  await f.reject(409, 'SUBMISSION_CONFLICT', submit, { ...original, agentId: 'beta' }, 'READER')
  const follow = { sessionId, submissionId: 's2', expectedRound: 1, text: '请继续' }
  await f.reject(...changed, submit, follow, 'READER')
  for (const actor of ['ADMIN', 'OTHER']) {
    await f.reject(404, 'NOT_VISIBLE', route + 'status', { jobId }, actor)
    await f.reject(404, 'NOT_VISIBLE', submit, follow, actor)
    assert.deepEqual(await f.ok(route + 'list', {}, actor), { items: [] })
  }
  const listed = await f.ok(route + 'list', {}, 'READER')
  assert.deepEqual(listed.items, [{ ...created, agentId: 'alpha', agentVersion: 1, text: original.text }])
  assert.equal(readFileSync(f.database).includes('采购清单'), false)
  await f.start()
  assert.deepEqual(await f.ok(submit, original, 'READER'), created)
  await f.ok(commands + 'cancel', { jobId, expectedRevision: 1, commandId: 'stop' }, 'READER')
  assert.deepEqual(await f.ok(submit, original, 'READER'), { ...created, state: 'cancelled', revision: 2 })
  await createAgent(f, 'alpha', 'collab', [], 2)
  await f.reject(...changed, submit, { ...original, submissionId: 's3' }, 'READER')
  const [left, right] = await Promise.all(
    ['s2', 's4'].map((submissionId) => f.call(submit, { ...follow, submissionId }, 'READER')),
  )
  const won = left.status === 200 ? left : right,
    lost = left.status === 200 ? right : left
  assert.deepEqual(lost, { status: 409, body: { code: 'RECONFIRM_REQUIRED' } })
  assert.deepEqual(won.body, {
    sessionId,
    jobId: won.body.jobId,
    state: 'queued',
    revision: 1,
    attempt: 1,
    round: 2,
  })
  assert.notEqual(won.body.jobId, jobId)
  assert.deepEqual(
    all('SELECT agent_id,agent_ver,round_no FROM m_job ORDER BY round_no'),
    [1, 2].map((round_no) => ({ agent_id: 'alpha', agent_ver: 1, round_no })),
  )
  await f.reject(
    ...changed,
    commands + 'retry',
    { jobId, expectedRevision: 2, commandId: 'retry1' },
    'READER',
  )
  assert.equal(all('SELECT count(*) AS n FROM m_session_binding')[0].n, 2)
  assert.equal(f.requests.length, 0)
  assert.deepEqual(
    all('SELECT round_no,state,current_attempt,next_seq FROM m_job JOIN m_job_attempt USING(tenant_id,team_id,job_id) ORDER BY round_no'),
    [
      { round_no: 1, state: 'cancelled', current_attempt: 1, next_seq: 3 },
      { round_no: 2, state: 'queued', current_attempt: 1, next_seq: 2 },
    ],
  )
  assert.deepEqual(all('SELECT seq,event_type FROM m_task_event ORDER BY seq,event_type'), [
    { seq: 1, event_type: 'submitted' },
    { seq: 1, event_type: 'submitted' },
    { seq: 2, event_type: 'closed' },
  ])
}

test('PF11A | Java 提交幂等、协作路径、跨主体不可见、并发追问、旧版继续、新问按新版', async (t) => {
  await matrix(t, 'java')
})

for (const backend of backends) {
  test(backend + ' | 知识开关核对读权限与可用性，停用后只准回读，不替用户重选', async (t) => {
    const { f, all } = await setup(t, backend)
    await f.ok('bind', { sourceId: 'guide', requestId: 'first' })
    const d = await f.ok('/api/v1/environments/draft', {
      agentId: 'reader',
      name: '资料问答',
      revision: 0,
      environmentId: 'main',
      environmentVersion: 1,
      collaborators: [],
      useKnowledge: true,
    })
    await f.ok('/api/v1/environments/publish', d)
    const task = { ...original, agentId: 'reader' }
    const reader = f.config.actors[1]
    reader.read = false
    f.save()
    await f.reject(403, 'FORBIDDEN', submit, task, 'READER')
    assert.ok(!(await f.ok(route + 'agents', {}, 'READER')).items.some((item) => item.agentId === 'reader'))
    reader.read = true
    f.save()
    const outcome = await f.ok(submit, task, 'READER')
    const list = await f.ok(route + 'agents', {}, 'READER')
    assert.ok(list.items.find((item) => item.agentId === 'reader').useKnowledge)
    await f.ok('disable', { revision: 1 })
    assert.deepEqual(await f.ok(submit, task, 'READER'), outcome)
    await f.reject(503, 'CAPABILITY_UNAVAILABLE', submit, { ...task, submissionId: 's2' }, 'READER')
    assert.equal(all('SELECT * FROM m_submission').length, 1)
    assert.equal(f.requests.length, 1)
    f.config.actors.splice(1, 1)
    f.save()
    await f.reject(401, 'UNAUTHENTICATED', submit, task, 'READER')
    assert.deepEqual(all('PRAGMA foreign_key_check'), [])
  })
}
