import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  agents,
  agentId,
  allow,
  saveDraft,
  baseConfig,
  journey,
  candidate,
  publish,
  route,
} from './db03-journey.mjs'

test('T25 + T10 | pinned isolated trial, revision fences, natural-person review and non-monotone release order', async (t) => {
  const { f, provider } = await journey(t)
  const draft = await f.ok('/api/action', saveDraft)
  assert.equal(draft.revision, 1)
  await f.reject(409, 'REVISION_CONFLICT', '/api/action', { ...saveDraft, requestId: 'stale' })
  await f.reject(403, 'FORBIDDEN', agents + 'draft', { agentId, draftId: 'first' }, 'reader')
  const selection = { agentId, draftId: 'first', expectedRevision: 1 }
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', {
    ...selection,
    requestId: 'no-trial',
    reserve: false,
  })
  const first = await candidate(f, { existing: true, reserve: true })
  assert.equal(first.reservedVersion, 1)
  const panel = (await f.ok(agents + 'reviewList', {}, 'reviewer')).items[0]
  assert.equal(panel.reviewId, first.reviewId)
  assert.deepEqual(panel.tools, [])
  assert.equal(panel.delivery, 'whole')
  assert.equal(panel.inventoryReviewers, 0)
  assert.equal(panel.votesCast, 0)
  assert.equal(panel.canDecide, true)
  assert.equal((await f.ok(agents + 'reviewList')).items[0].canDecide, false)
  assert.doesNotMatch(JSON.stringify(panel), /你是仓储复核员|connection_id|content_id/)
  await f.reject(403, 'FORBIDDEN', agents + 'reviewList', {}, 'reader')
  await f.reject(403, 'FORBIDDEN', agents + 'decide', {
    requestId: 'self',
    reviewId: first.reviewId,
    digest: first.digest,
    expectedRevision: 1,
    decision: 'approved',
  })
  const second = await candidate(f, { draftId: 'second', config: { ...baseConfig, prompt: '复核台账' } })
  assert.equal((await publish(f, second)).version, 2)
  assert.equal((await publish(f, first)).version, 1)
  assert.equal(provider.calls.length, 3)
  const stats = f.sql((db) =>
    db.prepare("SELECT count(*) n FROM m_test_allocation WHERE state='released'").get(),
  )
  assert.equal(stats.n, 2)
  const baseline = { agentId, draftId: 'base', requestId: 'base', expectedRevision: 0, version: 1 }
  await f.ok(agents + 'start', baseline)
  await f.ok(agents + 'rollback', { ...baseline, draftId: 'back', requestId: 'back', version: 2 })
  const diff = await f.ok(agents + 'diff', { agentId, before: 'base', after: 'back' })
  assert.ok(diff.changed.includes('prompt'))
  await f.reject(409, 'NO_ROUTE', agents + 'resolveRoute', { agentId }, 'reader')
})

test('T10 | sample fingerprints and delivery mode cannot reuse stale evidence', async (t) => {
  const { f } = await journey(t, { requireTests: false })
  const info = await candidate(f, { skip: true })
  assert.equal(info.verified, false)
  await publish(f, info)
  const sample = { id: 'check', question: '库存', required: true, contains: '核对' }
  const set = { agentId, samples: [sample], requestId: 'test-set', expectedRevision: 0 }
  await f.ok(agents + 'setSamples', set)
  const command = {
    agentId,
    draftId: 'first',
    expectedRevision: 1,
    sampleId: 'check',
    requestId: 'run-check',
  }
  const trial = await f.ok('/api/run', command)
  assert.equal(trial.state, 'verified')
  assert.deepEqual(await f.ok('/api/run', command), trial)
  await f.ok(agents + 'setSamples', {
    ...set,
    samples: [{ ...sample, question: '今日库存' }],
    requestId: 'changed',
    expectedRevision: 1,
  })
  const submit = { agentId, draftId: 'first', requestId: 'new', expectedRevision: 1, reserve: false }
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', submit)
  await f.ok('/api/action', {
    ...saveDraft,
    config: { ...baseConfig, delivery: 'stream' },
    requestId: 'stream',
    expectedRevision: 1,
  })
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', { ...submit, expectedRevision: 2 })
})

