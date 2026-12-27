import test from 'node:test'
import assert from 'node:assert/strict'
import { allow, baseConfig, journey, readyRelease } from './db03-journey.mjs'
import { modelDraft, modelsPath, probe } from './db03-model-helper.mjs'
import { runNode } from './db03-runtime-helper.mjs'

const route = '/api/v1/intakes/'
const cases = 'create upload check confirm list'
async function setup(t, { wide = false, stream = false } = {}) {
  const { f, provider } = await journey(t, {
    capabilities: ['jobs', 'intake'],
    setup(f) {
      for (const actor of ['admin', 'reader']) allow(f, actor, 'intakes', cases)
    },
  })
  if (wide) {
    await f.ok(modelsPath + 'draft', {
      ...modelDraft,
      id: 'wide',
      requestId: 'wide-draft',
      contextLimit: 122880,
    })
    const target = { ...probe, id: 'wide', requestId: 'wide-probe' }
    const result = await f.ok(modelsPath + 'probe', target)
    await f.ok(modelsPath + 'publish', { ...target, requestId: 'wide-publish', runId: result.runId })
    await f.ok(modelsPath + 'enable', { ...target, requestId: 'wide-enable' })
  }
  const config = {
    ...baseConfig,
    ...(wide ? { model: { id: 'wide', version: 1 } } : {}),
    delivery: stream ? 'stream' : 'whole',
  }
  const { version, basisId } = await readyRelease(f, { fields: ['text', 'files'], config })
  const current = await f.ok(route + 'create', {
    requestId: 'new',
    expectedRevision: 0,
    agentId: 'clerk',
    version,
    basisId,
    text: '汇总本次13份原件',
  })
  async function upload(position, name, text) {
    const { fileId, digest } = await f.ok('/api/v1/jobs/upload', {
      requestId: 'doc-' + name.replaceAll('.', '-'),
      name,
      mediaType: 'text/plain',
      data: Buffer.from(text).toString('base64'),
    })
    return { position, fileId, digest }
  }
  return { f, provider, current, basisId, upload }
}

function excerpt(position) {
  const label = String(position).padStart(2, '0')
  return '[' + label + '] inventory-unique-' + label
}
function summary(batch, omit = 0) {
  return (batch === 1 ? Array.from({ length: 12 }, (_, i) => i + 1) : [13])
    .filter((n) => n !== omit)
    .map(excerpt)
    .join('\n')
}
function report(omit = 0) {
  return (
    Array.from({ length: 13 }, (_, i) => i + 1)
      .filter((n) => n !== omit)
      .map((n) => excerpt(n) + ' | 余量 ' + n)
      .join('\n') + '\n汇总 91'
  )
}
function action(read, operation, requestId = operation) {
  return {
    jobId: read.jobId,
    expectedRevision: read.revision,
    evidenceDigest: read.evidenceDigest,
    operation,
    requestId,
  }
}
async function processPart(f, provider, jobId, content) {
  const job = await f.ok('/api/v1/jobs/read', { jobId })
  assert.equal(job.state, 'queued')
  const execution = f.sql((db) =>
    db
      .prepare("SELECT execution_id FROM m_job_attempt WHERE tenant_id='north' AND job_id=? AND attempt_id=?")
      .get(jobId, job.attemptId),
  )
  provider.state.response = content
  assert.equal((await runNode(f, 'node', execution.execution_id)).state, 'done')
  if (content !== report())
    assert.equal(
      (await f.ok('/api/v1/jobs/read', { jobId })).answer,
      undefined,
      'cannot deliver an unverified report',
    )
  return f.ok(route + 'check', { jobId })
}
async function startReport(t, options) {
  const { f, provider, current, basisId, upload } = await setup(t, options)
  const { intakeId } = current
  let row = current
  for (const [start, end] of [
    [1, 12],
    [13, 13],
  ]) {
    const items = []
    for (let n = start; n <= end; n++) items.push(await upload(n, 'part-' + n + '.txt', excerpt(n).slice(5)))
    row = await f.ok(route + 'upload', {
      requestId: 'batch-' + start,
      expectedRevision: row.revision,
      intakeId,
      items,
    })
  }
  const { jobId } = await f.ok(route + 'confirm', {
    requestId: 'confirm',
    expectedRevision: row.revision,
    intakeId,
    manifestDigest: row.manifestDigest,
  })
  return { f, provider, jobId, basisId, intakeId }
}

