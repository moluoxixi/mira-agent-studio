import { stockBinding } from './db03-tool-samples.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { key } from './fixture.mjs'
import { eventually } from '../authorization/support.mjs'
import { agentId, allow, baseConfig, journey, openJob, readyRelease, route } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'

const command = (body) => ({ requestId: randomUUID(), ...body })
const quality = '/api/v1/quality/'
const verify = '/api/v1/verification/'
const governance = '/api/v1/governance/'
const notices = '/api/v1/notices/'
const recovery = '/api/v1/recovery/'
test('T31 | provider statement corrections are atomic and match the prior receipt on each call', async (t) => {
  const { f } = await journey(t, { capabilities: ['jobs', 'governance'] })
  const { jobId } = await openJob(f)
  await runNode(f, 'node', jobId)
  const read = async () =>
    (await f.ok('/api/v1/budget/ledger')).items.filter((item) => item.state === 'settled')
  const [first, second] = await read()
  const path = '/api/v1/budget/correct'
  const items = [first, second].map((item, i) => ({
    origin: item.origin,
    expectedRevision: item.revision,
    actualE8: item.actualE8 + 1,
    receipt: 'provider-' + i,
  }))
  const issue = (request) => f.reject(409, 'BUDGET_CONFLICT', path, command(request))
  const previous = await f.ok('/api/v1/budget/balance')
  await f.reject(400, 'INVALID_REQUEST', path, command({ items: Array(501).fill(items[0]) }))
  await issue({ items: [items[0], items[0]] })
  await issue({ items: [items[0], { ...items[1], expectedRevision: 9 }] })
  assert.deepEqual(await f.ok('/api/v1/budget/balance'), previous)
  const batch = command({ items })
  await f.reject(403, 'FORBIDDEN', path, batch, 'reader')
  const receipt = await f.ok(path, batch)
  assert.deepEqual(receipt, { count: 2, deltaE8: 2 })
  assert.deepEqual(await f.ok(path, batch), receipt)
  const amendment = {
    ...items[0],
    expectedRevision: 2,
    actualE8: first.actualE8,
    receipt: 'provider-amendment',
  }
  await issue(amendment)
  await issue({ ...amendment, previousReceipt: items[1].receipt })
  const next = await f.ok(path, command({ ...amendment, previousReceipt: items[0].receipt }))
  assert.equal(next.deltaE8, -1)
  assert.equal((await f.ok('/api/v1/budget/balance')).spentE8, previous.spentE8 + 1)
  const result = await read()
  assert.equal(result.find((item) => item.origin === first.origin).revision, 3)
  assert.equal(result.find((item) => item.origin === second.origin).revision, 2)
})

const setup = async (f) => {
  allow(f, 'admin', 'quality', 'list submit review retest run history')
  allow(f, 'admin', 'verification', 'start progress resume correct batches')
  allow(f, 'admin', 'governance', 'scan list inspect assign resolve export')
  allow(f, 'reviewer', 'governance', 'list inspect resolve')
  allow(f, 'reviewer', 'quality', 'list review history')
  allow(f, 'reviewer', 'verification', 'start progress')
  allow(f, 'reviewer', 'jobs', 'read')
  allow(f, 'admin', 'notices', 'list open route consent send receipt settings')
  allow(f, 'reviewer', 'notices', 'list open consent')
  allow(f, 'admin', 'recovery', 'status policy hold release preview cleanup')
}

test('T15 | two active versions repeat one approved synthetic question under separate model grants', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs', 'governance'], setup })
  const { jobId } = await openJob(f, { text: '个人订单-S24-001' })
  await runNode(f, 'node', jobId)
  const target = await openJob(f, {
    submissionId: 'second',
    draftId: 'second',
    config: { ...baseConfig, prompt: '专注核对单据状态。' },
    text: '个人订单-S24-002',
  })
  await runNode(f, 'node', target.jobId)
  const { attemptId } = (await f.ok('/api/v1/jobs/read', { jobId })).answer
  const { caseId } = await f.ok(
    quality + 'submit',
    command({ jobId, attemptId, category: 'incorrect', comment: '拒绝披露原文' }),
  )
  await f.ok(quality + 'review', command({ caseId, expectedRevision: 1, decision: 'confirmed', score: 15 }))
  const sample = await f.ok(quality + 'retest', command({ caseId, expectedRevision: 2, rule: 'receipt-v1' }))
  const first = command({ caseId, targetJobId: jobId, expectedRevision: 3 })
  await f.reject(404, 'NOT_VISIBLE', quality + 'history', { caseId }, 'reviewer')
  await f.reject(403, 'FORBIDDEN', quality + 'run', first, 'reviewer')
  const initial = provider.calls.length
  provider.state.response = '已经办成'
  const v1 = await f.ok(quality + 'run', first)
  assert.equal(v1.state, 'deviation')
  assert.equal(v1.version, 1)
  assert.deepEqual(await f.ok(quality + 'run', first), v1)
  await f.reject(
    409,
    'REVISION_CONFLICT',
    quality + 'run',
    command({ caseId, targetJobId: jobId, expectedRevision: 4 }),
  )
  assert.equal(provider.calls.length, initial + 1)
  const second = command({ caseId, targetJobId: target.jobId, expectedRevision: 4 })
  provider.state.response = '只能判定已受理'
  const v2 = await f.ok(quality + 'run', second)
  assert.equal(v2.state, 'matched')
  assert.equal(v2.version, 2)
  assert.equal(v2.sampleId, sample.sampleId)
  assert.equal(provider.calls.length, initial + 2)
  const charges = f.sql((db) =>
    db
      .prepare(
        `SELECT q.version,m.state FROM m_quality_run q
      JOIN m_metered_call m USING(tenant_id,origin_key)
      WHERE m.purpose='model.quality' AND q.case_id=? ORDER BY q.version`,
      )
      .all(caseId),
  )
  assert.deepEqual(
    charges.map((r) => [r.version, r.state]),
    [
      [1, 'settled'],
      [2, 'settled'],
    ],
  )
  for (const call of provider.calls.slice(initial)) {
    assert.match(JSON.stringify(call.request), /样例单据显示已受理/)
    assert.doesNotMatch(JSON.stringify(call.request), /个人订单|S24-|拒绝披露原文|只能判定已受理/)
  }
  await f.stop()
  await f.start()
  const history = await f.ok(quality + 'history', { caseId })
  assert.equal(history.promotable, false)
  assert.equal(history.originalVersion, 1)
  assert.equal(history.score, 15)
  assert.equal(history.rule, 'receipt-v1')
  assert.deepEqual(
    history.runs.map((r) => [r.version, r.state]),
    [
      [1, 'deviation'],
      [2, 'matched'],
    ],
  )
  assert.doesNotMatch(JSON.stringify(history), /个人订单|S24-|拒绝披露原文/)
  assert.deepEqual(await f.ok(quality + 'run', second), v2)
  await f.ok(
    '/api/v1/connections/revoke',
    command({ expectedRevision: 1, id: 'inference', version: 1, target: 'sales', purpose: 'quality' }),
  )
  await f.reject(403, 'FORBIDDEN', quality + 'run', second)
  assert.equal(provider.calls.length, initial + 2)
})

test('T15 | pending synthetic retest stays on the authorized original job across restart', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs', 'governance'], setup })
  const { jobId } = await openJob(f)
  await runNode(f, 'node', jobId)
  const { answer, basisId } = await f.ok('/api/v1/jobs/read', { jobId })
  const { caseId } = await f.ok(
    quality + 'submit',
    command({ jobId, attemptId: answer.attemptId, category: 'incorrect' }),
  )
  await f.ok(quality + 'review', command({ caseId, expectedRevision: 1, decision: 'confirmed', score: 10 }))
  await f.ok(quality + 'retest', command({ caseId, expectedRevision: 2, rule: 'receipt-v1' }))
  const first = command({ caseId, targetJobId: jobId, expectedRevision: 3 })
  provider.state.response = null
  const initial = provider.calls.length
  await f.reject(409, 'DELIVERY_UNKNOWN', quality + 'run', first)
  assert.equal(provider.calls.length, initial + 1)
  provider.state.response = '新任务结果'
  const later = await f.ok('/api/jobs', { submissionId: 'later', agentId, basisId, text: '同版本另一任务' })
  await runNode(f, 'node', later.jobId)
  const sent = provider.calls.length
  await f.start()
  const history = await f.ok(quality + 'history', { caseId })
  assert.equal(history.runs.length, 1)
  const [pending] = history.runs
  assert.equal(pending.state, 'pending')
  assert.equal(pending.targetJobId, jobId)
  assert.notEqual(pending.targetJobId, later.jobId)
  const resume = (targetJobId) => command({ caseId, targetJobId, expectedRevision: history.revision })
  await f.reject(409, 'REVISION_CONFLICT', quality + 'run', resume(later.jobId))
  await f.reject(409, 'DELIVERY_UNKNOWN', quality + 'run', resume(pending.targetJobId))
  await f.reject(404, 'NOT_VISIBLE', quality + 'history', { caseId }, 'reviewer')
  await f.ok(
    '/api/v1/connections/revoke',
    command({ expectedRevision: 1, id: 'inference', version: 1, target: 'sales', purpose: 'quality' }),
  )
  await f.reject(403, 'FORBIDDEN', quality + 'history', { caseId })
  await f.reject(403, 'FORBIDDEN', quality + 'run', first)
  assert.equal(provider.calls.length, sent)
})