test('T11 + T26 | acceptance never expands fields and automatic routing never combines distinct payers', async (t) => {
  const { f } = await journey(t)
  const first = await publish(f, await candidate(f))
  const a = await route(f, first.version)
  const resolve = agents + 'resolveRoute'
  assert.equal((await f.ok(resolve, { agentId }, 'reader')).basisId, a.basisId)
  await f.reject(409, 'NO_ROUTE', resolve, { agentId }, 'reader', 'store')
  await f.reject(403, 'FORBIDDEN', '/api/v1/bindings/narrow', {
    basisId: a.basisId,
    requestId: 'wider',
    expectedRevision: a.revision,
    fields: ['text', 'files'],
  })
  const b = await route(f, first.version, { payer: 'source', key: 'other' })
  await f.reject(409, 'ROUTE_REQUIRED', resolve, { agentId }, 'reader')
  assert.equal((await f.ok(resolve, { agentId, basisId: b.basisId }, 'reader')).payer, 'source')
  await f.ok('/api/v1/grants/revoke', {
    requestId: 'close',
    basisId: b.basisId,
    expectedRevision: b.revision,
  })
  assert.equal((await f.ok(resolve, { agentId }, 'reader')).basisId, a.basisId)
  const next = await publish(f, await candidate(f, { draftId: 'next' }))
  const d = await route(f, next.version)
  await f.ok('/api/v1/deployments/setDefault', {
    requestId: 'default',
    basisId: a.basisId,
    expectedRevision: 0,
  })
  await f.ok('/api/v1/deployments/pilot', {
    requestId: 'pilot',
    basisId: d.basisId,
    expectedRevision: 0,
    members: ['reader'],
    expiresMs: Date.now() + 60000,
  })
  assert.equal((await f.ok(resolve, { agentId }, 'reader')).version, 2)
  assert.equal((await f.ok(resolve, { agentId })).version, 1)
})

test('T25 | editor suggests only authorized defaults and keeps the draft incomplete', async (t) => {
  const { f } = await journey(t)
  const path = agents + 'options'
  await f.reject(403, 'FORBIDDEN', path, { agentId }, 'reader')
  await f.ok('/api/v1/models/setDefault', {
    id: 'basic',
    expectedRevision: 1,
    requestId: 'choose',
    settingsRevision: 1,
  })
  const options = await f.ok(path, { agentId })
  assert.deepEqual(options.models, [{ id: 'basic', version: 1, preferred: true }])
  assert.deepEqual(options.environments, [
    { environmentId: 'stock', suiteId: 'E3', revision: 1, preferred: true },
  ])
  assert.equal(JSON.stringify(options).includes('connection'), false)
  await f.ok('/api/action', { ...saveDraft, config: {} })
  const input = { agentId, draftId: 'first' }
  assert.deepEqual((await f.ok(agents + 'draft', input)).config, {})
  await f.reject(409, 'INCOMPLETE_DRAFT', '/api/run', {
    ...input,
    expectedRevision: 1,
    requestId: 'empty',
    question: '测试',
  })
  await f.ok('/api/v1/models/disable', { id: 'basic', expectedRevision: 1, requestId: 'disable' })
  assert.deepEqual((await f.ok(path, { agentId })).models, [])
})