test('F2 · a lost creation or upload receipt is looked up without creating another file or intake', async (t) => {
  const { f, current, upload } = await setup(t)
  const { intakeId } = current
  const source = await upload(1, 'first.txt', '一号明细')
  await f.start()
  assert.deepEqual(await f.ok(route + 'check', { creationRequestId: 'new' }), current)
  const query = { intakeId, uploadRequestId: 'doc-first-txt', digest: source.digest }
  const row = await f.ok(route + 'check', query)
  assert.equal(row.fileId, source.fileId)
  assert.equal(row.digest, source.digest)
  assert.equal(row.chunks, undefined)
  await f.reject(409, 'DELIVERY_UNKNOWN', route + 'check', { ...query, uploadRequestId: 'not-yet' })
  await f.reject(409, 'INTAKE_SOURCE_CHANGED', route + 'check', { ...query, digest: 'f'.repeat(64) })
  await f.reject(404, 'NOT_VISIBLE', route + 'check', query, 'reader')
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_file_asset').get().n),
    1,
  )
  assert.equal((await f.ok(route + 'list')).items.length, 1)
  assert.deepEqual(await f.ok(route + 'check', { intakeId }), current)
})

test('F1–F3 · twelve plus one, restart and double confirmation consume one exact manifest', async (t) => {
  const { f, provider, current } = await setup(t)
  const calls = provider.calls.length
  const { intakeId } = current
  const files = []
  for (let position = 1; position <= 13; position++) {
    const data = Buffer.from('inventory-unique-' + String(position).padStart(2, '0')).toString('base64')
    const { fileId, digest } = await f.ok('/api/v1/jobs/upload', {
      requestId: 'doc-' + position,
      name: '文档' + position + '.txt',
      mediaType: 'text/plain',
      data,
    })
    files.push({ fileId, digest, position })
  }
  const upload = { requestId: 'batch-1', intakeId, items: files.slice(0, 12), expectedRevision: 1 }
  await f.reject(400, 'INVALID_REQUEST', route + 'upload', { ...upload, items: files })
  await f.reject(400, 'INVALID_REQUEST', route + 'upload', {
    ...upload,
    items: [files[0], { ...files[0], position: 2 }],
  })
  await f.reject(409, 'INTAKE_SOURCE_CHANGED', route + 'upload', {
    ...upload,
    items: [{ ...files[0], digest: 'a'.repeat(64) }],
  })
  const first = await f.ok(route + 'upload', upload)
  assert.equal(first.count, 12)
  assert.deepEqual(first.missing, [13])
  assert.deepEqual(await f.ok(route + 'upload', upload), first)
  await f.reject(409, 'INTAKE_INCOMPLETE', route + 'confirm', {
    requestId: 'not-yet',
    expectedRevision: 2,
    intakeId,
    manifestDigest: first.manifestDigest,
  })
  await f.reject(404, 'NOT_VISIBLE', route + 'check', { intakeId }, 'reader')
  await f.start()
  const rows = (await f.ok(route + 'list', {})).items
  assert.equal(rows[0].count, 12)
  const next = { ...upload, requestId: 'batch-2', items: [files[12]] }
  await f.reject(409, 'REVISION_CONFLICT', route + 'upload', next)
  const full = await f.ok(route + 'upload', { ...next, expectedRevision: 2 })
  assert.deepEqual(full.missing, [])
  assert.equal(full.state, 'ready')
  assert.equal(provider.calls.length, calls)
  assert.equal((await f.ok('/api/v1/jobs/list', {})).items.length, 0)
  assert.equal((await f.ok('/api/v1/runtime/inspect', {})).resources.length, 0)
  const confirm = { intakeId, expectedRevision: 3, requestId: 'confirm', manifestDigest: full.manifestDigest }
  await f.reject(409, 'INTAKE_SOURCE_CHANGED', route + 'confirm', {
    ...confirm,
    manifestDigest: first.manifestDigest,
  })
  const [a, b] = await Promise.all([
    f.ok(route + 'confirm', confirm),
    f.ok(route + 'confirm', { ...confirm, requestId: 'second' }),
  ])
  assert.equal(a.jobId, b.jobId)
  assert.equal((await f.ok('/api/v1/jobs/list', {})).items.length, 1)
  const { jobId } = a
  const second = await processPart(f, provider, jobId, summary(1))
  assert.equal(second.phase, 'last')
  assert.equal(provider.calls.length, calls + 1)
  assert.doesNotMatch(JSON.stringify(provider.calls.at(-1).request), /inventory-unique-13/)
  const review = await processPart(f, provider, jobId, summary(2))
  assert.equal(review.phase, 'review')
  assert.equal(review.state, 'waiting')
  assert.deepEqual(review.missing, [])
  assert.equal(review.items.length, 13)
  for (const row of review.items) {
    assert.equal(row.fileId, files[row.position - 1].fileId)
    assert.equal(row.excerpt, excerpt(row.position).slice(5))
    assert.equal(row.batch, row.position === 13 ? 2 : 1)
  }
  assert.equal(provider.calls.length, calls + 2)
  assert.doesNotMatch(JSON.stringify(provider.calls.at(-1).request), /inventory-unique-01/)
  const sent = provider.calls
    .slice(calls)
    .map(({ request }) => request.messages.at(-1).content)
    .join('\n')
  for (const { position } of files) assert.equal(sent.split(excerpt(position).slice(5)).length, 2)
  await f.reject(409, 'INTAKE_INCOMPLETE', route + 'confirm', action(review, 'generate', 'too-early'))
  await f.reject(409, 'INTAKE_SOURCE_CHANGED', route + 'confirm', {
    ...action(review, 'approve', 'wrong'),
    evidenceDigest: 'a'.repeat(64),
  })
  await f.reject(404, 'NOT_VISIBLE', route + 'check', { jobId }, 'reader')
  const approve = action(review, 'approve')
  await f.ok(route + 'confirm', approve)
  await f.start()
  await f.ok(route + 'confirm', approve)
  const approved = await f.ok(route + 'check', { jobId })
  assert.equal(approved.phase, 'approved')
  assert.equal(approved.evidenceDigest, review.evidenceDigest)
  assert.equal(provider.calls.length, calls + 2)
  const generate = action(approved, 'generate')
  const [one, two] = await Promise.all([f.ok(route + 'confirm', generate), f.ok(route + 'confirm', generate)])
  assert.deepEqual(one, two)
  await f.reject(409, 'REVISION_CONFLICT', route + 'confirm', { ...generate, requestId: 'second-generate' })
  const ready = await processPart(f, provider, jobId, report())
  assert.equal(ready.phase, 'done')
  assert.equal(ready.state, 'succeeded')
  assert.equal(ready.intakeId, intakeId)
  for (const item of ready.items) {
    assert.equal(item.digest, files[item.position - 1].digest)
    assert.equal(item.batchRevision, item.batch + 1)
    assert.equal(item.result, excerpt(item.position) + ' | 余量 ' + item.position)
  }
  assert.equal((await f.ok('/api/v1/jobs/read', { jobId })).answer.text, report())
  assert.equal(provider.calls.length, calls + 3)
  const delivered = await f.ok(route + 'check', { intakeId })
  assert.equal(delivered.state, 'confirmed')
  assert.deepEqual(
    delivered.items.map(({ fileId, digest, position }) => ({ fileId, digest, position })),
    files,
  )
  const input = JSON.stringify(provider.calls.at(-1).request)
  for (const { position } of files)
    assert.equal(input.split('inventory-unique-' + String(position).padStart(2, '0')).length, 2)
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_file_use WHERE job_id=?').get(a.jobId)).n,
    13,
  )
  assert.equal(f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_intake_confirmation').get()).n, 1)
  f.sql(
    (db) =>
      db
        .prepare("UPDATE m_file_asset SET digest=? WHERE tenant_id='north' AND file_id=?")
        .run('2'.repeat(64), files[6].fileId),
    false,
  )
  for (const op of ['read', 'answer', 'events'])
    await f.reject(404, 'NOT_VISIBLE', '/api/v1/jobs/' + op, {
      jobId,
      ...(op === 'events' ? { after_seq: 0 } : {}),
    })
  await f.reject(404, 'NOT_VISIBLE', '/api/v1/jobs/download', { jobId, fileId: files[0].fileId })
  await f.reject(404, 'NOT_VISIBLE', route + 'check', { jobId })
})

