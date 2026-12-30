import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentId, allow, baseConfig, journey, readyRelease } from './db03-journey.mjs'
import { eventually } from '../authorization/support.mjs'
import { bindSource, knowledgeSource } from './db03-knowledge-helper.mjs'
import { runNode } from './db03-runtime-helper.mjs'

const api = '/api/v1/jobs/'
const question = { submissionId: 'order', agentId, text: '记录蓝色门店库存 🔎' }

test('T12 | home and conversation views keep recent order, visibility and terminal fallback', async (t) => {
  const { f } = await journey(t, {
    capabilities: ['jobs'],
    requireTests: false,
    setup: (f) => {
      allow(f, 'reviewer', 'jobs', 'list')
      f.config.tenants[1].members[0].permissions.push('jobs.list')
    },
  })
  await readyRelease(f, { skip: true })
  const list = async (query = {}, actor = 'reader', space) =>
    (await f.ok(api + 'list', query, actor, space)).items
  const home = { view: 'home' }
  const jobs = []
  for (let index = 0; index < 8; index++)
    jobs.push(await f.ok('/api/jobs', { ...question, submissionId: 'job-' + index }, 'reader'))
  const session = { sessionId: jobs[0].sessionId }
  const cancel = ({ jobId, revision }) =>
    f.ok(api + 'cancel', { jobId, expectedRevision: revision, requestId: jobId }, 'reader')
  await cancel(jobs[0])
  const other = await readyRelease(f, { agentId: 'other', draftId: 'other', key: 'other', skip: true })
  const hidden = await f.ok('/api/jobs', { ...question, agentId: 'other' }, 'reader')
  assert.equal((await list(home))[0].jobId, hidden.jobId)
  await f.ok('/api/v1/grants/revoke', {
    requestId: 'revoke',
    basisId: other.basisId,
    expectedRevision: other.revision,
  })
  const all = await list()
  assert.equal(all.length, jobs.length)
  assert.deepEqual(await list(home), all.filter((job) => job.state === 'queued').slice(0, 6))
  assert.deepEqual(
    await list(session),
    all.filter((job) => job.sessionId === session.sessionId),
  )
  assert.deepEqual(await list({ sessionId: hidden.sessionId }), [])
  for (const query of [home, session]) {
    assert.deepEqual(await list(query, 'admin'), [])
    assert.deepEqual(await list(query, 'southAdmin'), [])
    assert.deepEqual(await list(query, 'reader', 'store'), [])
    await f.reject(403, 'FORBIDDEN', api + 'list', query, 'reviewer')
  }
  for (const query of [
    { view: 'all' },
    { ...home, ...session },
    { sessionId: '' },
    { sessionId: null },
    { limit: 7 },
  ])
    await f.reject(400, 'INVALID_REQUEST', api + 'list', query, 'reader')
  for (const job of jobs.slice(1, -1)) await cancel(job)
  assert.deepEqual(
    await list(home),
    (await list()).filter((job) => job.state === 'queued'),
  )
  await cancel(jobs.at(-1))
  assert.deepEqual(await list(home), (await list()).slice(0, 6))
})