test('T26 | a renewed pilot has its own membership and stays pinned to the approved baseline', async (t) => {
  const members = Array.from({ length: 100 }, (_, i) => 'member-' + i)
  const { f } = await journey(t, {
    requireTests: false,
    setup(f) {
      const company = f.config.tenants[0]
      for (const actor of members) {
        company.members.push({
          actor,
          space: 'sales',
          permissions: ['jobs.submit', 'models.use'],
          node: false,
        })
        company.spaces[0].members.push(actor)
      }
    },
  })
  const baseline = await route(f, (await publish(f, await candidate(f, { skip: true }))).version)
  const target = await route(
    f,
    (await publish(f, await candidate(f, { draftId: 'next', skip: true }))).version,
  )
  const path = '/api/v1/deployments/'
  await f.ok(path + 'setDefault', { requestId: 'base', basisId: baseline.basisId, expectedRevision: 0 })
  const pilot = {
    basisId: target.basisId,
    requestId: 'too-many',
    expectedRevision: 0,
    members: ['reader', ...members],
    expiresMs: Date.now() + 60000,
  }
  await f.reject(400, 'INVALID_REQUEST', path + 'pilot', pilot)
  await f.reject(403, 'FORBIDDEN', path + 'pilot', { ...pilot, requestId: 'machine', members: ['node'] })
  const end = Date.now() + 2200
  const first = await f.ok(path + 'pilot', {
    ...pilot,
    requestId: 'pilot',
    members: ['reader', ...members.slice(1)],
    expiresMs: end,
  })
  assert.equal(first.revision, 1)
  assert.equal((await f.ok(agents + 'resolveRoute', { agentId }, 'reader')).version, 2)
  await f.reject(409, 'PILOT_EXISTS', path + 'pilot', { ...pilot, requestId: 'concurrent', members })
  await pause(Math.max(0, end - Date.now() + 20))
  assert.equal((await f.ok(agents + 'resolveRoute', { agentId }, 'reader')).version, 1)
  const next = await f.ok(path + 'pilot', {
    ...pilot,
    requestId: 'later',
    expectedRevision: 1,
    members: ['admin'],
  })
  assert.equal(next.revision, 2)
  assert.equal((await f.ok(agents + 'resolveRoute', { agentId })).version, 2)
  assert.equal((await f.ok(agents + 'resolveRoute', { agentId }, 'reader')).version, 1)
  await f.ok('/api/v1/grants/revoke', {
    requestId: 'withdraw',
    basisId: baseline.basisId,
    expectedRevision: baseline.revision,
  })
  await f.reject(409, 'NO_ROUTE', agents + 'resolveRoute', { agentId })
})

test('T11 | personal authorization works without a business space and does not grant the recipient admin rights', async (t) => {
  const { f } = await journey(t, {
    requireTests: false,
    setup(f) {
      allow(f, 'reader', 'bindings', 'list accept narrow withdraw')
      allow(f, 'reader', 'deployments', 'activate setDefault list')
    },
  })
  const version = await publish(f, await candidate(f, { skip: true }))
  const path = await route(f, version.version, { targetKind: 'member', target: 'reader', receiver: 'reader' })
  const selection = await f.ok(
    agents + 'resolveRoute',
    { agentId, basisId: path.basisId },
    'reader',
    '@personal',
  )
  assert.equal(selection.targetKind, 'member')
  await f.reject(
    403,
    'FORBIDDEN',
    '/api/v1/deployments/setDefault',
    { requestId: 'personal', expectedRevision: 0, basisId: path.basisId },
    'reader',
    '@personal',
  )
  await f.reject(
    409,
    'NO_ROUTE',
    agents + 'resolveRoute',
    { agentId, basisId: path.basisId },
    'admin',
    '@personal',
  )
})