test('F3 · a missing source or incomplete report blocks delivery, repairs only that batch and requires new confirmation', async (t) => {
  const { f, provider, jobId } = await startReport(t, { stream: true })
  const before = provider.calls.length
  const read = () => f.ok('/api/v1/jobs/read', { jobId })
  await processPart(f, provider, jobId, summary(1).replace(excerpt(7), excerpt(6)))
  let review = await processPart(f, provider, jobId, summary(2))
  assert.deepEqual(review.missing, [6, 7])
  assert.equal(review.items[6].excerpt, undefined)
  assert.equal(review.state, 'waiting')
  await f.reject(409, 'INTAKE_INCOMPLETE', route + 'confirm', action(review, 'approve', 'incomplete'))
  await f.ok(route + 'confirm', action(review, 'rebuild', 'retry1'))
  review = await processPart(f, provider, jobId, summary(1).replace(excerpt(7), '[07] 来自错误原件'))
  assert.deepEqual(review.missing, [7])
  await f.ok(route + 'confirm', action(review, 'rebuild', 'retry2'))
  review = await processPart(f, provider, jobId, summary(1))
  assert.deepEqual(review.missing, [])
  assert.equal(provider.calls.length, before + 4)
  await f.ok(route + 'confirm', action(review, 'approve'))
  await f.ok(route + 'confirm', action(await f.ok(route + 'check', { jobId }), 'generate'))
  const partial = await processPart(f, provider, jobId, report(7))
  assert.equal(partial.phase, 'incomplete')
  assert.deepEqual(partial.missing, [7])
  assert.ok(partial.items.every((item) => item.result === undefined))
  assert.equal((await read()).answer, undefined)
  assert.equal((await f.ok('/api/v1/jobs/events', { jobId, after_seq: 0 })).answer, undefined)
  assert.ok(provider.calls.slice(before).every(({ request }) => !request.stream))
  await f.start()
  assert.deepEqual(await f.ok(route + 'check', { jobId }), partial)
  await f.reject(409, 'INTAKE_INCOMPLETE', route + 'confirm', action(partial, 'generate', 'again'))
  await f.ok(route + 'confirm', action(partial, 'rebuild', 'repair'))
  const fixed = await processPart(f, provider, jobId, summary(1))
  assert.equal(fixed.phase, 'review')
  assert.notEqual(fixed.evidenceDigest, review.evidenceDigest)
  await f.reject(409, 'INTAKE_INCOMPLETE', route + 'confirm', action(fixed, 'generate', 'unchanged'))
  await f.ok(route + 'confirm', action(fixed, 'approve', 'approve-2'))
  await f.ok(route + 'confirm', action(await f.ok(route + 'check', { jobId }), 'generate', 'generate-2'))
  await processPart(f, provider, jobId, report())
  assert.equal((await read()).answer.text, report())
  assert.equal(provider.calls.length, before + 7)
  assert.equal((await f.ok('/api/v1/jobs/list')).items.length, 1)
})