test('T12/T26 | a confirmed first turn binds the displayed conditions and scheduled execution rechecks them', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  const { permissions } = await f.ok('/api/v1/session', {}, 'reader')
  assert.ok(permissions.includes('jobs.read'))
  for (const op of ['governance.search', 'governance.trace', 'notices.tasks'])
    assert.ok(!permissions.includes(op))
  const { basisId } = await readyRelease(f, { fields: ['text', 'files'] })
  const offered = async () =>
    (await f.ok('/api/v1/agents/available', {}, 'reader')).items.find((row) => row.basisId === basisId)
  const selection = await offered()
  const input = { ...question, basisId, selection }
  const counts = () =>
    f.sql((db) =>
      ['m_session_binding', 'm_submission', 'm_job', 'm_execution_run'].map(
        (table) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n,
      ),
    )
  const calls = provider.calls.length
  for (const change of [
    { payer: 'source' },
    { targetKind: 'member' },
    { target: 'store' },
    { purpose: 'staff' },
    { version: selection.version + 1 },
    { revision: selection.revision + 1 },
    { fields: ['text'] },
    { tools: ['stock_lookup'] },
    { expiresMs: selection.expiresMs + 1 },
  ]) {
    await f.reject(
      409,
      'ROUTE_CHANGED',
      '/api/jobs',
      { ...input, selection: { ...selection, ...change } },
      'reader',
    )
  }
  await f.reject(400, 'INVALID_REQUEST', '/api/jobs', { ...input, selection: null }, 'reader')
  await f.reject(400, 'INVALID_REQUEST', '/api/jobs', { ...input, basisId: undefined }, 'reader')
  assert.deepEqual(counts(), [0, 0, 0, 0])
  const planned = { ...input, due: Date.now() + 1200 }
  const receipt = await f.ok('/api/jobs', planned, 'reader')
  assert.equal(receipt.state, 'scheduled')
  assert.deepEqual(receipt.selection, selection)
  assert.deepEqual(await f.ok('/api/jobs', planned, 'reader'), receipt)
  await f.reject(
    409,
    'SUBMISSION_CONFLICT',
    '/api/jobs',
    {
      ...planned,
      selection: { ...selection, payer: 'source' },
    },
    'reader',
  )
  await f.ok('/api/v1/bindings/narrow', {
    requestId: 'text-only',
    basisId,
    expectedRevision: selection.revision,
    fields: ['text'],
  })
  const changed = { ...input, submissionId: 'after' }
  await f.reject(409, 'ROUTE_CHANGED', '/api/jobs', changed, 'reader')
  await eventually(async () => Date.now() >= planned.due)
  await f.reject(
    404,
    'NOT_VISIBLE',
    '/api/v1/runtime/claim',
    { requestId: 'too-late', jobId: receipt.jobId },
    'node',
  )
  assert.deepEqual(counts(), [1, 1, 1, 0])
  assert.equal(provider.calls.length, calls)
  const current = await offered()
  assert.deepEqual(current.fields, ['text'])
  const fresh = await f.ok('/api/jobs', { ...changed, selection: current }, 'reader')
  assert.deepEqual(fresh.selection, current)
  assert.deepEqual(counts(), [2, 2, 2, 0])
})