test('T11 | one authorization at a time, preview is counts only and a cancelled request cannot be approved', async (t) => {
  const { f } = await journey(t, { capabilities: ['jobs'] })
  const { version } = await publish(f, await candidate(f))
  const grants = '/api/v1/grants/'
  const pending = await f.ok(grants + 'issue', {
    requestId: 'pending',
    expectedRevision: 0,
    agentId,
    version,
    targetKind: 'space',
    target: 'sales',
    purpose: 'chat',
    fields: ['text'],
    payer: 'consumer',
    expiresMs: Date.now() + 120000,
  })
  const request = { basisId: pending.basisId, expectedRevision: 1 }
  await f.reject(403, 'FORBIDDEN', grants + 'approve', {
    ...request,
    requestId: 'self-review',
    digest: pending.digest,
  })
  const path = await route(f, version)
  const other = await route(f, version, { target: 'store', key: 'another' })
  const { basisId } = path
  const submitted = await f.ok(
    '/api/jobs',
    { basisId, submissionId: 'only', agentId, text: '个人信息不应出现在影响预览中' },
    'reader',
  )
  const preview = await f.ok(grants + 'impact', { basisId })
  assert.equal(preview.sessions, 1)
  assert.equal(preview.unfinishedJobs, 1)
  assert.equal((await f.ok(grants + 'impact', { basisId: other.basisId })).sessions, 0)
  assert.doesNotMatch(JSON.stringify(preview), /个人信息|reader|jobId|sessionId/)
  await f.reject(403, 'FORBIDDEN', grants + 'impact', { basisId }, 'admin', 'store')
  await f.ok(
    '/api/v1/jobs/cancel',
    { requestId: 'cancel', jobId: submitted.jobId, expectedRevision: submitted.revision },
    'reader',
  )
  assert.equal((await f.ok(grants + 'impact', { basisId })).unfinishedJobs, 0)
  const cancel = await f.ok(grants + 'revoke', { ...request, requestId: 'cancel-grant' })
  assert.equal(cancel.state, 'revoked')
  await f.reject(
    409,
    'REVISION_CONFLICT',
    grants + 'approve',
    { ...request, requestId: 'after', digest: pending.digest },
    'reviewer',
  )
})