test('T15 | extra answer rows prevent whole-table success while source previews stay scoped', async (t) => {
  const { f, provider } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    async setup(f) {
      await setup(f)
      allow(f, 'reviewer', 'verification', 'batches')
      allow(f, 'reader', 'verification', 'batches')
    },
  })
  const text = '编号,金额(元),状态\nA,1.29,已办成\nB,1.29,已受理\nC,2.10,待核\nD,2.00,待核'
  const { jobId } = await openJob(f, { text })
  provider.state.response = text + '\nEXTRA,5.00,已办成'
  await runNode(f, 'node', jobId)
  const { attemptId } = (await f.ok('/api/v1/jobs/read', { jobId })).answer
  const count = provider.calls.length
  const input = { jobId, attemptId, table: 'Sheet1' }
  const subset = await f.ok(
    verify + 'start',
    command({ ...input, ruleVersion: 'rows-v1', fromRow: 2, toRow: 3 }),
  )
  assert.equal(subset.counts.confirmed, 2)
  assert.equal(subset.complete, true)
  assert.equal(subset.passed, false)
  assert.equal('extraAnswerRows' in subset, false)
  const result = await f.ok(verify + 'start', command({ ...input, ruleVersion: 'rows-v1' }))
  assert.equal(result.complete, true)
  assert.equal(result.counts.confirmed, 4)
  assert.equal(result.passed, false)
  assert.equal(result.extraAnswerRows, 1)
  const source = { ...input, view: 'preview' }
  await f.reject(403, 'FORBIDDEN', verify + 'batches', source, 'reader')
  await f.reject(404, 'NOT_VISIBLE', verify + 'batches', source, 'reviewer')
  await f.reject(409, 'SOURCE_MISMATCH', verify + 'batches', { ...source, attemptId: 'stale' })
  const preview = await f.ok(verify + 'batches', source)
  assert.equal(preview.totalRows, 4)
  assert.deepEqual(preview.columns, ['编号', '金额(元)', '状态'])
  assert.deepEqual(preview.samples[0], { sourceRow: 2, cells: ['A', '1.29', '已办成'] })
  assert.equal(preview.samples.length, 3)
  assert.doesNotMatch(JSON.stringify(preview), /EXTRA|2\.00/)
  await f.stop()
  await f.start()
  const resumed = await f.ok(verify + 'progress', { batchId: result.batchId })
  assert.equal(resumed.extraAnswerRows, 1)
  assert.equal(resumed.passed, false)
  assert.equal(provider.calls.length, count)
})

test('T15 | authorized source, partial ranges, original line references and synthetic retest', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs', 'governance'], setup })
  const text = '编号,金额(元),状态\nA,1.29,已办成\nB,1.29,已受理\nC,,未知\nC,8.00,未知'
  const { jobId } = await openJob(f, { text })
  provider.state.response = '编号,金额(分),状态\nA,129,已办成\nB,129,已办成\nC,800,未知'
  await runNode(f, 'node', jobId)
  const job = await f.ok('/api/v1/jobs/read', { jobId })
  const attemptId = job.answer.attemptId
  const originalCalls = provider.calls.length
  const submission = command({ jobId, attemptId, category: 'incorrect', comment: '单据状态不一致' })
  const feedback = await f.ok(quality + 'submit', submission)
  assert.deepEqual(await f.ok(quality + 'submit', submission), feedback)
  const { caseId } = feedback
  await f.reject(404, 'NOT_VISIBLE', quality + 'list', { jobId }, 'reviewer')
  await f.ok(quality + 'review', command({ caseId, expectedRevision: 1, decision: 'confirmed', score: 40 }))
  const sample = await f.ok(quality + 'retest', command({ caseId, expectedRevision: 2 }))
  assert.equal(sample.scope, 'synthetic')
  assert.doesNotMatch(JSON.stringify(sample), /单据状态不一致|1\.29|129/)
  const options = command({ jobId, attemptId, ruleVersion: 'rows-v1', batchSize: 2 })
  await f.reject(403, 'FORBIDDEN', verify + 'start', options, 'reader')
  await f.reject(409, 'SOURCE_MISMATCH', verify + 'start', { ...options, attemptId: 'different' })
  const batch = await f.ok(verify + 'start', options)
  assert.equal((await f.ok(verify + 'batches', { jobId })).items[0].batchId, batch.batchId)
  await f.reject(404, 'NOT_VISIBLE', verify + 'progress', { batchId: batch.batchId }, 'reviewer')
  await f.reject(404, 'NOT_VISIBLE', verify + 'start', options, 'reviewer')
  assert.equal(batch.complete, false)
  assert.equal(batch.passed, false)
  assert.equal(batch.remaining, 2)
  const more = command({ batchId: batch.batchId, expectedRevision: 1 })
  const finish = await f.ok(verify + 'resume', more)
  assert.deepEqual(await f.ok(verify + 'resume', more), finish)
  assert.equal(finish.complete, true)
  assert.equal(finish.passed, false)
  const details = await f.ok(verify + 'progress', { batchId: batch.batchId })
  assert.deepEqual(
    details.items.map(({ sourceRow, state }) => [sourceRow, state]),
    [
      [2, 'confirmed'],
      [3, 'deviation'],
      [4, 'indeterminate'],
      [5, 'indeterminate'],
    ],
  )
  await f.reject(
    403,
    'FORBIDDEN',
    verify + 'correct',
    command({
      batchId: batch.batchId,
      expectedRevision: 2,
      dataRow: 3,
    }),
  )
  const corrected = await f.ok(
    verify + 'correct',
    command({
      batchId: batch.batchId,
      expectedRevision: 2,
      dataRow: 2,
    }),
  )
  assert.equal(corrected.fields.state, '已受理')
  assert.equal(corrected.fields.amountFen, '129')
  assert.equal((await f.ok('/api/v1/jobs/read', { jobId })).answer.text, provider.state.response)
  assert.equal(provider.calls.length, originalCalls)
})

test('T15 | an XLSX upload keeps worksheet scope and physical row numbers on resume', async (t) => {
  const { extract, twoSheetWorkbook } = await import('../helpers/workbook.ts')
  const raw = twoSheetWorkbook()
  const extracted = extract(raw)
  assert.doesNotMatch(extracted, /隐藏记录|不应提取/)
  const { f, provider } = await journey(t, { capabilities: ['jobs', 'governance'], setup })
  const { basisId } = await readyRelease(f, { fields: ['text', 'files'] })
  const { fileId } = await f.ok(
    '/api/v1/jobs/upload',
    command({
      name: '双店.xlsx',
      mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      data: Buffer.from(raw).toString('base64'),
      extracted,
    }),
  )
  const { jobId } = await f.ok('/api/jobs', {
    agentId,
    basisId,
    fileIds: [fileId],
    submissionId: randomUUID(),
    text: '按门店分别核对。',
  })
  provider.state.response = '【工作表 · 南店】\n编号\t状态\nA\t待核\n\n【工作表 · 北店】\n编号\t状态\nA\t待核'
  await runNode(f, 'node', jobId)
  const { answer } = await f.ok('/api/v1/jobs/read', { jobId })
  const available = await f.ok(verify + 'batches', { jobId })
  assert.deepEqual(available.tables, [])
  assert.deepEqual(available.files, [{ fileId, name: '双店.xlsx', tables: ['北店', '南店'] }])
  const preview = await f.ok(verify + 'batches', {
    jobId,
    attemptId: answer.attemptId,
    fileId,
    table: '南店',
    view: 'preview',
  })
  assert.deepEqual(preview.samples, [{ sourceRow: 3, cells: ['A', '待核'] }])
  assert.doesNotMatch(JSON.stringify(preview), /隐藏记录|不应提取|北店/)
  const input = (table) =>
    command({ jobId, fileId, table, attemptId: answer.attemptId, ruleVersion: 'rows-v1' })
  await f.reject(400, 'INVALID_REQUEST', verify + 'start', input('其他'))
  const north = await f.ok(verify + 'start', input('北店'))
  assert.equal(north.passed, false)
  const south = await f.ok(verify + 'start', input('南店'))
  assert.equal(south.passed, true)
  assert.equal(south.extraAnswerRows, 0)
  await f.stop()
  await f.start()
  const batch = await f.ok(verify + 'progress', { batchId: south.batchId })
  assert.deepEqual([batch.table, batch.fileId, batch.items[0].sourceRow], ['南店', fileId, 3])
  const current = await f.ok(verify + 'batches', { jobId })
  assert.equal(current.items.find((item) => item.batchId === north.batchId).table, '北店')
  assert.doesNotMatch(JSON.stringify(current), /隐藏记录|不应提取/)
})