test('T12/T27 | two submissions, one durable task, authoritative replay, snapshot and real SSE', async (t) => {
  const { f, provider } = await journey(t, {
    capabilities: ['jobs'],
    setup: (f) => allow(f, 'reader', 'jobs', 'export'),
  })
  await readyRelease(f)
  await f.reject(400, 'INVALID_REQUEST', '/api/jobs', { ...question, environmentId: 'other' })
  const [first, replay] = await Promise.all([
    f.ok('/api/jobs', question, 'reader'),
    f.ok('/api/jobs', question, 'reader'),
  ])
  assert.deepEqual(first, replay)
  assert.equal(first.state, 'queued')
  const { jobId, sessionId } = first
  const events = '/api/jobs/' + jobId + '/events'
  assert.deepEqual(
    await f.ok('/api/jobs', { text: question.text, agentId, submissionId: question.submissionId }, 'reader'),
    first,
  )
  for (const malformed of [
    { text: null },
    { text: undefined },
    { agentId: '' },
    { version: 0 },
    { basisId: null },
    { fileIds: null },
    { fileIds: ['a', 'a'] },
    { citationIds: [1] },
    { tool: null },
    { needsInput: 1 },
    { needsInput: true, tool: 'stock_lookup' },
    { due: null },
    { due: 1 },
    { environmentId: 'other' },
    { agentId: undefined, sessionId, expectedRound: null },
  ])
    await f.reject(400, 'INVALID_REQUEST', '/api/jobs', { ...question, ...malformed }, 'reader')
  await f.reject(409, 'SUBMISSION_CONFLICT', '/api/jobs', { ...question, text: 'another' }, 'reader')
  await f.reject(404, 'NOT_VISIBLE', api + 'read', { jobId })
  await f.reject(404, 'NOT_VISIBLE', api + 'read', { jobId }, 'southAdmin')
  const before = await f.ok(api + 'events', { jobId, after_seq: 0 }, 'reader')
  assert.equal(before.lastSeq, 1)
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_execution_run').get().n),
    0,
  )
  const done = await runNode(f, 'node', jobId)
  assert.equal(done.state, 'done')
  assert.equal(provider.calls.length, 3)
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_job').get().n),
    1,
  )
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_submission').get().n),
    1,
  )
  const response = await f.ok(api + 'read', { jobId }, 'reader')
  assert.equal(response.state, 'succeeded')
  assert.equal(response.answer.text, '库存已核对')
  const stream = await fetch(f.base + events + '?after_seq=0', {
    headers: { ...f.headers('reader'), Accept: 'text/event-stream', 'Last-Event-ID': '1' },
    signal: AbortSignal.timeout(8000),
  })
  assert.equal(stream.status, 200)
  const body = await stream.text()
  assert.doesNotMatch(body, /id: 1\n|记录蓝色门店|库存已核对/)
  assert.match(body, /event: succeeded/)
  await f.stop()
  await f.start()
  assert.equal((await f.ok(api + 'read', { jobId }, 'reader')).answer.text, '库存已核对')
  const next = await f.ok(
    '/api/jobs',
    { sessionId, expectedRound: 1, submissionId: 'again', text: '继续' },
    'reader',
  )
  assert.equal((await runNode(f, 'node2', next.jobId)).state, 'done')
  const history = (await f.ok(api + 'list', { sessionId }, 'reader')).items
  assert.deepEqual(
    history.map((turn) => turn.jobId),
    [next.jobId, first.jobId],
  )
  const prompt = provider.calls.at(-1).request.messages[0].content
  assert.equal(prompt.split(question.text).length, 2)
  assert.equal(prompt.split('继续').length, 2)
  assert.deepEqual(await f.ok('/api/jobs', question, 'reader'), first)
  assert.equal(provider.calls.length, 4)
  const exportChat = () => f.ok(api + 'export', { jobId: next.jobId }, 'reader')
  const archive = await exportChat()
  assert.deepEqual(
    archive.items.map((turn) => [turn.round, turn.text, turn.answer]),
    [
      [1, question.text, '库存已核对'],
      [2, '继续', '库存已核对'],
    ],
  )
  assert.doesNotMatch(JSON.stringify(archive), /attemptId|basisId|reference|prompt|_id/)
  await f.reject(403, 'FORBIDDEN', api + 'export', { jobId })
  await f.stop()
  const reader = f.config.tenants[0].members.find((m) => m.actor === 'reader')
  reader.permissions = reader.permissions.filter((p) => p !== 'jobs.export')
  await f.start()
  await f.reject(403, 'FORBIDDEN', api + 'export', { jobId: next.jobId }, 'reader')
  assert.equal((await f.ok(api + 'read', { jobId: next.jobId }, 'reader')).answer.text, '库存已核对')
})