const editorTrial = {
  agentId,
  draftId: 'first',
  expectedRevision: 1,
  question: '核对库存',
  requestId: 'editor-trial',
}
async function trialStream(f, accept = 'text/event-stream', input = editorTrial) {
  const response = await fetch(f.base + '/api/run', {
    method: 'POST',
    headers: { ...f.headers(), Accept: accept },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15000),
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type').split(';')[0], accept)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  return {
    cancel: () => reader.cancel().catch(() => {}),
    async next() {
      for (;;) {
        if (buffer.includes('\n')) {
          const pos = buffer.indexOf('\n'),
            line = buffer.slice(0, pos)
          buffer = buffer.slice(pos + 1)
          if (line && !line.startsWith('event:')) return JSON.parse(line.replace(/^data: /, ''))
          continue
        }
        const { value, done } = await reader.read()
        if (done) return null
        buffer += value
      }
    },
  }
}
function allocation(f, runId) {
  return f.sql((db) =>
    db
      .prepare(
        'SELECT t.state AS result,t.proof_id AS proof,a.state AS allocation FROM m_test_run t JOIN m_test_allocation a USING(tenant_id,run_id) WHERE t.run_id=?',
      )
      .get(runId),
  )
}
const receiptPath = agents + 'trialReceipt'
test('T10 | editor SSE shows partial output before completion, confirms delivery once and never creates a job', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  await f.ok('/api/action', { ...saveDraft, config: { ...baseConfig, delivery: 'stream' } })
  const gate = Promise.withResolvers()
  provider.state.parts = ['已查🔎', '库存']
  provider.state.partial = async (index) => {
    if (index === 0) await gate.promise
  }
  let stream, runId
  try {
    stream = await trialStream(f)
    const start = await stream.next()
    runId = start.runId
    assert.deepEqual(start, { type: 'started', runId, delivery: 'stream' })
    assert.deepEqual(await stream.next(), { type: 'snapshot', runId, answer: '已查🔎' })
    assert.equal(allocation(f, runId).allocation, 'held')
  } finally {
    gate.resolve()
  }
  let ready = await stream.next()
  while (ready.type === 'snapshot') ready = await stream.next()
  assert.equal(ready.type, 'receipt')
  assert.equal(ready.answer, '已查🔎库存')
  assert.equal(ready.runId, runId)
  const ack = { runId, receiptId: ready.receiptId }
  await f.reject(404, 'NOT_VISIBLE', receiptPath, ack, 'reader')
  await f.reject(404, 'NOT_VISIBLE', receiptPath, { ...ack, runId: 'other' })
  assert.equal(allocation(f, runId).result, 'pending')
  assert.deepEqual(await f.ok(receiptPath, ack), { runId, received: true })
  const done = await stream.next()
  assert.deepEqual(done, {
    type: 'result',
    result: { runId, answer: ready.answer, delivery: 'stream', state: 'verified' },
  })
  assert.equal(await stream.next(), null)
  assert.equal(allocation(f, runId).allocation, 'released')
  assert.deepEqual(await f.ok('/api/run', editorTrial), done.result)
  assert.equal(provider.calls.length, 2)
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) n FROM m_job').get().n),
    0,
  )
})
test('T10 | whole answer withheld until complete, closed editor leaves no proof or reserved trial', async (t) => {
  const { f, provider } = await journey(t)
  await f.ok('/api/action', saveDraft)
  const trial = await trialStream(f, 'application/x-ndjson')
  const { runId, delivery } = await trial.next()
  assert.equal(delivery, 'whole')
  const ready = await trial.next()
  assert.equal(ready.type, 'receipt')
  assert.equal(ready.answer, provider.state.response)
  await trial.cancel()
  for (let i = 0; i < 125 && allocation(f, runId).result === 'pending'; i++) await pause(100)
  assert.deepEqual({ ...allocation(f, runId) }, { result: 'failed', proof: null, allocation: 'released' })
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', {
    agentId,
    draftId: 'first',
    expectedRevision: 1,
    requestId: 'no-proof',
    reserve: false,
  })
  assert.deepEqual(await f.ok('/api/run', editorTrial), { runId, delivery, state: 'failed' })
  assert.equal(provider.calls.length, 2)
})
test('T10 | control restart cannot turn an unacknowledged interactive trial into evidence', async (t) => {
  const { f, provider } = await journey(t)
  await f.ok('/api/action', saveDraft)
  const trial = await trialStream(f)
  const { runId } = await trial.next()
  const ready = await trial.next()
  assert.equal(ready.type, 'receipt')
  await f.start()
  await trial.cancel()
  await f.reject(404, 'NOT_VISIBLE', receiptPath, { runId, receiptId: ready.receiptId })
  assert.deepEqual({ ...allocation(f, runId) }, { result: 'failed', proof: null, allocation: 'released' })
  assert.equal((await f.ok('/api/run', editorTrial)).state, 'failed')
  assert.equal(provider.calls.length, 2)
})