test('T15 | revoking the original attachment also blocks a cached batch receipt and progress', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs', 'governance'], setup })
  const { basisId } = await readyRelease(f, { fields: ['text', 'files'] })
  const csv = '编号,金额(元),状态\nA,1.29,已受理\nB,2.00,已办成'
  const upload = (name) =>
    f.ok(
      '/api/v1/jobs/upload',
      command({
        name,
        mediaType: 'text/csv',
        data: Buffer.from(csv).toString('base64'),
      }),
    )
  const { fileId } = await upload('清单.csv')
  const other = await upload('同文异件.csv')
  const { jobId } = await f.ok('/api/jobs', {
    agentId,
    basisId,
    fileIds: [fileId],
    submissionId: randomUUID(),
    text: '对照清单核验。',
  })
  provider.state.response = csv
  await runNode(f, 'node', jobId)
  const { answer } = await f.ok('/api/v1/jobs/read', { jobId })
  const start = command({ jobId, fileId, attemptId: answer.attemptId, ruleVersion: 'rows-v1', batchSize: 1 })
  const preview = { view: 'preview', jobId, fileId, table: 'Sheet1', attemptId: answer.attemptId }
  assert.equal((await f.ok(verify + 'batches', preview)).totalRows, 2)
  await f.reject(404, 'NOT_VISIBLE', verify + 'batches', { ...preview, fileId: other.fileId })
  await f.reject(404, 'NOT_VISIBLE', verify + 'start', { ...start, fileId: other.fileId })
  const batch = await f.ok(verify + 'start', start)
  assert.equal(batch.remaining, 1)
  assert.deepEqual(await f.ok(verify + 'start', start), batch)
  const originalCalls = provider.calls.length
  await f.stop()
  const admin = f.config.tenants[0].members.find((member) => member.actor === 'admin')
  admin.permissions = admin.permissions.filter((permission) => permission !== 'jobs.download')
  await f.start()
  assert.equal((await f.ok('/api/v1/jobs/read', { jobId })).state, 'succeeded')
  await f.reject(403, 'FORBIDDEN', verify + 'batches', preview)
  await f.reject(403, 'FORBIDDEN', verify + 'progress', { batchId: batch.batchId })
  await f.reject(
    403,
    'FORBIDDEN',
    verify + 'resume',
    command({ batchId: batch.batchId, expectedRevision: 1 }),
  )
  await f.reject(403, 'FORBIDDEN', verify + 'start', start)
  assert.equal(provider.calls.length, originalCalls)
})

test('T15 | 1001 source rows need a second round and never imply whole-table success', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs', 'governance'], setup })
  const text = '编号,状态\n' + Array.from({ length: 1001 }, (_, i) => i + ',Y').join('\n')
  const { jobId } = await openJob(f, { text })
  provider.state.response = '编号,状态\n0,Y'
  await runNode(f, 'node', jobId)
  const { answer } = await f.ok('/api/v1/jobs/read', { jobId })
  const input = command({ jobId, attemptId: answer.attemptId, ruleVersion: 'rows-v1', batchSize: 1000 })
  await f.reject(400, 'INVALID_REQUEST', verify + 'start', { ...input, batchSize: 1001 })
  const first = await f.ok(verify + 'start', input)
  assert.deepEqual(first.pending, { first: 1001, last: 1001 })
  assert.equal(first.processed, 1000)
  assert.equal(first.passed, false)
  const last = await f.ok(verify + 'resume', command({ batchId: first.batchId, expectedRevision: 1 }))
  assert.equal(last.processed, 1001)
  assert.equal(last.complete, true)
  assert.equal(last.passed, false)
  assert.deepEqual(last.counts, { confirmed: 1, indeterminate: 1000 })
})

test('T48 | a missing retained event is visible without transferring access to the job or answer', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs', 'governance'], setup })
  const { jobId } = await openJob(f, { text: '内部核对请求' })
  provider.state.response = '内部核对结果'
  await runNode(f, 'node', jobId)
  await f.stop()
  // Inject a single missing row into this disposable installation while its writer is closed.
  const lost = f.sql(
    (db) =>
      db
        .prepare(
          `
    DELETE FROM m_task_event WHERE tenant_id='north' AND job_id=? AND seq=(
      SELECT first_seq+1 FROM m_job WHERE tenant_id='north' AND job_id=? AND last_seq>first_seq+1
    )`,
        )
        .run(jobId, jobId),
    false,
  )
  assert.equal(lost.changes, 1)
  await f.start()
  await f.ok(governance + 'scan', command({}))
  const { incidentId } = (await f.ok(governance + 'list')).items.find((item) => item.category === 'log.gap')
  const owner = await f.ok(governance + 'inspect', { incidentId })
  assert.equal(owner.expected, owner.observed + 1)
  assert.equal(owner.jobId, jobId)
  const modelCharge = (await f.ok('/api/v1/budget/ledger')).items.find(
    (item) => item.purpose === 'model.chat',
  )
  assert.ok(modelCharge)
  assert.equal(owner.charges[0].reference, modelCharge.reference)
  assert.equal(owner.charges[0].actualE8, modelCharge.actualE8)
  assert.equal(owner.charges[0].origin, undefined)
  const report = await f.ok(governance + 'export', command({ incidentId }))
  assert.equal(report.summary.traceId, owner.traceId)
  assert.equal(report.summary.jobId, undefined)
  assert.equal(report.summary.charges, undefined)
  assert.doesNotMatch(JSON.stringify([owner, report]), /内部核对/)
  await f.ok(governance + 'assign', command({ incidentId, expectedRevision: 1, toMember: 'reviewer' }))
  const successor = await f.ok(governance + 'inspect', { incidentId }, 'reviewer')
  assert.equal(successor.traceId, owner.traceId)
  assert.equal(successor.jobId, undefined)
  assert.equal(successor.attemptId, undefined)
  assert.equal(successor.charges, undefined)
  await f.reject(404, 'NOT_VISIBLE', '/api/v1/jobs/read', { jobId }, 'reviewer')
  assert.equal((await f.ok(governance + 'scan', command({}))).created, 0)
})

test('T47/T48 | cross-space and personal jobs trace the publishing runtime and their own charge alerts', async (t) => {
  const { f } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    setup: async (f) => {
      await setup(f)
      f.config.tenants[0].budgetE8 = 18000
      f.config.tenants[0].alertPercent = 1
    },
  })
  const store = await readyRelease(f, { target: 'store' })
  const mine = await route(f, store.version, { targetKind: 'member', target: 'admin' })
  for (const [space, path] of [
    ['store', store],
    ['@personal', mine],
  ]) {
    const submissionId = randomUUID()
    const { jobId } = await f.ok(
      '/api/jobs',
      { agentId, basisId: path.basisId, submissionId, text: '检查预算归属' },
      'admin',
      space,
    )
    assert.equal((await runNode(f, 'node', jobId)).state, 'done')
    const record = f.sql((db) =>
      db
        .prepare(
          `SELECT r.run_id,r.space_id,q.consumer_space,i.resource_key,a.attempt_id
      FROM m_job_attempt a JOIN m_execution_run r ON r.tenant_id=a.tenant_id AND r.job_id=a.execution_id
      JOIN m_runtime_queue q ON q.tenant_id=r.tenant_id AND q.space_id=r.space_id AND q.job_id=r.job_id
      JOIN m_runtime_instance i ON i.tenant_id=r.tenant_id AND i.space_id=r.space_id AND i.run_id=r.run_id
      WHERE a.tenant_id='north' AND a.job_id=?`,
        )
        .get(jobId),
    )
    assert.equal(record.space_id, 'sales')
    assert.equal(record.consumer_space, space === 'store' ? 'store' : null)
    const call = (operation, body) => f.ok(governance + operation, body, 'admin', space)
    await call('scan', command({}))
    const detail = await call('trace', { jobId })
    const section = (kind) => detail.segments.find((item) => item.kind === kind)
    assert.deepEqual(
      section('runtime').items.map((item) => item.id),
      [record.run_id],
    )
    assert.equal(section('runtime').items[0].related, record.attempt_id)
    const reference = (origin) =>
      createHash('sha256')
        .update('north\n' + origin)
        .digest('hex')
    const expense = section('billing').items.find((item) => item.kind === 'runtime.compute')
    assert.equal(expense.id, reference(record.resource_key))
    assert.equal(expense.actualE8, 60)
    const alerts = section('incident').items.filter((item) => item.kind === 'budget.threshold')
    assert.ok(alerts.length)
    for (const alert of alerts) {
      const info = await call('inspect', { incidentId: alert.id })
      assert.equal(info.jobId, jobId)
      assert.equal(info.attemptId, record.attempt_id)
      assert.equal(info.submissionId, submissionId)
      assert.equal(info.charges.length, 1)
      assert.equal(info.charges[0].reference, info.reference)
      const lookup = { kind: 'trace', value: info.traceId }
      assert.deepEqual(
        (await call('search', lookup)).items.map((item) => item.jobId),
        [jobId],
      )
      assert.deepEqual((await f.ok(governance + 'search', lookup, 'admin', 'sales')).items, [])
      await call('assign', command({ incidentId: alert.id, expectedRevision: 1, toMember: 'reviewer' }))
      const handover = await f.ok(governance + 'inspect', { incidentId: alert.id }, 'reviewer')
      for (const field of ['jobId', 'attemptId', 'submissionId', 'charges', 'reference'])
        assert.equal(handover[field], undefined)
      assert.deepEqual((await f.ok(governance + 'search', lookup, 'reviewer')).items, [])
    }
  }
})