test('T12 | no duplicate file use or automatic rerouting after cancellation or withdrawal', async (t) => {
  const { f } = await journey(t, { capabilities: ['jobs'] })
  const target = await readyRelease(f, { fields: ['text', 'files'] })
  const file = await f.ok(api + 'upload', {
    requestId: 'file',
    name: '原始资料.csv',
    mediaType: 'text/csv',
    data: Buffer.from('sku,count\nitem,8').toString('base64'),
  })
  const input = { ...question, fileIds: [file.fileId] }
  await f.reject(404, 'NOT_VISIBLE', '/api/jobs', input, 'reader')
  const job = await f.ok('/api/jobs', input)
  const download = { jobId: job.jobId, fileId: file.fileId }
  assert.deepEqual((await f.ok(api + 'read', { jobId: job.jobId })).files, [file])
  const delivered = await f.ok(api + 'download', download)
  assert.equal(Buffer.from(delivered.chunks[0], 'base64').toString(), 'sku,count\nitem,8')
  await f.reject(404, 'NOT_VISIBLE', api + 'download', download, 'reader')
  await f.reject(404, 'NOT_VISIBLE', api + 'download', { ...download, jobId: 'other' })
  await f.ok(api + 'cancel', { jobId: job.jobId, requestId: 'withdraw', expectedRevision: job.revision })
  assert.equal((await f.ok(api + 'read', { jobId: job.jobId })).state, 'cancelled')
  await f.ok('/api/v1/deployments/stop', {
    basisId: target.basisId,
    expectedRevision: target.revision,
    requestId: 'quiet',
    finishUntil: Date.now() + 120000,
  })
  assert.deepEqual(await f.ok('/api/jobs', input), job)
  await f.reject(409, 'NO_ROUTE', '/api/jobs', { ...input, submissionId: 'different' })
  await f.ok('/api/v1/grants/revoke', {
    requestId: 'deny',
    basisId: target.basisId,
    expectedRevision: target.revision + 1,
  })
  await f.reject(404, 'NOT_VISIBLE', '/api/jobs', input)
  await f.reject(404, 'NOT_VISIBLE', '/api/jobs', { ...input, text: null })
  await f.reject(404, 'NOT_VISIBLE', api + 'download', download)
  await f.reject(404, 'NOT_VISIBLE', api + 'download', { fileId: file.fileId })
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_file_use').get().n),
    1,
  )
})

test('BA30 | a new round and a retry compete for the same session revision', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  await readyRelease(f)
  const first = await f.ok('/api/jobs', question)
  const { sessionId, jobId } = first
  const follow = { sessionId, submissionId: 'follow', expectedRound: 1, text: question.text }
  await f.reject(409, 'SESSION_BUSY', '/api/jobs', follow)
  const runtime = '/api/v1/runtime/'
  const { ticket } = await f.ok(runtime + 'claim', { jobId, requestId: 'claim' }, 'node')
  const aborted = await f.ok(
    runtime + 'observe',
    { requestId: 'refusal', ticket, outcome: 'unallocated', finalRefusal: true },
    'node',
  )
  assert.equal(aborted.state, 'aborted')
  const failed = await f.ok(api + 'read', { jobId })
  assert.equal(failed.state, 'failed')
  assert.equal(failed.retryable, true)
  const retry = { requestId: 'again', jobId, expectedRevision: failed.revision }
  const [advanced, retried] = await Promise.all([f.call('/api/jobs', follow), f.call(api + 'retry', retry)])
  assert.deepEqual([advanced.status, retried.status].sort(), [200, 409])
  const retriedFirst = retried.status === 200
  const winner = retriedFirst ? retried.body : advanced.body
  assert.equal(winner.jobId === jobId, retriedFirst)
  assert.equal(winner.sessionId, sessionId)
  assert.equal(winner.round, retriedFirst ? 1 : 2)
  assert.notEqual(winner.attemptId, first.attemptId)
  const calls = provider.calls.length
  assert.equal((await runNode(f, 'node2', retriedFirst ? winner.attemptId : winner.jobId)).state, 'done')
  assert.equal(provider.calls.length, calls + 1)
  const latest = retriedFirst ? await f.ok('/api/jobs', follow) : winner
  assert.equal(latest.round, 2)
  assert.notEqual(latest.jobId, jobId)
  assert.deepEqual(await f.ok('/api/jobs', follow), latest)
  assert.equal((await f.call(api + 'retry', { ...retry, requestId: 'too-late' })).status, 409)
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_job').get().n),
    2,
  )
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_job_attempt').get().n),
    retriedFirst ? 3 : 2,
  )
})