test('F3 · cancellation while verifying sources closes only the original wait and never starts a report', async (t) => {
  const { f, provider, jobId } = await startReport(t)
  await processPart(f, provider, jobId, summary(1))
  const review = await processPart(f, provider, jobId, summary(2))
  const before = provider.calls.length
  await f.ok('/api/v1/jobs/cancel', { jobId, expectedRevision: review.revision, requestId: 'cancel' })
  await f.reject(409, 'REVISION_CONFLICT', route + 'confirm', action(review, 'approve'))
  assert.equal((await f.ok('/api/v1/jobs/read', { jobId })).state, 'cancelled')
  assert.equal(provider.calls.length, before)
})

test('F2 · no file authority after the route is withdrawn', async (t) => {
  const { f, current, basisId } = await setup(t)
  const { intakeId } = current
  const basis = f.sql((db) => db.prepare('SELECT * FROM m_asset_access WHERE basis_id=?').get(basisId))
  await f.ok('/api/v1/grants/revoke', { requestId: 'stop', basisId, expectedRevision: basis.revision })
  await f.reject(409, 'NO_ROUTE', route + 'check', { intakeId })
  assert.equal(f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_job').get()).n, 0)
})

test('F2 · expiration before the final upload leaves the first batch untouched and never submits', async (t) => {
  const { f, current, upload, provider } = await setup(t)
  const { intakeId } = current
  const calls = provider.calls.length
  const items = []
  for (let n = 1; n <= 12; n++) items.push(await upload(n, 'store' + n + '.txt', excerpt(n)))
  const partial = await f.ok(route + 'upload', { requestId: 'first', intakeId, expectedRevision: 1, items })
  const last = { intakeId, requestId: 'last', expectedRevision: partial.revision }
  await f.reject(409, 'REVISION_CONFLICT', route + 'upload', {
    ...last,
    items: [{ ...items[11], position: 13 }],
  })
  assert.deepEqual(await f.ok(route + 'check', { intakeId }), partial)
  f.sql(
    (db) =>
      db
        .prepare("UPDATE m_intake SET expires_ms=? WHERE tenant_id='north' AND intake_id=?")
        .run(Date.now() - 1, intakeId),
    false,
  )
  await f.reject(409, 'INTAKE_EXPIRED', route + 'upload', {
    ...last,
    items: [await upload(13, 'last.txt', 'last')],
  })
  await f.reject(409, 'INTAKE_EXPIRED', route + 'confirm', {
    ...last,
    manifestDigest: partial.manifestDigest,
  })
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_intake_line').get().n),
    12,
  )
  assert.equal((await f.ok('/api/v1/jobs/list')).items.length, 0)
  assert.equal(provider.calls.length, calls)
})