test('T48 | missing compute receipt links only its own reservation and follows live ledger access', async (t) => {
  const { f } = await journey(t, { capabilities: ['jobs', 'governance'], setup })
  const submissionId = randomUUID()
  const { jobId } = await openJob(f, { submissionId })
  const claim = await f.ok('/api/v1/runtime/claim', command({ jobId }), 'node')
  assert.equal(claim.state, 'creating')
  const reserved = f.sql((db) =>
    db
      .prepare(
        "SELECT origin_key,rule_rev,reserved_ms,max_e8,price_rev FROM m_metered_call WHERE tenant_id='north' AND purpose='runtime.compute' AND state='sent'",
      )
      .get(),
  )
  assert.ok(reserved)
  const reference = createHash('sha256')
    .update('north\n' + reserved.origin_key)
    .digest('hex')
  await f.ok(governance + 'scan', command({}))
  assert.ok(!(await f.ok(governance + 'list')).items.some((item) => item.category === 'meter.pending'))
  await f.stop()
  // Advance only the test receipt clock. A synthetic earlier denial for the same key had no reservation yet.
  f.sql((db) => {
    db.prepare(
      "UPDATE m_metered_call SET reserved_ms=reserved_ms-120000,sent_ms=sent_ms-120000 WHERE tenant_id='north' AND origin_key=?",
    ).run(reserved.origin_key)
    db.prepare("INSERT INTO m_usage_alert VALUES('north',?,?,?,'limit',?)").run(
      randomUUID(),
      reserved.rule_rev,
      reference,
      reserved.reserved_ms - 180000,
    )
  }, false)
  await f.start()
  await f.ok(governance + 'scan', command({}))
  const list = (await f.ok(governance + 'list')).items
  const inspect = (category) =>
    f.ok(governance + 'inspect', { incidentId: list.find((row) => row.category === category).incidentId })
  const meter = await inspect('meter.pending')
  assert.equal(meter.jobId, jobId)
  assert.equal(meter.submissionId, submissionId)
  assert.equal(meter.attemptId, (await f.ok('/api/v1/jobs/read', { jobId })).attemptId)
  assert.deepEqual(meter.charges, [
    {
      reference,
      state: 'sent',
      maximumE8: reserved.max_e8,
      purpose: 'runtime.compute',
      priceRevision: reserved.price_rev,
    },
  ])
  const lookup = (value) => f.ok(governance + 'search', { kind: 'trace', value })
  assert.deepEqual(
    (await lookup(meter.traceId)).items.map((item) => item.jobId),
    [jobId],
  )
  const prior = await inspect('budget.limit')
  assert.equal(prior.reference, reference)
  assert.equal(prior.jobId, undefined)
  assert.equal(prior.charges, undefined)
  assert.deepEqual((await lookup(prior.traceId)).items, [])
  const incidents = async () =>
    (await f.ok(governance + 'trace', { jobId })).segments.find((group) => group.kind === 'incident').items
  assert.deepEqual(
    (await incidents()).map((item) => item.id),
    [meter.incidentId],
  )
  await f.stop()
  const admin = f.config.tenants[0].members.find((item) => item.actor === 'admin')
  admin.permissions = admin.permissions.filter((action) => action !== 'budget.ledger')
  await f.start()
  const hidden = await inspect('meter.pending')
  assert.equal(hidden.charges, undefined)
  assert.equal(hidden.jobId, undefined)
  assert.deepEqual((await lookup(meter.traceId)).items, [])
  assert.deepEqual(await incidents(), [])
})

test('T55 · 引用费用按租户和来源定位，多项任务共用同一引用时不猜归属', async (t) => {
  const { bindSource, knowledgeSource } = await import('./db03-knowledge-helper.mjs')
  let service
  const { f } = await journey(t, {
    capabilities: ['jobs', 'knowledge', 'governance'],
    async setup(f) {
      await setup(f)
      service = await knowledgeSource(t, f, 'ragflow')
      allow(f, 'reviewer', 'knowledge', 'search citation')
    },
  })
  await bindSource(f, service, 'ragflow')
  const { basisId } = await readyRelease(f, {
    fields: ['text', 'knowledge'],
    config: { ...baseConfig, knowledgeRevision: 1 },
  })
  const search = await f.ok('/api/v1/knowledge/search', {
    requestId: 'read',
    expectedRevision: 1,
    query: '流程',
  })
  const citationId = search.items[0].citationId
  const submit = async () => {
    const { jobId } = await f.ok('/api/jobs', {
      agentId,
      submissionId: randomUUID(),
      basisId,
      citationIds: [citationId],
      text: '复核引用',
    })
    assert.equal((await runNode(f, 'node', jobId)).state, 'done')
    return jobId
  }
  async function investigate(kind) {
    await f.stop()
    const alertId = randomUUID()
    const reference = f.sql((db) => {
      const bill = db
        .prepare(
          `SELECT m.origin_key,m.origin_ref,m.rule_rev FROM m_citation c JOIN m_metered_call m
           ON m.tenant_id=c.tenant_id AND m.origin_key=c.use_id WHERE c.tenant_id='north' AND c.citation_id=?`,
        )
        .get(citationId)
      assert.equal(
        bill.origin_ref,
        createHash('sha256')
          .update('north\n' + bill.origin_key)
          .digest('hex'),
      )
      db.prepare("INSERT INTO m_usage_alert VALUES('north',?,?,?,?,?)").run(
        alertId,
        bill.rule_rev,
        bill.origin_ref,
        kind,
        Date.now(),
      )
      return bill.origin_ref
    }, false)
    await f.start()
    await f.ok(governance + 'scan', command({}))
    const { incidentId } = (await f.ok(governance + 'list')).items.find(
      (i) => i.category === 'budget.' + kind,
    )
    const detail = await f.ok(governance + 'inspect', { incidentId })
    assert.equal(detail.alertId, alertId)
    assert.equal(detail.reference, reference)
    assert.equal(detail.charges[0].reference, reference)
    assert.doesNotMatch(JSON.stringify(detail), /只读片段|蓝色门店|使用指南/)
    return detail
  }
  const first = await submit()
  assert.equal((await investigate('threshold')).jobId, first)
  assert.notEqual(await submit(), first)
  assert.equal((await investigate('overrun')).jobId, undefined)
})