test('T27 | streaming snapshots resume at UTF-16 boundaries without consuming event IDs', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  await readyRelease(f, { config: { ...baseConfig, delivery: 'stream' } })
  assert.equal(provider.calls.at(-1).request.stream, true)
  const first = await f.ok('/api/jobs', question, 'reader')
  const { jobId } = first
  const release = Promise.withResolvers()
  provider.state.parts = ['已查🔎', '库存', '充足']
  provider.state.partial = async (index) => {
    if (!index) await release.promise
  }
  const executing = runNode(f, 'node', jobId)
  try {
    await eventually(async () => {
      const page = await f.ok(api + 'events', { jobId, after_seq: 0 }, 'reader')
      return page.answer?.text === '已查🔎'
    })
    const partial = await f.ok(api + 'events', { jobId, after_seq: 0 }, 'reader')
    assert.equal(partial.answer.length, 4)
    assert.equal(partial.answer.attemptId, first.attemptId)
    assert.equal(partial.answer.offset, 0)
    assert.equal(partial.terminal, false)
    const resumed = await f.ok(api + 'events', { jobId, after_seq: partial.lastSeq }, 'reader')
    assert.equal(resumed.items.length, 0)
    assert.deepEqual(resumed.answer, partial.answer)
    const cursor = { jobId, after_seq: partial.lastSeq }
    const seen = { ...cursor, seenAttempt: first.attemptId, seenUpdatedMs: partial.answer.updatedMs }
    const { answer, ...state } = resumed
    assert.deepEqual(await f.ok(api + 'events', { ...cursor, stateOnly: true }, 'reader'), state)
    assert.deepEqual(await f.ok(api + 'events', seen, 'reader'), state)
    assert.deepEqual(await f.ok(api + 'events', { ...seen, seenAttempt: 'earlier' }, 'reader'), resumed)
    await f.reject(
      400,
      'INVALID_REQUEST',
      api + 'events',
      { ...cursor, seenAttempt: first.attemptId },
      'reader',
    )
    await f.reject(400, 'INVALID_REQUEST', api + 'events', { ...cursor, stateOnly: 1 }, 'reader')
    await f.reject(404, 'NOT_VISIBLE', api + 'events', seen)
    await f.reject(404, 'NOT_VISIBLE', api + 'events', { jobId, after_seq: 0 })
  } finally {
    release.resolve()
  }
  assert.equal((await executing).state, 'done')
  const final = await f.ok(api + 'read', { jobId }, 'reader')
  assert.equal(final.answer.text, '已查🔎库存充足')
  const timeline = await fetch(f.base + '/api/jobs/' + jobId + '/events', {
    headers: { ...f.headers('reader'), Accept: 'text/event-stream' },
  })
  const text = await timeline.text()
  const frame = text.match(/event: answer\ndata: ([^\n]+)/)
  assert.ok(frame)
  assert.deepEqual(JSON.parse(frame[1]), final.answer)
  const state = await fetch(f.base + '/api/jobs/' + jobId + '/events', {
    headers: { ...f.headers('reader'), Accept: 'text/event-stream', 'X-Mira-Progress': 'state' },
  })
  assert.equal(state.status, 200)
  assert.equal(await state.text(), text.replace(/event: answer\ndata: [^\n]+\n\n/, ''))
  assert.doesNotMatch(text, /id: \d+\nevent: answer/)
  assert.equal(provider.calls.length, 3)
})

test('T27 | streaming follow-ups keep one answer per turn and never resend a truncated delivery', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  await readyRelease(f, { config: { ...baseConfig, delivery: 'stream' } })
  const before = provider.calls.length
  const submit = (input) => f.ok('/api/jobs', input, 'reader')
  const read = ({ jobId }) => f.ok(api + 'read', { jobId }, 'reader')
  const first = await submit(question)
  const { sessionId } = first
  provider.state.parts = ['蓝色门店', '有 5 箱']
  assert.equal((await runNode(f, 'node', first.jobId)).state, 'done')

  const follow = { sessionId, expectedRound: 1, submissionId: 'follow', text: '补录两箱后呢？' }
  const [second, replay] = await Promise.all([submit(follow), submit(follow)])
  assert.deepEqual(second, replay)
  provider.state.parts = ['共', ' 7 箱']
  assert.equal((await runNode(f, 'node2', second.jobId)).state, 'done')
  assert.equal((await read(second)).answer.text, '共 7 箱')
  assert.deepEqual(await submit(follow), second)
  assert.equal(provider.calls.length, before + 2)

  const last = { sessionId, expectedRound: 2, submissionId: 'final', text: '请复述结果' }
  const third = await submit(last)
  provider.state.parts = ['未完成的回答']
  provider.state.truncate = true
  await assert.rejects(runNode(f, 'node', third.jobId), /generate \(HTTP 409\)/)
  const prompt = provider.calls.at(-1).request.messages[0].content
  const history = `用户\n${question.text}\n助手\n蓝色门店有 5 箱\n用户\n${follow.text}\n助手\n共 7 箱\n`
  assert.ok(prompt.endsWith(history + '用户\n' + last.text))
  const pending = await read(third)
  assert.equal(pending.state, 'unknown')
  assert.equal(pending.answer, undefined)
  assert.deepEqual(await submit(last), third)
  const retry = { jobId: third.jobId, requestId: 'blocked', expectedRevision: pending.revision }
  await f.reject(409, 'REVISION_CONFLICT', api + 'retry', retry, 'reader')
  assert.equal((await read(first)).answer.text, '蓝色门店有 5 箱')
  assert.equal((await read(second)).answer.text, '共 7 箱')
  assert.equal(provider.calls.length, before + 3)
})