test('F3 · revoking the original grant after approval blocks both generation and replay of the approval', async (t) => {
  const { f, provider, jobId, basisId } = await startReport(t)
  await processPart(f, provider, jobId, summary(1))
  const review = await processPart(f, provider, jobId, summary(2))
  const approve = action(review, 'approve')
  await f.ok(route + 'confirm', approve)
  const approved = await f.ok(route + 'check', { jobId })
  const calls = provider.calls.length
  const basis = f.sql((db) => db.prepare('SELECT revision FROM m_asset_access WHERE basis_id=?').get(basisId))
  await f.ok('/api/v1/grants/revoke', { requestId: 'stop', basisId, expectedRevision: basis.revision })
  await f.reject(404, 'NOT_VISIBLE', route + 'confirm', action(approved, 'generate'))
  await f.reject(404, 'NOT_VISIBLE', route + 'confirm', approve)
  await f.reject(404, 'NOT_VISIBLE', route + 'check', { jobId })
  assert.equal(provider.calls.length, calls)
})

test('T28 · an unreadable or oversized batch never leaves a ready manifest that cannot be submitted', async (t) => {
  const { f, current, provider, upload } = await setup(t, { wide: true })
  const calls = provider.calls.length
  const { intakeId } = current
  const part = (position, count) => String(position).padStart(count, 'x')
  const first = []
  for (let n = 1; n <= 12; n++) first.push(await upload(n, 'source-' + n + '.txt', part(n, 9500)))
  const tooLarge = await upload(13, 'large.txt', part(13, 10000))
  const unreadable = await upload(13, 'blank.txt', '    ')
  const start = { intakeId, expectedRevision: 1, requestId: 'first' }
  await f.reject(422, 'TEXT_REQUIRED', route + 'upload', { ...start, items: [first[0], unreadable] })
  const oversized = await upload(12, 'limit.txt', part(12, 16000))
  await f.reject(422, 'CONTEXT_LIMIT', route + 'upload', {
    ...start,
    items: [...first.slice(0, 11), oversized],
  })
  assert.deepEqual(await f.ok(route + 'check', { intakeId }), current)
  const partial = await f.ok(route + 'upload', { ...start, items: first })
  const remaining =
    120000 - first.reduce((sum, { position }) => sum + 9500 + ('source-' + position + '.txt').length + 3, 0)
  assert.equal(partial.contextRemaining, remaining)
  const last = { intakeId, expectedRevision: 2, requestId: 'last' }
  await f.reject(422, 'CONTEXT_LIMIT', route + 'upload', { ...last, items: [tooLarge] })
  await f.reject(422, 'TEXT_REQUIRED', route + 'upload', { ...last, items: [unreadable] })
  await f.start()
  assert.deepEqual(await f.ok(route + 'check', { intakeId }), partial)
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_intake_line').get().n),
    12,
  )
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_job').get().n),
    0,
  )
  assert.equal((await f.ok('/api/v1/runtime/inspect')).resources.length, 0)
  assert.equal(provider.calls.length, calls)
  const exact = await upload(13, 'last.txt', part(13, remaining - 3 - 'last.txt'.length))
  const ready = await f.ok(route + 'upload', { ...last, items: [exact] })
  assert.equal(ready.contextRemaining, 0)
  assert.equal(ready.state, 'ready')
  const accepted = await f.ok(route + 'confirm', {
    intakeId,
    requestId: 'confirm',
    expectedRevision: 3,
    manifestDigest: ready.manifestDigest,
  })
  assert.equal(accepted.state, 'confirmed')
  assert.equal(accepted.count, 13)
  assert.equal((await runNode(f, 'node', accepted.jobId)).state, 'done')
  assert.equal(provider.calls.length, calls + 1)
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_job').get().n),
    1,
  )
})