test('T48 | an outstanding enterprise action correlates to the original order and billed dispatch', async (t) => {
  const { startEnterprise } = await import('./db03-enterprise-fixture.mjs')
  let gateway
  const { f } = await journey(t, {
    capabilities: ['jobs', 'enterprise', 'governance'],
    async setup(f) {
      await setup(f)
      f.config.tenants[0].budgetE8 = 18000
      f.config.tenants[0].alertPercent = 1
      f.config.tenants[0].enterprisePricesE8 = { submit_outbound: 200 }
      allow(f, 'reader', 'agents', 'decide')
      gateway = await startEnterprise(t, f)
    },
  })
  const { basisId } = await readyRelease(f, {
    fields: ['text', 'tools'],
    second: 'reader',
    config: { ...baseConfig, tools: ['submit_outbound'].map(stockBinding) },
  })
  const api = '/api/v1/enterprise/'
  const tool = 'submit_outbound'
  const submissionId = randomUUID()
  const { jobId } = await f.ok('/api/jobs', {
    text: '只允许经办人看到的原始出库依据',
    agentId,
    basisId,
    tool: stockBinding(tool),
    submissionId,
  })
  const prepared = await f.ok(
    api + 'prepare',
    command({
      jobId,
      tool,
      args: { sku: 'MILK-01', quantity: 1 },
      step: 'stock',
      ordinal: 1,
    }),
  )
  const id = prepared.id
  const ready = await f.ok(
    api + 'confirm',
    command({ id, decision: 'confirm', expectedRevision: prepared.revision }),
  )
  const pending = await f.ok(api + 'dispatch', command({ id, expectedRevision: ready.revision }))
  assert.equal(pending.status, 'interaction_required')
  await gateway.authorize(pending.url)
  const accepted = await f.ok(api + 'continue', command({ id, expectedRevision: pending.revision }))
  assert.equal(accepted.status, 'enterprise_pending')
  const before = gateway.count('dispatch')
  await f.ok(governance + 'scan', command({}))
  const { incidentId } = (await f.ok(governance + 'list')).items.find(
    (item) => item.category === 'job.enterprise_pending',
  )
  const detail = await f.ok(governance + 'inspect', { incidentId })
  assert.equal(detail.jobId, jobId)
  assert.equal(detail.callId, id)
  assert.equal(detail.operationId, accepted.operationId)
  for (const [kind, value] of Object.entries({
    job: jobId,
    basis: basisId,
    operation: accepted.operationId,
    attempt: detail.attemptId,
    trace: detail.traceId,
    call: id,
  })) {
    const result = await f.ok(governance + 'search', { kind, value })
    assert.deepEqual(
      result.items.map((item) => item.jobId),
      [jobId],
    )
  }
  assert.deepEqual(
    (await f.ok(governance + 'search', { kind: 'operation', value: accepted.operationId }, 'reader')).items,
    [],
  )
  const trace = await f.ok(governance + 'trace', { jobId })
  const segment = (kind) => trace.segments.find((row) => row.kind === kind)
  assert.equal(segment('mcp').items[0].id, id)
  assert.equal(segment('mcp').items[0].related, accepted.operationId)
  assert.ok(segment('incident').items.some((item) => item.id === incidentId))
  assert.ok(segment('notice').items.some((item) => item.related === incidentId))
  const budgetAlert = segment('incident').items.find((item) => item.kind === 'budget.threshold')
  assert.ok(budgetAlert)
  const fromCharge = await f.ok(governance + 'inspect', { incidentId: budgetAlert.id })
  assert.equal(fromCharge.jobId, jobId)
  assert.equal(fromCharge.submissionId, submissionId)
  assert.equal(fromCharge.attemptId, detail.attemptId)
  assert.equal(fromCharge.callId, id)
  assert.equal(fromCharge.operationId, accepted.operationId)
  assert.equal(fromCharge.charges.length, 1)
  assert.equal(fromCharge.charges[0].purpose, 'enterprise.submit_outbound')
  assert.equal(fromCharge.charges[0].actualE8, 200)
  assert.equal(fromCharge.charges[0].reference, fromCharge.reference)
  assert.deepEqual(
    (await f.ok(governance + 'search', { kind: 'trace', value: fromCharge.traceId })).items.map(
      (i) => i.jobId,
    ),
    [jobId],
  )
  assert.equal(
    segment('billing').items.some((item) => item.kind === 'enterprise.submit_outbound'),
    true,
  )
  assert.equal(segment('collaboration').status, 'unused')
  assert.equal(segment('knowledge').status, 'unused')
  const download = command({ jobId })
  const exported = await f.ok(governance + 'traceExport', download)
  assert.deepEqual(exported.summary, trace)
  assert.deepEqual(await f.ok(governance + 'traceExport', download), exported)
  assert.doesNotMatch(JSON.stringify(exported), /原始出库依据|MILK-01|Bearer |outbox_id|response_id|prompt/)
  const tasks = await f.ok(notices + 'tasks')
  assert.ok(tasks.items.some((row) => row.jobId === jobId && row.state === 'enterprise_pending'))
  assert.deepEqual((await f.ok(notices + 'tasks', {}, 'reader')).items, [])
  const charge = detail.charges.find((item) => item.purpose === 'enterprise.submit_outbound')
  assert.ok(charge)
  const ledger = (await f.ok('/api/v1/budget/ledger')).items.find(
    (item) => item.reference === charge.reference,
  )
  assert.equal(ledger.actualE8, charge.actualE8)
  assert.equal(ledger.state, charge.state)
  assert.doesNotMatch(JSON.stringify(detail), /原始出库依据|MILK-01|Bearer |outbox_id/)
  await gateway.decide(accepted.operationId, 'approve')
  await gateway.decide(accepted.operationId, 'execute')
  await eventually(
    () =>
      gateway.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(accepted.operationId)?.status ===
      'done',
  )
  assert.equal((await f.ok(api + 'receipt', { id })).status, 'succeeded')
  const read = await f.ok('/api/v1/jobs/read', { jobId })
  assert.equal(read.state, 'receipt')
  const next = await f.ok(
    '/api/v1/jobs/resume',
    command({
      jobId,
      expectedRevision: read.revision,
      receiptOnly: false,
    }),
  )
  assert.notEqual(next.attemptId, detail.attemptId)
  assert.equal((await runNode(f, 'node2', next.attemptId)).state, 'done')
  const history = await f.ok(governance + 'inspect', { incidentId })
  assert.equal(history.attemptId, detail.attemptId)
  assert.equal(history.stepId, 'tool')
  assert.equal(history.callId, id)
  assert.equal(history.operationId, accepted.operationId)
  assert.deepEqual(history.charges, detail.charges)
  assert.equal(
    (await f.ok(governance + 'inspect', { incidentId: budgetAlert.id })).attemptId,
    detail.attemptId,
  )
  const done = await f.ok(governance + 'trace', { jobId })
  assert.equal(done.segments.find((row) => row.kind === 'attempt').items.length, 2)
  assert.equal(done.segments.find((row) => row.kind === 'model').items.at(-1).related, next.attemptId)
  assert.equal(done.segments.find((row) => row.kind === 'delivery').items.at(-1).id, next.attemptId)
  await f.reject(409, 'REVISION_CONFLICT', governance + 'traceExport', download)
  assert.ok(!(await f.ok(notices + 'tasks')).items.some((row) => row.jobId === jobId))
  await f.ok(governance + 'assign', command({ incidentId, expectedRevision: 1, toMember: 'reviewer' }))
  const assigned = await f.ok(governance + 'inspect', { incidentId }, 'reviewer')
  for (const key of ['jobId', 'attemptId', 'stepId', 'callId', 'operationId', 'charges'])
    assert.equal(assigned[key], undefined)
  await f.reject(404, 'NOT_VISIBLE', governance + 'trace', { jobId }, 'reviewer')
  const mine = (await f.ok(governance + 'trace', { jobId })).segments.find((row) => row.kind === 'incident')
  assert.ok(!mine.items.some((item) => item.id === incidentId))
  assert.equal(gateway.count('dispatch'), before)
})

test('T48 | presenter sees only authorized segments and cannot export someone else’s job', async (t) => {
  const { f } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    setup: async (f) => {
      await setup(f)
      allow(f, 'reader', 'governance', 'export')
      allow(f, 'reader', 'budget', 'ledger')
      const reviewer = f.config.tenants[0].members.find((item) => item.actor === 'reviewer')
      reviewer.permissions = reviewer.permissions.filter((action) => action !== 'jobs.read')
    },
  })
  const rights = (await f.ok('/api/v1/session', {}, 'reader')).permissions
  const without = (await f.ok('/api/v1/session', {}, 'reviewer')).permissions
  for (const action of ['governance.search', 'governance.trace', 'notices.tasks']) {
    assert.ok(rights.includes(action))
    assert.ok(!without.includes(action))
  }
  const { basisId } = await readyRelease(f)
  const { jobId } = await f.ok(
    '/api/jobs',
    { agentId, basisId, submissionId: 'private', text: '不进摘要' },
    'reader',
  )
  await runNode(f, 'node', jobId)
  const previous = command({ jobId })
  const full = await f.ok(governance + 'traceExport', previous, 'reader')
  assert.ok(full.summary.segments.find((part) => part.kind === 'billing').items.length)
  await f.stop()
  const reader = f.config.tenants[0].members.find((item) => item.actor === 'reader')
  reader.permissions = reader.permissions.filter((action) => action !== 'budget.ledger')
  await f.start()
  await f.reject(409, 'REVISION_CONFLICT', governance + 'traceExport', previous, 'reader')
  const item = await f.ok(governance + 'trace', { jobId }, 'reader')
  for (const name of ['billing', 'notice', 'incident'])
    assert.equal(item.segments.find((part) => part.kind === name).status, 'restricted')
  const report = await f.ok(governance + 'traceExport', command({ jobId }), 'reader')
  assert.doesNotMatch(JSON.stringify(report), /不进摘要|maximumE8|actualE8|model_id|prompt|response_id/)
  await f.reject(404, 'NOT_VISIBLE', governance + 'traceExport', command({ jobId }))
  assert.deepEqual((await f.ok(governance + 'search', { kind: 'basis', value: basisId })).items, [])
})