test('BA27/29/33 | scheduled turns survive restart, block early claims and leave no run after cancellation', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  await readyRelease(f)
  const runs = () => f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_execution_run').get().n)
  const claim = (jobId, key) => f.ok('/api/v1/runtime/claim', { jobId, requestId: key }, 'node')
  for (const due of [null, 0, 1.25, Date.now() - 100, Date.now() + 366 * 86400000])
    await f.reject(400, 'INVALID_REQUEST', '/api/jobs', { ...question, due })
  const due = Date.now() + 60000
  const first = await f.ok('/api/jobs', { ...question, due })
  assert.equal(first.state, 'scheduled')
  assert.equal(first.due, due)
  assert.deepEqual(await f.ok('/api/jobs', { due, ...question }), first)
  await f.reject(409, 'SUBMISSION_CONFLICT', '/api/jobs', { ...question, due: due + 1 })
  assert.equal((await claim(first.jobId, 'early')).state, 'idle')
  assert.equal(runs(), 0)
  await f.ok(api + 'cancel', { requestId: 'withdraw', jobId: first.jobId, expectedRevision: first.revision })
  assert.equal((await claim(first.jobId, 'late')).state, 'idle')
  assert.equal(runs(), 0)
  const calls = provider.calls.length
  const input = { ...question, submissionId: 'second', due: Date.now() + 1300 }
  const next = await f.ok('/api/jobs', input)
  await f.stop()
  await f.start()
  await eventually(async () => Date.now() >= input.due)
  assert.deepEqual(await f.ok('/api/jobs', input), next)
  const claims = await Promise.allSettled(['node', 'node2'].map((n) => runNode(f, n, next.jobId)))
  assert.equal(claims.filter((r) => r.status === 'fulfilled' && r.value.state === 'done').length, 1)
  assert.equal(runs(), 1)
  assert.equal(provider.calls.length, calls + 1)
  const events = await f.ok(api + 'events', { jobId: next.jobId, after_seq: 0 })
  assert.deepEqual(
    events.items.map((item) => item.type),
    ['scheduled', 'running', 'succeeded'],
  )
})