test('T10 | readiness reports missing mandatory samples, alternate delivery cannot prove a different mode', async (t) => {
  const { f, provider } = await journey(t)
  await f.ok('/api/action', saveDraft)
  const selection = { agentId, draftId: 'first', expectedRevision: 1 }
  const path = agents + 'readiness'
  await f.reject(403, 'FORBIDDEN', path, selection, 'reader')
  await f.reject(409, 'REVISION_CONFLICT', path, { ...selection, expectedRevision: 2 })
  const empty = {
    draftRevision: 1,
    sampleRevision: 0,
    delivery: 'whole',
    verified: false,
    needsTrial: true,
    missingRequired: 0,
  }
  assert.deepEqual(await f.ok(path, selection), empty)
  const sample = { id: 'first', question: '库存', contains: '核对', required: true }
  await f.ok(agents + 'setSamples', {
    agentId,
    samples: [sample, { ...sample, id: 'second', question: '第二题', required: false }],
    requestId: 'samples',
    expectedRevision: 0,
  })
  assert.deepEqual(await f.ok(path, selection), { ...empty, sampleRevision: 1, missingRequired: 1 })
  const input = {
    ...selection,
    requestId: 'stream',
    delivery: 'stream',
    sampleId: 'first',
    expectedSampleRevision: 1,
  }
  const callsBefore = provider.calls.length
  await f.reject(409, 'SAMPLE_SET_CHANGED', '/api/run', {
    ...input,
    requestId: 'stale',
    expectedSampleRevision: 0,
  })
  assert.equal(provider.calls.length, callsBefore)
  const stream = await f.ok('/api/run', input)
  assert.equal(stream.state, 'verified')
  assert.equal(stream.delivery, 'stream')
  assert.equal(provider.calls.at(-1).request.stream, true)
  assert.deepEqual(await f.ok(path, selection), { ...empty, sampleRevision: 1, missingRequired: 1 })
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', {
    ...selection,
    requestId: 'other-mode',
    reserve: false,
  })
  await f.ok('/api/run', { ...input, requestId: 'whole', delivery: 'whole' })
  assert.deepEqual(await f.ok(path, selection), {
    ...empty,
    sampleRevision: 1,
    verified: true,
    needsTrial: false,
  })
  await f.reject(409, 'SAMPLE_SET_CHANGED', agents + 'submit', {
    ...selection,
    requestId: 'old-submit',
    reserve: true,
    expectedSampleRevision: 0,
  })
  assert.equal(provider.calls.length, 3)
  assert.equal((await f.ok(agents + 'reviewList')).items.length, 0)
})

test('T22 | editor binds live shared roles and referenced skills by local ID without copying the source', async (t) => {
  const { f } = await journey(t)
  const store = (url, data) => f.ok(url, data, 'admin', 'store')
  const choices = async () => (await store(agents + 'options', { agentId })).received
  const catalog = '/api/v1/catalog/'
  await f.ok('/api/v1/souls/import', {
    id: 'auditor',
    title: '复核员',
    expectedRevision: 0,
    requestId: 'role',
    body: '私有角色指令',
    overwrite: false,
  })
  await f.ok('/api/v1/skills/save', {
    requestId: 'skill',
    id: 'stock',
    title: '核对',
    expectedRevision: 0,
    manifest: '---\nname: stock\ndescription: 账本\n---\n内部台账',
    files: [],
    deleted: [],
  })
  async function offer(kind, id, mode) {
    await f.ok('/api/v1/' + kind + 's/publish', { requestId: kind + '-publish', id, expectedRevision: 1 })
    const { itemId, digest } = await f.ok(catalog + 'submit', {
      kind,
      id,
      mode,
      version: 1,
      target: 'store',
      expiresMs: Date.now() + 600000,
      expectedRevision: 0,
      requestId: kind + '-submit',
      portable: [],
    })
    await f.ok(
      catalog + 'review',
      { itemId, digest, decision: 'approved', expectedRevision: 1, requestId: kind + '-review' },
      'reviewer',
    )
    assert.equal(
      (await choices()).some((item) => item.kind === kind),
      false,
    )
    const { localId } = await store(catalog + 'accept', {
      itemId,
      digest,
      expectedRevision: 2,
      requestId: kind + '-accept',
    })
    const option = (await choices()).find((item) => item.kind === kind)
    assert.deepEqual(option, {
      id: localId,
      kind,
      mode,
      version: 1,
      title: kind === 'soul' ? '复核员' : '核对',
    })
    return { itemId, pin: { id: localId, version: 1 } }
  }
  const role = await offer('soul', 'auditor', 'shared')
  const skill = await offer('skill', 'stock', 'reference')
  assert.deepEqual((await f.ok(agents + 'options', { agentId: 'outside' })).received, [])
  const config = { soul: role.pin, skills: [skill.pin] }
  const saved = await store('/api/action', { ...saveDraft, config })
  assert.equal(saved.revision, 1)
  const editor = await store(agents + 'draft', { agentId, draftId: 'first' })
  assert.deepEqual(editor.config, config)
  assert.doesNotMatch(JSON.stringify(editor), /私有角色指令|内部台账/)
  await f.ok(catalog + 'withdraw', { requestId: 'withdraw', itemId: skill.itemId, expectedRevision: 2 })
  assert.deepEqual(
    (await choices()).map((item) => item.id),
    [role.pin.id],
  )
  await f.reject(
    403,
    'FORBIDDEN',
    '/api/action',
    { ...saveDraft, requestId: 'edit', expectedRevision: 1, config },
    'admin',
    'store',
  )
})