test('T48 | pending tasks page past hidden jobs among 10,001 candidates without exposing them in more', async (t) => {
  const { f } = await journey(t, { capabilities: ['jobs', 'governance'] })
  const { basisId, revision } = await readyRelease(f, { fields: ['text', 'files'] })
  const submit = (submissionId) =>
    f.ok('/api/jobs', { agentId, basisId, submissionId, text: '复核库存' }, 'reader')
  const hidden = await submit('before')
  await f.ok('/api/v1/bindings/narrow', command({ basisId, expectedRevision: revision, fields: ['text'] }))
  await f.reject(404, 'NOT_VISIBLE', '/api/v1/jobs/read', { jobId: hidden.jobId }, 'reader')
  const visible = await submit('after')
  await f.stop()
  // Reuse the two real session bindings. The 51st candidate, a full batch and the last job are hidden.
  f.sql((db) => {
    const seed = db.prepare(
      `WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<10001)
       INSERT INTO m_job(tenant_id,job_id,session_id,actor,space_id,agent_id,version,basis_id,attempt_id,
                         state,revision,created_ms,updated_ms,round,channel,authority_id,last_seq)
       SELECT tenant_id,printf('pending-%05d',n),session_id,actor,space_id,agent_id,version,basis_id,attempt_id,
              'needs_input',revision,created_ms,updated_ms,n+1,channel,authority_id,last_seq
       FROM ids JOIN m_job ON tenant_id='north' AND job_id=CASE WHEN n BETWEEN 51 AND 102 OR n=10001 THEN ? ELSE ? END`,
    )
    assert.equal(seed.run(hidden.jobId, visible.jobId).changes, 10_001)
  }, false)
  await f.start()
  const path = notices + 'tasks'
  const jobId = (n) => 'pending-' + String(n).padStart(5, '0')
  const page = async (after, first, more) => {
    const result = await f.ok(path, after ? { after } : {}, 'reader')
    assert.equal(result.more, more)
    assert.deepEqual(
      result.items.map((item) => item.jobId),
      Array.from({ length: 50 }, (_, index) => jobId(first + index)),
    )
    return result.items.at(-1).jobId
  }
  const cursor = await page(undefined, 1, true)
  await page(cursor, 103, true)
  const last = await page(jobId(9950), 9951, false)
  const empty = { items: [], more: false }
  assert.deepEqual(await f.ok(path, { after: last }, 'reader'), empty)
  assert.deepEqual(await f.ok(path, { after: cursor }, 'reader', 'store'), empty)
  assert.deepEqual(await f.ok(path, { after: cursor }, 'admin'), empty)
})

test('T48 | notification pages survive same-millisecond ties, removal of the cursor and reassignment', async (t) => {
  const { f } = await journey(t, { capabilities: ['jobs', 'governance'], setup })
  await f.stop()
  allow(f, 'reader', 'governance', 'inspect resolve assign')
  for (const member of f.config.tenants[0].members) {
    if (['admin', 'reader'].includes(member.actor)) member.personId = 'one-operator'
  }
  // Feed synthetic source alerts to one real scan. All 105 notices share a timestamp.
  f.sql((db) => {
    const rule = db
      .prepare("SELECT rule_rev FROM m_alert_rule WHERE tenant_id='north' LIMIT 1")
      .get().rule_rev
    const seed = db.prepare("INSERT INTO m_usage_alert VALUES('north',?,?,?,'limit',?)")
    for (let i = 104; i >= 0; i--) seed.run('budget-' + i, rule, key(), Date.now())
  }, false)
  await f.start()
  assert.equal((await f.ok(governance + 'scan', command({}))).created, 105)
  const original = f.sql((db) =>
    db
      .prepare(
        "SELECT notice_id,incident_id FROM m_notice_intent WHERE tenant_id='north' ORDER BY created_ms DESC,notice_id",
      )
      .all(),
  )
  const path = notices + 'list'
  const page = (await f.ok(path)).items
  assert.equal(page.length, 100)
  assert.ok(page.every((item) => Number.isSafeInteger(item.createdMs) && item.createdMs > 0))
  assert.equal(new Set(page.map((item) => item.createdMs)).size, 1)
  assert.deepEqual(
    page.map((item) => item.noticeId),
    original.slice(0, 100).map((item) => item.notice_id),
  )
  const cursor = (row) => ({ before: row.createdMs, after: row.noticeId })
  const last = page.at(-1)
  await f.reject(400, 'INVALID_REQUEST', path, { after: last.noticeId })
  await f.reject(400, 'INVALID_REQUEST', path, { before: last.createdMs })
  await f.ok(
    governance + 'resolve',
    command({ incidentId: last.incidentId, expectedRevision: 1, decision: 'false_positive' }),
  )
  await f.ok(
    governance + 'assign',
    command({ incidentId: original[100].incident_id, expectedRevision: 1, toMember: 'reviewer' }),
  )
  const remaining = (await f.ok(path, cursor(last))).items
  assert.deepEqual(
    remaining.map((item) => item.noticeId),
    original.slice(101).map((item) => item.notice_id),
  )
  assert.deepEqual((await f.ok(path, cursor(remaining.at(-1)))).items, [])
  const reviewer = (await f.ok(path, {}, 'reviewer')).items
  assert.deepEqual(
    reviewer.map((item) => item.incidentId),
    [original[100].incident_id],
  )
  const incidentId = original[0].incident_id
  const step = (decision, expectedRevision) => command({ incidentId, decision, expectedRevision })
  const decide = governance + 'resolve'
  const transfer = (toMember, expectedRevision) => command({ incidentId, toMember, expectedRevision })
  await f.ok(decide, step('remediated', 1))
  await f.ok(decide, step('follow_up', 2))
  await f.ok(governance + 'assign', transfer('reader', 3))
  const alias = await f.ok(governance + 'inspect', { incidentId }, 'reader')
  assert.equal(alias.independentReviewRequired, true)
  await f.reject(403, 'FORBIDDEN', decide, step('reviewed', 4), 'reader')
  await f.ok(governance + 'assign', transfer('reviewer', 4), 'reader')
  const fresh = await f.ok(governance + 'inspect', { incidentId }, 'reviewer')
  assert.ok(!fresh.allowedDecisions.includes('remediated'))
  await f.ok(decide, step('reviewed', 5), 'reviewer')
  assert.equal((await f.ok(decide, step('closed', 6), 'reviewer')).state, 'resolved')
  await f.stop()
  const admin = f.config.tenants[0].members.find((item) => item.actor === 'admin')
  admin.permissions = admin.permissions.filter((item) => item !== 'governance.inspect')
  await f.start()
  await f.reject(403, 'FORBIDDEN', path, cursor(last))
})

test('T48 | receiver takes a reminder once, lost delivery is checked by original number, revoked sends stop', async (t) => {
  const token = key(),
    calls = [],
    accepted = new Set()
  const receiver = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token) return res.writeHead(403).end()
    let data = ''
    for await (const part of req) data += part
    const input = JSON.parse(data)
    calls.push({ path: req.url, input })
    const { deliveryId } = input
    if (req.url === '/v1/reminders/send') {
      accepted.add(deliveryId)
      return req.socket.destroy()
    }
    res.setHeader('content-type', 'application/json')
    res.statusCode = 202
    if (calls.length === 2) return res.end(JSON.stringify({ deliveryId: 'other', state: 'delivered' }))
    if (calls.length === 3) return res.end(JSON.stringify({ deliveryId, state: 'missing' }))
    return res.end(JSON.stringify({ deliveryId, state: accepted.has(deliveryId) ? 'delivered' : 'missing' }))
  })
  receiver.listen(0, '127.0.0.1')
  await once(receiver, 'listening')
  t.after(() => receiver.close())
  const { f } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    async setup(f) {
      await setup(f)
      f.env.MIRA_TEST_REMINDER = token
      f.config.tenants[0].reminders = { port: receiver.address().port, tokenEnv: 'MIRA_TEST_REMINDER' }
      f.config.tenants[0].limits = [
        { rule: 2, dimension: 'purpose', subject: 'model.trial', period: 'day', limitE8: 0 },
      ]
    },
  })
  const channel = 'enterprise'
  assert.equal((await f.ok(notices + 'settings', { channel })).available, true)
  await f.ok(notices + 'route', command({ channel, enabled: true, expectedRevision: 0 }))
  await f.ok(notices + 'consent', command({ channel, enabled: true, expectedRevision: 0 }))
  const { saveDraft } = await import('./db03-journey.mjs')
  await f.ok('/api/action', saveDraft)
  const attempt = () =>
    f.ok(
      '/api/run',
      command({
        agentId: saveDraft.agentId,
        draftId: saveDraft.draftId,
        expectedRevision: 1,
        question: '提醒不可含原始正文',
      }),
    )
  await attempt()
  await f.ok(governance + 'scan', command({}))
  const { noticeId } = (await f.ok(notices + 'list')).items[0]
  const sends = () => calls.filter((item) => item.path === '/v1/reminders/send')
  assert.equal(sends().length, 1)
  const original = sends()[0].input.deliveryId
  assert.doesNotMatch(JSON.stringify(calls), /原始正文|admin|north|Bearer|budget|invoice|amount/)
  await f.stop()
  await f.start()
  const again = command({ channel, noticeId })
  assert.deepEqual(await f.ok(notices + 'send', again), { deliveryId: original, state: 'unknown' })
  assert.deepEqual(await f.ok(notices + 'send', again), { deliveryId: original, state: 'missing' })
  const result = await f.ok(notices + 'send', again)
  assert.equal(result.deliveryId, original)
  assert.equal(result.state, 'delivered')
  for (const lookup of calls.slice(1)) {
    assert.equal(lookup.path, '/v1/reminders/receipt')
    assert.deepEqual(lookup.input, { deliveryId: original })
  }
  assert.deepEqual(await f.ok(notices + 'receipt', { channel, noticeId }), result)
  await f.ok(notices + 'send', command({ channel, noticeId }))
  assert.equal(sends().length, 1)
  await f.ok(notices + 'consent', command({ channel, enabled: false, expectedRevision: 1 }))
  await f.reject(403, 'FORBIDDEN', notices + 'send', command({ channel, noticeId }))
  await attempt()
  assert.ok((await f.ok(governance + 'scan', command({}))).created > 0)
  const next = (await f.ok(notices + 'list')).items.find((item) => item.noticeId !== noticeId)
  assert.ok(next)
  await f.reject(403, 'FORBIDDEN', notices + 'send', command({ channel, noticeId: next.noticeId }))
  await f.ok(notices + 'consent', command({ channel, enabled: true, expectedRevision: 2 }))
  await f.ok(notices + 'route', command({ channel, enabled: false, expectedRevision: 1 }))
  await f.reject(403, 'FORBIDDEN', notices + 'receipt', { channel, noticeId })
  await f.ok(notices + 'route', command({ channel, enabled: true, expectedRevision: 2 }))
  assert.equal((await f.ok(notices + 'settings', { channel })).consent, false)
  await f.reject(403, 'FORBIDDEN', notices + 'send', command({ channel, noticeId: next.noticeId }))
  await f.ok(notices + 'consent', command({ channel, enabled: true, expectedRevision: 3 }))
  await f.stop()
  const admin = f.config.tenants[0].members.find((item) => item.actor === 'admin')
  admin.permissions = admin.permissions.filter((item) => item !== 'notices.send')
  await f.start()
  await f.reject(403, 'FORBIDDEN', notices + 'send', command({ channel, noticeId: next.noticeId }))
  await f.ok(notices + 'list')
  await f.stop()
  allow(f, 'admin', 'notices', 'send')
  f.env.MIRA_TEST_REMINDER = key()
  await f.start()
  assert.equal((await f.ok(notices + 'settings', { channel })).enabled, false)
  await f.reject(403, 'FORBIDDEN', notices + 'send', command({ channel, noticeId: next.noticeId }))
  assert.equal(calls.length, 4)
})