test('T05/T12/T27 | source withdrawal hides answers, references, submissions and SSE for every dependent turn', async (t) => {
  let service
  const { f } = await journey(t, {
    capabilities: ['jobs', 'knowledge', 'governance'],
    setup: async (f) => {
      service = await knowledgeSource(t, f, 'ragflow')
      allow(f, 'reviewer', 'knowledge', 'search citation')
    },
  })
  await bindSource(f, service, 'ragflow')
  const { basisId } = await readyRelease(f, {
    fields: ['text', 'knowledge'],
    config: { ...baseConfig, knowledgeRevision: 1 },
  })
  const kb = '/api/v1/knowledge/'
  const {
    items: [citation],
  } = await f.ok(kb + 'search', { requestId: 'read', expectedRevision: 1, query: '流程' })
  const { citationId } = citation
  const { title } = await f.ok(kb + 'citation', { citationId })
  const input = { ...question, basisId, citationIds: [citationId] }
  const first = await f.ok('/api/jobs', input)
  assert.equal((await runNode(f, 'node', first.jobId)).state, 'done')
  const snapshot = await f.ok(api + 'read', { jobId: first.jobId })
  assert.deepEqual(snapshot.citations, [{ citationId, title }])
  const trace = await f.ok('/api/v1/governance/trace', { jobId: first.jobId })
  assert.deepEqual(
    trace.segments.find((row) => row.kind === 'knowledge').items.map((item) => item.id),
    [citationId],
  )
  assert.doesNotMatch(JSON.stringify(trace), /只读片段|使用指南|蓝色门店/)
  const second = await f.ok('/api/jobs', {
    sessionId: first.sessionId,
    expectedRound: 1,
    submissionId: 'follow',
    text: '归纳一下',
  })
  assert.equal((await runNode(f, 'node', second.jobId)).state, 'done')
  assert.ok((await f.ok(api + 'read', { jobId: second.jobId })).answer.finished)
  await f.ok(kb + 'disable', { expectedRevision: 1, requestId: 'revoke' })
  await f.reject(404, 'NOT_VISIBLE', '/api/jobs', input)
  for (const query of [{}, { view: 'home' }, { sessionId: first.sessionId }])
    assert.deepEqual((await f.ok(api + 'list', query)).items, [])
  for (const { jobId } of [first, second]) {
    await f.reject(404, 'NOT_VISIBLE', '/api/v1/governance/trace', { jobId })
    for (const op of ['read', 'answer', 'events'])
      await f.reject(404, 'NOT_VISIBLE', api + op, { jobId, ...(op === 'events' ? { after_seq: 0 } : {}) })
    const timeline = await fetch(f.base + '/api/jobs/' + jobId + '/events', {
      headers: { ...f.headers('admin'), Accept: 'text/event-stream' },
    })
    assert.equal(timeline.status, 404)
    assert.doesNotMatch(await timeline.text(), /库存|只读片段|使用指南/)
  }
})

test('T12 BA28 | retirement closes execution, original receipt survives until independent access is withdrawn', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  const route = await readyRelease(f)
  const input = { ...question, basisId: route.basisId }
  const original = await f.ok('/api/jobs', input, 'reader')
  const read = () => f.ok('/api/jobs', input, 'reader')
  const count = () =>
    f.sql((db) =>
      ['m_job', 'm_submission', 'm_job_attempt', 'm_metered_call'].map(
        (table) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n,
      ),
    )
  assert.equal((await runNode(f, 'node', original.jobId)).state, 'done')
  const before = count(),
    calls = provider.calls.length
  await f.ok('/api/v1/deployments/stop', {
    basisId: route.basisId,
    expectedRevision: route.revision,
    requestId: 'end',
  })
  assert.deepEqual(await read(), original)
  await f.ok('/api/v1/agents/withdraw', { agentId, expectedRevision: route.version, requestId: 'offline' })
  await f.start()
  assert.deepEqual(await read(), original)
  await f.reject(409, 'SUBMISSION_CONFLICT', '/api/jobs', { ...input, version: 99 }, 'reader')
  await f.reject(409, 'NO_ROUTE', '/api/jobs', { ...input, submissionId: 'new' }, 'reader')
  await f.reject(404, 'NOT_VISIBLE', api + 'read', { jobId: original.jobId }, 'reader')
  await f.ok('/api/v1/models/disable', { id: 'basic', requestId: 'retire', expectedRevision: 1 })
  assert.deepEqual(await read(), original)
  await f.ok('/api/v1/connections/revoke', {
    id: 'inference',
    version: 1,
    target: 'sales',
    purpose: 'chat',
    requestId: 'revoke',
    expectedRevision: 1,
  })
  await f.reject(404, 'NOT_VISIBLE', '/api/jobs', input, 'reader')
  await f.reject(404, 'NOT_VISIBLE', '/api/jobs', { ...input, text: 'changed' }, 'reader')
  assert.deepEqual(count(), before)
  assert.equal(provider.calls.length, calls)
})