test('T10 | a pending review survives refresh, two editor tabs cannot consume two reserved numbers', async (t) => {
  const { f } = await journey(t, { requireTests: false })
  await f.ok('/api/action', saveDraft)
  const selection = { agentId, draftId: 'first', expectedRevision: 1 }
  const send = (requestId) => f.call(agents + 'submit', { ...selection, requestId, reserve: true })
  const submissions = await Promise.all([send('left'), send('right')])
  const accepted = submissions.find((item) => item.status === 200)
  assert.equal(accepted.body.reservedVersion, 1)
  assert.deepEqual(
    submissions.find((item) => item !== accepted),
    { status: 409, body: { code: 'REVIEW_PENDING' } },
  )
  await f.start()
  const state = await f.ok(agents + 'readiness', selection)
  assert.deepEqual(state.review, accepted.body)
  const { reviewId, digest } = state.review
  await f.ok(agents + 'cancel', { reviewId, digest, requestId: 'withdraw', expectedRevision: 1 })
  assert.equal((await f.ok(agents + 'readiness', selection)).review, undefined)
  assert.equal((await send('again')).body.reservedVersion, 2)
})

test('T26 | a default switch leaves the named pilot intact, stale previews and changed bases need a new choice', async (t) => {
  const { f } = await journey(t, { requireTests: false, capabilities: ['jobs'] })
  const create = async (draftId) =>
    route(f, (await publish(f, await candidate(f, { draftId, skip: true }))).version)
  const [baseline, trial, next] = [await create('baseline'), await create('trial'), await create('another')]
  const path = '/api/v1/deployments/'
  const pick = (who) => f.ok(agents + 'resolveRoute', { agentId }, who)
  await f.ok(path + 'setDefault', { requestId: 'base', basisId: baseline.basisId, expectedRevision: 0 })
  const old = await pick('admin')
  const expiresMs = Date.now() + 120000
  await f.ok(path + 'pilot', {
    basisId: trial.basisId,
    requestId: 'pilot',
    expectedRevision: 0,
    members: ['reader'],
    expiresMs,
  })
  const offered = await pick('reader')
  await f.ok(path + 'setDefault', { requestId: 'new', basisId: next.basisId, expectedRevision: 1 })
  await f.start()
  assert.equal((await pick('reader')).version, trial.version)
  assert.equal((await pick('admin')).version, next.version)
  assert.deepEqual(offered.choice, { kind: 'pilot', revision: 1, expiresMs })
  assert.deepEqual((await pick('admin')).choice, { kind: 'default', revision: 2 })
  const submit = (selection) => ({
    agentId,
    basisId: selection.basisId,
    selection,
    submissionId: 'new-room',
    text: '回读库存',
  })
  await f.reject(409, 'ROUTE_CHANGED', '/api/jobs', submit(old))
  const turn = await f.ok('/api/jobs', submit(offered), 'reader')
  assert.equal(turn.selection.version, trial.version)
  assert.deepEqual(turn.selection.choice, offered.choice)
  await f.ok(
    '/api/v1/jobs/cancel',
    { requestId: 'stop', jobId: turn.jobId, expectedRevision: turn.revision },
    'reader',
  )
  // The same fields with a replacement revision cannot renew the old proof.
  await f.ok('/api/v1/bindings/narrow', {
    requestId: 'again',
    basisId: baseline.basisId,
    expectedRevision: baseline.revision,
    fields: ['text'],
  })
  await f.reject(409, 'NO_ROUTE', agents + 'resolveRoute', { agentId }, 'reader')
  assert.equal((await pick('admin')).version, next.version)
  await f.reject(
    409,
    'ROUTE_CHANGED',
    '/api/jobs',
    { sessionId: turn.sessionId, submissionId: 'ask', expectedRound: 1, text: '追问' },
    'reader',
  )
  const state = (await f.ok(path + 'list')).items.find((item) => item.basisId === trial.basisId)
  assert.equal(state.pilotPaused, true)
  assert.equal(state.pilot, undefined)
  assert.equal(
    (await f.ok(agents + 'resolveRoute', { agentId, basisId: trial.basisId }, 'reader')).choice,
    undefined,
  )
  await f.ok('/api/v1/bindings/narrow', {
    requestId: 'again-next',
    basisId: next.basisId,
    expectedRevision: next.revision,
    fields: ['text'],
  })
  await f.reject(409, 'NO_ROUTE', agents + 'resolveRoute', { agentId })
  assert.equal(
    (await f.ok(path + 'list')).items.find((item) => item.basisId === next.basisId).default,
    undefined,
  )
})