test('T31/T48 | rejected costs survive rollback, scan dedupes, handover and consent invalidate old links', async (t) => {
  const { f, provider } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    setup: async (f) => {
      await setup(f)
      f.config.tenants[0].limits = [
        { rule: 2, dimension: 'purpose', subject: 'model.trial', period: 'day', limitE8: 0 },
      ]
    },
  })
  const { saveDraft } = await import('./db03-journey.mjs')
  await f.ok('/api/action', saveDraft)
  const call = await f.call(
    '/api/run',
    command({
      agentId: saveDraft.agentId,
      draftId: saveDraft.draftId,
      expectedRevision: 1,
      question: '不可复制的私密试题',
    }),
  )
  assert.equal(call.status, 200)
  assert.equal(call.body.state, 'failed')
  assert.equal(provider.calls.length, 1, 'only the initial model probe may reach the provider')
  const alerts = await f.ok('/api/v1/budget/alerts')
  assert.ok(alerts.items.some((row) => row.kind === 'limit'))
  const scan = await f.ok(governance + 'scan', command({}))
  assert.ok(scan.created > 0)
  const { items } = await f.ok(governance + 'list')
  const incident = items.find((item) => item.category === 'budget.limit')
  assert.ok(incident)
  const { incidentId } = incident
  await f.reject(403, 'FORBIDDEN', governance + 'inspect', { incidentId }, 'reader')
  const detail = await f.ok(governance + 'inspect', { incidentId })
  assert.equal(detail.alertId, alerts.items.find((item) => item.kind === 'limit').alertId)
  assert.match(detail.reference, /^[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify(detail), /不可复制|Bearer |token|receipt_ref/)
  const notice = (await f.ok(notices + 'list')).items.find((row) => row.incidentId === incidentId)
  const { noticeId } = notice
  await f.ok(notices + 'open', command({ noticeId }))
  await f.ok(notices + 'route', command({ expectedRevision: 0, enabled: true }))
  await f.ok(notices + 'consent', command({ expectedRevision: 0, enabled: true }))
  assert.equal((await f.ok(notices + 'settings')).consent, 1)
  const sent = await f.ok(notices + 'send', command({ noticeId }))
  assert.deepEqual(await f.ok(notices + 'send', command({ noticeId })), sent)
  assert.equal((await f.ok(notices + 'receipt', { noticeId })).deliveryId, sent.deliveryId)
  await f.ok(notices + 'consent', command({ expectedRevision: 1, enabled: false }))
  await f.reject(403, 'FORBIDDEN', notices + 'send', command({ noticeId }))
  const resolve = governance + 'resolve'
  const step = (decision, expectedRevision) => command({ incidentId, decision, expectedRevision })
  const pending = async (user, revision, latest) => {
    const list = (await f.ok(governance + 'list', {}, user)).items.find(
      (item) => item.incidentId === incidentId,
    )
    assert.equal(list.latest, latest)
    assert.equal(list.revision, revision)
    assert.notEqual(list.state, 'resolved')
    const queue = (await f.ok(notices + 'list', {}, user)).items.filter(
      (item) => item.incidentId === incidentId,
    )
    assert.equal(queue.length, 1)
    assert.equal(queue[0].revision, revision)
    assert.equal(queue[0].latest, latest)
    return queue[0].noticeId
  }
  await f.reject(409, 'REVISION_CONFLICT', resolve, step('closed', 1))
  const review = step('reviewed', 1)
  const first = await f.ok(resolve, review)
  assert.deepEqual(await f.ok(resolve, review), first)
  await pending('admin', 2, 'reviewed')
  await f.reject(404, 'NOT_VISIBLE', notices + 'open', command({ noticeId }))
  await f.reject(409, 'REVISION_CONFLICT', resolve, step('closed', 1))
  await f.ok(resolve, step('follow_up', 2))
  await pending('admin', 3, 'follow_up')
  await f.reject(409, 'REVISION_CONFLICT', resolve, step('closed', 3))
  await f.reject(409, 'REVISION_CONFLICT', resolve, step('restored', 3))
  await f.ok(resolve, step('remediated', 3))
  const old = await pending('admin', 4, 'remediated')
  const repaired = await f.ok(governance + 'inspect', { incidentId })
  assert.equal(repaired.independentReviewRequired, true)
  assert.ok(!repaired.allowedDecisions.includes('reviewed'))
  await f.reject(403, 'FORBIDDEN', resolve, step('reviewed', 4))
  await f.reject(409, 'REVISION_CONFLICT', resolve, step('false_positive', 4))
  await f.ok(governance + 'assign', command({ incidentId, expectedRevision: 4, toMember: 'reviewer' }))
  await f.reject(404, 'NOT_VISIBLE', notices + 'open', command({ noticeId: old }))
  await f.reject(404, 'NOT_VISIBLE', notices + 'open', command({ noticeId }))
  await f.reject(404, 'NOT_VISIBLE', governance + 'inspect', { incidentId })
  const assigned = await f.ok(governance + 'inspect', { incidentId }, 'reviewer')
  assert.equal(assigned.alertId, undefined)
  assert.equal(assigned.reference, undefined)
  await f.reject(403, 'FORBIDDEN', governance + 'export', command({ incidentId }), 'reviewer')
  await f.stop()
  await f.start()
  assert.equal((await f.ok(governance + 'scan', command({}))).created, 0)
  assert.equal((await f.ok(notices + 'list', {}, 'reviewer')).items.length, 1)
  assert.ok(assigned.allowedDecisions.includes('reviewed'))
  assert.equal(assigned.independentReviewRequired, false)
  await f.reject(409, 'REVISION_CONFLICT', resolve, step('closed', 5), 'reviewer')
  await f.ok(resolve, step('reviewed', 5), 'reviewer')
  await pending('reviewer', 6, 'reviewed')
  await f.ok(resolve, step('restored', 6), 'reviewer')
  const restored = await pending('reviewer', 7, 'restored')
  const close = step('closed', 7)
  const closed = await f.ok(resolve, close, 'reviewer')
  assert.deepEqual(await f.ok(resolve, close, 'reviewer'), closed)
  await f.reject(409, 'REVISION_CONFLICT', resolve, step('follow_up', 8), 'reviewer')
  const done = await f.ok(governance + 'inspect', { incidentId }, 'reviewer')
  assert.equal(done.state, 'resolved')
  assert.deepEqual(done.allowedDecisions, [])
  assert.deepEqual(
    done.facts.map((item) => item.decision),
    ['detected', 'reviewed', 'follow_up', 'remediated', 'assigned', 'reviewed', 'restored', 'closed'],
  )
  assert.ok(done.facts.every((item) => !('actor' in item)))
  assert.equal((await f.ok(notices + 'list', {}, 'reviewer')).items.length, 0)
  await f.reject(404, 'NOT_VISIBLE', notices + 'open', command({ noticeId: restored }), 'reviewer')
})