test('MV06 | first activation is a stable deployment fact, distinct from retirement', async (t) => {
  const { f } = await journey(t)
  const pending = Date.now()
  const { basisId, revision } = await readyRelease(f)
  const deployments = '/api/v1/deployments/'
  const current = async () => (await f.ok(deployments + 'list')).items.find((row) => row.basisId === basisId)
  const opened = await current()
  assert.ok(opened.activatedMs >= pending && opened.activatedMs <= Date.now())
  await f.ok(deployments + 'stop', { basisId, requestId: 'stop', expectedRevision: revision })
  await f.start()
  const stopped = await current()
  assert.equal(stopped.activatedMs, opened.activatedMs)
  assert.ok(stopped.stoppedMs >= opened.activatedMs && stopped.stoppedMs <= stopped.finishUntil)
})

test('AI10/T59 | concurrent A/B releases use their original tool and service digests with the catalog offline', async (t) => {
  const { frozenScenario } = await import('./db03-tool-samples.mjs')
  const { form } = await import('../authorization/onboarding.mjs')
  const { f, tool, key, create, publish, disconnect, observed, calls } = await frozenScenario(t)
  const a = await readyRelease(f, { fields: ['text', 'tools'] })
  const b = await create()
  assert.notEqual(a.version, b.version)
  const twin = await publish({ ...form(), connectionId: 'coast', serviceId: 'coastal' })
  assert.equal(twin.tools[0].name, tool.name)
  assert.notEqual(twin.digest, tool.serviceDigest)
  disconnect()
  const paths = (await f.ok('/api/v1/agents/available', {})).items
  assert.deepEqual(paths.find((v) => v.basisId === a.basisId).tools, [])
  assert.deepEqual(paths.find((v) => v.basisId === b.basisId).tools, [tool])
  await f.reject(403, 'FORBIDDEN', '/api/jobs', { ...question, basisId: a.basisId, tool })
  await f.reject(400, 'INVALID_REQUEST', '/api/jobs', { ...question, basisId: b.basisId, tool: tool.name })
  for (const bad of [
    { version: 2 },
    { toolVersion: 2 },
    { grantRevision: 2 },
    { serviceDigest: twin.digest },
    { policy: { ...tool.policy, revision: 2 } },
  ])
    await f.reject(403, 'FORBIDDEN', '/api/jobs', {
      ...question,
      basisId: b.basisId,
      tool: { ...tool, ...bad },
    })
  const job = await f.ok('/api/jobs', { ...question, basisId: b.basisId, tool })
  const { jobId } = job
  assert.equal(job.state, 'waiting')
  const path = '/api/v1/enterprise/'
  const prepare = {
    jobId,
    requestId: 'branches',
    step: 'read',
    ordinal: 1,
    tool: key,
    args: { store: 'NB02' },
  }
  await f.reject(403, 'FORBIDDEN', path + 'prepare', { ...prepare, args: { store: 'other' } })
  const ready = await f.ok(path + 'prepare', prepare)
  await f.stop()
  await f.start()
  const result = await f.ok(path + 'dispatch', {
    id: ready.id,
    requestId: 'dispatch',
    expectedRevision: ready.revision,
  })
  assert.equal(result.status, 'succeeded')
  assert.deepEqual(result.result.rows, [{ sku: 'MILK-01', available: 64 }])
  const receipt = await f.ok(api + 'read', { jobId })
  const done = await f.ok(api + 'resume', {
    jobId,
    requestId: 'resume',
    expectedRevision: receipt.revision,
    receiptOnly: true,
  })
  assert.equal(done.state, 'succeeded')
  assert.match((await f.ok(api + 'read', { jobId })).answer.text, /MILK-01/)
  assert.deepEqual(calls.at(-1), { store: 'NB02', path: '/inventory/branches' })
  assert.deepEqual(
    observed.filter((o) => o.path.endsWith('/invocations')).map((o) => o.registration),
    [tool],
  )
  assert.equal(observed.filter((o) => o.discovery).length, 0)
})