test('T11 | narrowing at the source never restores a recipient opt-out or changes a different grant', async (t) => {
  const { f } = await journey(t, {
    capabilities: ['jobs'],
    requireTests: false,
    setup(f) {
      allow(f, 'admin', 'grants', 'restrict')
    },
  })
  const { version } = await publish(f, await candidate(f, { skip: true }))
  const shared = { target: 'store', fields: ['text', 'tools', 'files'] }
  const first = await route(f, version, shared)
  const other = await route(f, version, { ...shared, key: 'untouched' })
  const toStore = (path, input) => f.ok('/api/v1/' + path, input, 'admin', 'store')
  const { revision } = await toStore('bindings/narrow', {
    basisId: first.basisId,
    expectedRevision: first.revision,
    fields: ['tools', 'text'],
    requestId: 'recipient',
  })
  const get = async () => (await f.ok(agents + 'available', {}, 'reader', 'store')).items
  const offer = (await get()).find((row) => row.basisId === first.basisId)
  const change = {
    requestId: 'trim-tools',
    basisId: first.basisId,
    expectedRevision: revision,
    fields: ['files', 'text'],
  }
  const path = '/api/v1/grants/restrict'
  await f.reject(403, 'FORBIDDEN', path, change, 'admin', 'store')
  const preview = await f.ok('/api/v1/grants/impact', { basisId: first.basisId })
  assert.deepEqual(preview.fields, ['files', 'text', 'tools'])
  const result = await f.ok(path, change)
  assert.deepEqual(result.fields, ['files', 'text'])
  assert.deepEqual(await f.ok(path, change), result)
  await f.start()
  const options = await get()
  assert.deepEqual(options.find((row) => row.basisId === first.basisId).fields, ['text'])
  assert.deepEqual(options.find((row) => row.basisId === other.basisId).fields, ['files', 'text', 'tools'])
  await f.reject(
    409,
    'ROUTE_CHANGED',
    '/api/jobs',
    { agentId, basisId: first.basisId, selection: offer, submissionId: 'old', text: '查库存' },
    'reader',
    'store',
  )
  await f.reject(403, 'FORBIDDEN', path, {
    ...change,
    requestId: 'expand',
    expectedRevision: result.revision,
    fields: shared.fields,
  })
  await f.reject(409, 'REVISION_CONFLICT', path, { ...change, requestId: 'stale', fields: ['text'] })
  await f.reject(
    403,
    'FORBIDDEN',
    '/api/v1/bindings/narrow',
    {
      requestId: 'take-back',
      basisId: first.basisId,
      expectedRevision: result.revision,
      fields: ['text', 'files'],
    },
    'admin',
    'store',
  )
})