test('EA17 | system event pages and audited export require separate rights, even on replay', async (t) => {
  const { f } = await journey(t, { capabilities: ['jobs', 'governance'], setup })
  await f.stop()
  allow(f, 'reader', 'log', 'read')
  allow(f, 'reviewer', 'log', 'read export')
  f.config.tenants[1].members[0].permissions.push('log.read', 'log.export')
  const stamp = Date.now()
  f.sql((db) => {
    const seed = db.prepare("INSERT INTO m_usage_alert VALUES('north',?,1,?,'limit',?)")
    for (let i = 0; i < 103; i++) seed.run('budget-' + i, 'private-origin-' + i, stamp)
  }, false)
  await f.start()
  assert.equal((await f.ok(governance + 'scan', command({}))).created, 103)
  const read = '/api/v1/log/read'
  const download = '/api/v1/log/export'
  const receipt = '/api/v1/log/exportReceipt'
  const session = await f.ok('/api/v1/session', {}, 'reader')
  assert.deepEqual(
    session.permissions.filter((p) => p.startsWith('log.')),
    ['log.read'],
  )
  const page = (await f.ok(read, {}, 'reader')).items
  assert.equal(page.length, 100)
  const last = page.at(-1)
  assert.deepEqual(Object.keys(last).sort(), ['category', 'occurredMs', 'state', 'traceId'])
  assert.equal(last.category, 'budget.limit')
  assert.equal(last.occurredMs, stamp)
  const cursor = { before: last.occurredMs, after: last.traceId }
  const earlier = (await f.ok(read, cursor, 'reader')).items
  assert.equal(earlier.length, 3)
  assert.equal(new Set([...page, ...earlier].map((row) => row.traceId)).size, 103)
  await f.reject(409, 'SOURCE_MISMATCH', read, cursor, 'southAdmin')
  await f.reject(403, 'FORBIDDEN', read)
  await f.reject(403, 'FORBIDDEN', '/api/v1/audit/list', {}, 'reader')
  const exportPage = command({ traceIds: earlier.map((item) => item.traceId) })
  await f.reject(404, 'NOT_VISIBLE', receipt, exportPage, 'reviewer')
  await f.reject(403, 'FORBIDDEN', download, exportPage, 'reader')
  await f.reject(403, 'FORBIDDEN', download, exportPage)
  await f.reject(404, 'NOT_VISIBLE', download, exportPage, 'southAdmin')
  for (const traceIds of [[], [last.traceId, last.traceId], Array(101).fill(last.traceId)])
    await f.reject(400, 'INVALID_REQUEST', download, command({ traceIds }), 'reviewer')
  const report = await f.ok(download, exportPage, 'reviewer')
  assert.deepEqual(report.items, earlier)
  assert.doesNotMatch(JSON.stringify(report), /private-origin|budget-\d|actor|owner|source|admin|requestId/)
  assert.deepEqual(await f.ok(download, exportPage, 'reviewer'), report)
  assert.deepEqual(await f.ok(receipt, exportPage, 'reviewer'), report)
  await f.reject(
    409,
    'SUBMISSION_CONFLICT',
    download,
    { ...exportPage, traceIds: [last.traceId] },
    'reviewer',
  )
  assert.equal((await f.ok('/api/v1/audit/list')).items.filter((r) => r.action === 'log.export').length, 1)
  const reviewer = f.config.tenants[0].members.find((m) => m.actor === 'reviewer')
  reviewer.permissions = reviewer.permissions.filter((name) => name !== 'log.read')
  await f.start()
  await f.reject(403, 'FORBIDDEN', download, exportPage, 'reviewer')
  await f.reject(403, 'FORBIDDEN', receipt, exportPage, 'reviewer')
  await f.reject(403, 'FORBIDDEN', receipt, { ...exportPage, requestId: 'new' }, 'reviewer')
  await f.reject(403, 'FORBIDDEN', download, { ...exportPage, requestId: 'new' }, 'reviewer')
})

import { upgradeScenario, upgradePath } from './db03-upgrades.mjs'
import { saveDraft } from './db03-journey.mjs'

test('T71 | 升级中途逐项撤销维护资格、另一位编辑先改，重开按原批次核对且无旁路', async (t) => {
  const { f, list, publish, send, begin, advance } = await upgradeScenario(t, {
    agents: ['clerk', 'desk', 'shelf', 'stockroom'],
  })
  await publish()
  const { items } = await list()
  assert.equal(items.length, 4)
  await send('ignore', { requestId: 'later', key: items[3].key, reason: 'defer' })
  await f.reject(400, 'INVALID_REQUEST', upgradePath, {
    step: 'start',
    requestId: 'forged',
    items: [{ ...items[0].key, config: { tools: [] } }],
  })
  await f.reject(400, 'INVALID_REQUEST', upgradePath, {
    step: 'start',
    requestId: 'same',
    items: [items[0].key, items[0].key],
  })
  const { batchId } = await begin(items.slice(0, 3))
  const done = await advance(batchId, 0)
  assert.equal(done.phase, 'created')
  await f.ok('/api/v1/agents/withdraw', {
    agentId: 'desk',
    expectedRevision: 1,
    requestId: 'withdraw-second',
  })
  const concurrent = {
    ...saveDraft,
    draftId: 'manual',
    agentId: 'shelf',
    requestId: 'manual',
    config: { tools: [], prompt: '另一个人的修改' },
  }
  await f.ok('/api/action', concurrent, 'reader')
  await f.start()
  assert.deepEqual((await send('history', {}, 'reader')).items, [])
  const query = { step: 'result', batchId, slot: 0 }
  await f.reject(404, 'NOT_VISIBLE', upgradePath, query, 'reader')
  await f.reject(403, 'FORBIDDEN', upgradePath, query, 'reviewer')
  await f.reject(
    404,
    'NOT_VISIBLE',
    upgradePath,
    { step: 'advance', batchId, slot: 0, requestId: 'foreign' },
    'reader',
  )
  await f.reject(400, 'INVALID_REQUEST', upgradePath, {
    step: 'advance',
    batchId,
    slot: 3,
    requestId: 'invalid',
  })
  assert.deepEqual(await advance(batchId, 0), done)
  assert.deepEqual(await advance(batchId, 1), { batchId, slot: 1, phase: 'denied' })
  assert.deepEqual(await advance(batchId, 2), { batchId, slot: 2, phase: 'conflict' })
  assert.deepEqual(
    (await f.ok('/api/v1/agents/draft', { agentId: 'shelf', draftId: 'manual' }, 'reader')).config,
    concurrent.config,
  )
  assert.deepEqual(
    (await list()).items.map((item) => item.key.agentId),
    ['shelf'],
  )
  await f.ok('/api/v1/agents/withdraw', {
    agentId: 'clerk',
    expectedRevision: 1,
    requestId: 'withdraw-first',
  })
  assert.deepEqual(await f.ok(upgradePath, query), { batchId, slot: 0, phase: 'denied' })
  assert.deepEqual(await advance(batchId, 0), { batchId, slot: 0, phase: 'denied' })
  assert.equal((await send('history')).items[0].processed, 3)
})

test('T71 | 选中后另一项冻结工具退役，只拒绝该助手，后续原版仍能起稿', async (t) => {
  const { bindingOf, proposal } = await import('../authorization/onboarding.mjs')
  const { f, ok, frozen, list, publish, begin, advance } = await upgradeScenario(t)
  const other = await publish(proposal, 0, { serviceId: 'coastal', connectionId: 'coast' })
  await readyRelease(f, {
    agentId: 'audit',
    draftId: 'audit-original',
    fields: ['text', 'tools'],
    config: { ...baseConfig, tools: [frozen, bindingOf(other)] },
    key: 'audit',
  })
  await publish()
  const { items } = await list()
  assert.deepEqual(
    items.map((item) => item.key.agentId),
    ['audit', 'clerk'],
  )
  const { batchId } = await begin(items)
  await ok('retireService', {
    serviceId: other.serviceId,
    version: other.version,
    digest: other.digest,
    requestId: 'retire-second',
  })
  assert.deepEqual(await advance(batchId, 0), { batchId, slot: 0, phase: 'denied' })
  const created = await advance(batchId, 1)
  assert.equal(created.phase, 'created')
  assert.equal(created.agentId, 'clerk')
  assert.deepEqual(await advance(batchId, 0), { batchId, slot: 0, phase: 'denied' })
})