test('T28 · reserve the published model’s UTF-8 input capacity before accepting each batch', async (t) => {
  const { f, current, provider, upload } = await setup(t)
  const calls = provider.calls.length
  const { intakeId, agentId, basisId, version } = current
  const limit = modelDraft.contextLimit - modelDraft.maxOutput
  await f.reject(422, 'CONTEXT_LIMIT', route + 'create', {
    requestId: 'long-text',
    expectedRevision: 0,
    agentId,
    basisId,
    version,
    text: '字'.repeat(3000),
  })
  assert.equal((await f.ok(route + 'list', {})).items.length, 1)
  assert.equal(current.contextRemaining, 120000)
  const fixed = baseConfig.prompt + '\n\n汇总本次13份原件'
  assert.ok(current.modelRemainingBytes < limit - Buffer.byteLength(fixed))
  const first = []
  for (let n = 1; n <= 12; n++) first.push(await upload(n, 'file' + n + '.txt', '原文' + n))
  const initial = { requestId: 'first', intakeId, expectedRevision: 1 }
  const tooTight = await upload(1, 'a.md', 'x'.repeat(current.modelRemainingBytes - 7 - 12 * 8 + 1))
  await f.reject(422, 'CONTEXT_LIMIT', route + 'upload', { ...initial, items: [tooTight] })
  const partial = await f.ok(route + 'upload', { ...initial, items: first })
  const last = { requestId: 'last', intakeId, expectedRevision: 2 }
  const wide = await upload(13, 'wide.txt', '汉'.repeat(3000))
  await f.reject(422, 'CONTEXT_LIMIT', route + 'upload', { ...last, items: [wide] })
  assert.deepEqual(await f.ok(route + 'check', { intakeId }), partial)
  const name = 'last.txt'
  const exact = await upload(
    13,
    name,
    '汉' + 'x'.repeat(partial.modelRemainingBytes - Buffer.byteLength(name) - 3 - 3),
  )
  const ready = await f.ok(route + 'upload', { ...last, items: [exact] })
  assert.equal(ready.modelRemainingBytes, 0)
  assert.equal(ready.state, 'ready')
  assert.equal(provider.calls.length, calls)
  assert.equal((await f.ok('/api/v1/jobs/list', {})).items.length, 0)
  const accepted = await f.ok(route + 'confirm', {
    intakeId,
    requestId: 'confirm',
    expectedRevision: 3,
    manifestDigest: ready.manifestDigest,
  })
  await processPart(f, provider, accepted.jobId, summary(1))
  await processPart(f, provider, accepted.jobId, summary(2))
  const [one, two] = provider.calls.slice(calls).map((call) => call.request.messages.at(-1).content)
  const intro = one.slice(0, one.indexOf('\n\n[01] file1.txt\n'))
  assert.ok(intro.startsWith(fixed) && intro.length > fixed.length)
  assert.ok(two.startsWith(intro + '\n\n[13] last.txt\n汉'))
  assert.ok(Buffer.byteLength(one) <= limit && Buffer.byteLength(two) <= limit)
  assert.equal(Buffer.byteLength(one) + Buffer.byteLength(two) - Buffer.byteLength(intro), limit)
})
