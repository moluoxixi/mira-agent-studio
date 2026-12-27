import { frozenScenario, stockBinding } from './db03-tool-samples.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentId, allow, baseConfig, journey, readyRelease, route, saveDraft } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'

import { startEnterprise } from './db03-enterprise-fixture.mjs'
import { lookup } from '../authorization/stack.mjs'

const collab = '/api/v1/agents/collab/'
async function pair(t, tool = false, shared = true, governance = false) {
  let stack
  const { f, provider } = await journey(t, {
    capabilities: [
      'jobs',
      'collaboration',
      ...(tool ? ['enterprise'] : []),
      ...(governance ? ['governance'] : []),
    ],
    async setup(f) {
      if (tool) stack = await startEnterprise(t, f)
      for (const user of ['admin', 'reader']) allow(f, user, 'agents.collab', 'read list')
    },
  })
  const fields = tool ? ['text', 'delegate', 'tools', 'inventory'] : ['text', 'delegate']
  const tools = tool ? [stockBinding('stock_lookup')] : []
  const opts = { agentId: 'verify', purpose: 'delegate', fields: shared ? fields : ['text'] }
  const release = async (n) =>
    readyRelease(f, {
      ...opts,
      draftId: 'other-' + n,
      key: 'other-' + n,
      config: { ...baseConfig, tools: shared ? tools : [], prompt: '仅返回复核结论' + n },
    })
  await release(1)
  const b = await release(2)
  const edge = {
    agentId: 'verify',
    version: 2,
    basisId: b.basisId,
    required: true,
    ...(tool && shared ? { inventory: true } : {}),
  }
  const config = { ...baseConfig, tools, collaborators: [edge] }
  const a = await readyRelease(f, { fields, config })
  const job = { agentId, basisId: a.basisId, submissionId: 'both', text: '请复核商品一' }
  return { f, provider, release, a, b, config, job, stack }
}

test('T13 | 未安装协作时拒绝协作草稿，重启后原请求号仍可保存普通草稿', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  const before = provider.calls.length
  const config = {
    ...baseConfig,
    collaborators: [{ agentId, version: 1, basisId: 'unknown', required: true }],
  }
  await f.reject(403, 'FORBIDDEN', '/api/action', { ...saveDraft, config })
  await f.start()
  const saved = await f.ok('/api/action', saveDraft)
  assert.equal(saved.revision, 1)
  assert.equal(provider.calls.length, before)
})

test('T13 | pin B v2 with separate workspaces, common task lease and at-most-once model send', async (t) => {
  const { f, provider, release, job } = await pair(t, false, true, true)
  await release(3)
  assert.equal((await f.ok(collab + 'list')).items.length, 3)
  provider.state.response = '通过'
  const ask = await f.ok('/api/jobs', job, 'reader')
  const { jobId } = ask
  assert.equal((await runNode(f, 'node', jobId)).state, 'done')
  const result = await f.ok(collab + 'read', { jobId }, 'reader')
  assert.equal(result.items.length, 1)
  const [step] = result.items
  assert.equal(step.version, 2)
  assert.equal(step.agentId, 'verify')
  assert.equal(step.state, 'done')
  assert.equal(step.released, true)
  assert.equal(step.result, '通过')
  assert.equal(step.amountE8, 70)
  const trace = await f.ok('/api/v1/governance/trace', { jobId }, 'reader')
  const linked = trace.segments.find((row) => row.kind === 'collaboration')
  assert.deepEqual(
    linked.items.map((item) => [item.version, item.state]),
    [[2, 'done']],
  )
  assert.doesNotMatch(JSON.stringify(trace), /请复核商品一|通过|复核结论2|amountE8/)
  assert.match(JSON.stringify(provider.calls.at(-2).request), /复核结论2/)
  assert.doesNotMatch(JSON.stringify(provider.calls.at(-1).request), /复核结论/)
  assert.deepEqual(await f.ok('/api/jobs', job, 'reader'), ask)
  await f.reject(409, 'SUBMISSION_CONFLICT', '/api/jobs', { ...job, text: '不同' }, 'reader')
  await f.reject(404, 'NOT_VISIBLE', collab + 'read', { jobId })
  const count = (table, clause = '') =>
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM ' + table + ' ' + clause).get().n)
  assert.equal(count('m_delegation'), 1)
  assert.equal(count('m_delegation_receipt'), 1)
  assert.equal(count('m_job_lease'), 1)
  assert.equal(count('m_execution_run'), 2)
  assert.equal(count('m_workspace'), 2)
  assert.equal(count('m_instance_lease', 'WHERE ended_ms IS NOT NULL'), 2)
  assert.equal(
    count('m_runtime_isolation', "WHERE purpose='delegate' AND owner_id='reader' AND cleaned_ms IS NOT NULL"),
    1,
  )
})

test('T55 · 委派告警回到原任务和尝试，撤销协作读取资格后隐藏来源', async (t) => {
  const { f, job, provider } = await pair(t, false, true, true)
  provider.state.response = '通过'
  const { jobId } = await f.ok('/api/jobs', job, 'reader')
  assert.equal((await runNode(f, 'node', jobId)).state, 'done')
  const { attemptId } = await f.ok('/api/v1/jobs/read', { jobId }, 'reader')
  assert.ok(attemptId)
  await f.stop()
  f.sql((db) => {
    const created = db
      .prepare(
        `INSERT INTO m_usage_alert(tenant_id,alert_id,rule_rev,origin_ref,kind,created_ms)
         SELECT d.tenant_id,'delegated',b.rule_rev,b.origin_ref,'threshold',b.reserved_ms
         FROM m_delegation d JOIN m_metered_call b ON b.tenant_id=d.tenant_id AND b.origin_key='delegate-'||d.delegation_id
         WHERE d.tenant_id='north' AND d.job_id=? AND d.kind='internal'`,
      )
      .run(jobId)
    assert.equal(created.changes, 1)
  }, false)
  allow(f, 'reader', 'governance', 'scan list inspect')
  allow(f, 'reader', 'budget', 'alerts')
  await f.start()
  const call = (op, body = {}) => f.ok('/api/v1/governance/' + op, body, 'reader')
  await call('scan', { requestId: 'trace' })
  const { incidentId } = (await call('list')).items.find((i) => i.category === 'budget.threshold')
  const before = await call('inspect', { incidentId })
  assert.equal(before.alertId, 'delegated')
  assert.equal(before.jobId, jobId)
  assert.equal(before.attemptId, attemptId)
  await f.stop()
  const reader = f.config.tenants[0].members.find((m) => m.actor === 'reader')
  reader.permissions = reader.permissions.filter((p) => p !== 'agents.collab.read')
  await f.start()
  const after = await call('inspect', { incidentId })
  assert.equal(after.jobId, undefined)
  assert.equal(after.attemptId, undefined)
  assert.equal(after.alertId, undefined)
  assert.equal(after.reference, undefined)
})

test('T13 | reject a cycle through an older version and stop new work when B is revoked', async (t) => {
  const { f, provider, job, b } = await pair(t)
  const back = await route(f, 1, { purpose: 'delegate', fields: ['text', 'delegate'], key: 'reverse' })
  const edge = { agentId, version: 1, basisId: back.basisId, required: true }
  await f.reject(409, 'COLLABORATION_CYCLE', '/api/action', {
    ...saveDraft,
    requestId: 'cycle',
    agentId: 'verify',
    draftId: 'cycle',
    config: { ...baseConfig, collaborators: [edge] },
  })
  const accepted = await f.ok('/api/jobs', { ...job, needsInput: true }, 'reader')
  const before = provider.calls.length
  await f.ok('/api/v1/grants/revoke', { requestId: 'stop', basisId: b.basisId, expectedRevision: b.revision })
  await f.reject(403, 'FORBIDDEN', '/api/jobs', { ...job, submissionId: 'fresh' }, 'reader')
  await f.reject(
    404,
    'NOT_VISIBLE',
    '/api/v1/jobs/supply',
    {
      requestId: 'more',
      jobId: accepted.jobId,
      expectedRevision: accepted.revision,
      text: '换个货号',
    },
    'reader',
  )
  assert.equal(provider.calls.length, before)
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_delegation').get().n),
    0,
  )
})

const tasks = '/api/v1/jobs/'
const gateway = '/api/v1/enterprise/'
const rows = (f, sql, ...args) => f.sql((db) => db.prepare(sql).all(...args))
const openInstances = (f) => rows(f, 'SELECT 1 FROM m_instance_lease WHERE ended_ms IS NULL').length

test('T13/MV10 | release both instances, reopen the same delegation after restart and bind the exact supplement once', async (t) => {
  const { f, provider, job } = await pair(t)
  const initial = await f.ok('/api/jobs', { ...job, needsInput: true }, 'reader')
  const { jobId } = initial
  assert.equal(initial.state, 'queued')
  const before = provider.calls.length
  assert.equal((await runNode(f, 'node', jobId)).state, 'done')
  const wait = await f.ok(tasks + 'read', { jobId }, 'reader')
  assert.equal(wait.state, 'needs_input')
  assert.equal(wait.reviewPending, true)
  const [paused] = (await f.ok(collab + 'read', { jobId }, 'reader')).items
  assert.equal(paused.state, 'waiting')
  assert.equal(paused.released, true)
  assert.equal(openInstances(f), 0)
  assert.equal(rows(f, 'SELECT 1 FROM m_execution_run').length, 2)
  assert.equal(provider.calls.length, before)
  await f.stop()
  await f.start()
  const more = { requestId: 'supply', expectedRevision: wait.revision, jobId, text: '补件 MILK-01' }
  const resumed = await f.ok(tasks + 'supply', more, 'reader')
  assert.notEqual(resumed.attemptId, initial.attemptId)
  assert.deepEqual(await f.ok(tasks + 'supply', more, 'reader'), resumed)
  await f.reject(409, 'REVISION_CONFLICT', tasks + 'supply', { ...more, requestId: 'again' }, 'reader')
  provider.state.response = '通过'
  assert.equal((await runNode(f, 'node2', resumed.attemptId)).state, 'done')
  assert.equal(provider.calls.length, before + 2)
  const report = await f.ok(collab + 'read', { jobId }, 'reader')
  assert.equal(report.items[0].result, '通过')
  assert.equal(report.items[0].released, true)
  assert.equal(report.items[0].amountE8, 130)
  assert.equal(report.parent.amountE8, 130)
  assert.equal(report.parent.released, true)
  assert.equal(report.items.length, 1)
  assert.equal(rows(f, 'SELECT 1 FROM m_delegation').length, 1)
  assert.equal(rows(f, 'SELECT 1 FROM m_delegation_receipt').length, 1)
  assert.equal(rows(f, 'SELECT 1 FROM m_execution_run').length, 4)
  assert.equal(rows(f, 'SELECT 1 FROM m_job_wait WHERE closed_ms IS NULL').length, 0)
  assert.equal(openInstances(f), 0)
  for (const call of provider.calls.slice(-2))
    assert.equal(JSON.stringify(call.request).split('补件 MILK-01').length, 2)
  const next = await f.ok(
    '/api/jobs',
    { sessionId: wait.sessionId, submissionId: 'next', expectedRound: 1, text: '再查一次' },
    'reader',
  )
  assert.equal((await runNode(f, 'node', next.jobId)).state, 'done')
  assert.equal(JSON.stringify(provider.calls.at(-1).request).split('补件 MILK-01').length, 2)
})

test('T13 | cancellation and loss of child permission cannot restore, redirect or pass a waiting delegate', async (t) => {
  const { f, provider, job, b } = await pair(t)
  const before = provider.calls.length
  const waitFor = async (key) => {
    const { jobId } = await f.ok('/api/jobs', { ...job, submissionId: key, needsInput: true })
    assert.equal((await runNode(f, 'node', jobId)).state, 'done')
    const wait = await f.ok(tasks + 'read', { jobId })
    return { jobId, expectedRevision: wait.revision, requestId: key }
  }
  const first = await waitFor('cancel')
  await f.ok(tasks + 'cancel', first)
  assert.equal((await f.ok(collab + 'read', { jobId: first.jobId })).items[0].state, 'aborted')
  const second = await waitFor('revoke')
  await f.ok('/api/v1/grants/revoke', { requestId: 'stop', basisId: b.basisId, expectedRevision: b.revision })
  await f.reject(404, 'NOT_VISIBLE', tasks + 'supply', { ...second, text: '补件' })
  await f.reject(404, 'NOT_VISIBLE', collab + 'read', { jobId: second.jobId })
  assert.equal(provider.calls.length, before)
  assert.equal(openInstances(f), 0)
})

test('T13/SA45 | tool consent updates the matching wait only and cannot bypass a mandatory verdict', async (t) => {
  const { f, provider, job, stack } = await pair(t, true)
  const panels = await f.ok('/api/v1/agents/reviewList', {}, 'reviewer')
  assert.equal(panels.items.find((row) => row.agentId === job.agentId).inventoryReviewers, 1)
  const ask = { ...job, tool: stockBinding('stock_lookup') }
  const { jobId } = await f.ok('/api/jobs', ask)
  const before = provider.calls.length
  const args = { requestId: 'check', jobId, step: 'stock', ordinal: 1, tool: ask.tool.name, args: lookup }
  await f.reject(409, 'REVISION_CONFLICT', gateway + 'prepare', args)
  assert.equal((await runNode(f, 'node', jobId)).state, 'done')
  assert.equal(openInstances(f), 0)
  assert.equal(provider.calls.length, before)
  const wait = await f.ok(tasks + 'read', { jobId })
  assert.equal(wait.state, 'waiting')
  assert.equal(wait.reviewPending, true)
  let step = await f.ok(gateway + 'prepare', args)
  const id = step.id
  step = await f.ok(gateway + 'dispatch', { id, requestId: 'dispatch', expectedRevision: step.revision })
  if (step.status === 'interaction_required') {
    await stack.authorize(step.url)
    assert.equal(rows(f, 'SELECT 1 FROM m_execution_run').length, 2)
    assert.equal(openInstances(f), 0)
    step = await f.ok(gateway + 'continue', { id, requestId: 'continue', expectedRevision: step.revision })
  }
  assert.equal(step.status, 'succeeded')
  const receipt = await f.ok(tasks + 'read', { jobId })
  assert.equal(receipt.state, 'receipt')
  const resume = { jobId, requestId: 'go', expectedRevision: receipt.revision, receiptOnly: false }
  await f.reject(409, 'REVIEW_REQUIRED', tasks + 'resume', {
    ...resume,
    requestId: 'bypass',
    receiptOnly: true,
  })
  assert.equal(provider.calls.length, before)
  assert.equal(openInstances(f), 0)
  const next = await f.ok(tasks + 'resume', resume)
  assert.deepEqual(await f.ok(tasks + 'resume', resume), next)
  provider.state.response = '通过'
  assert.equal((await runNode(f, 'node2', next.attemptId)).state, 'done')
  assert.match(JSON.stringify(provider.calls.at(-2).request), /120/)
  assert.equal((await f.ok(tasks + 'read', { jobId })).state, 'succeeded')
  assert.equal(rows(f, 'SELECT 1 FROM m_delegation').length, 1)
  assert.equal(stack.stock(), 120)
  assert.equal(openInstances(f), 0)
})

test('T13 | a child that cannot query inventory must review before the enterprise action, never get the receipt', async (t) => {
  const { f, provider, job, stack } = await pair(t, true, false)
  const { jobId } = await f.ok('/api/jobs', { ...job, tool: stockBinding('stock_lookup') })
  const before = provider.calls.length
  provider.state.response = '不通过'
  await assert.rejects(runNode(f, 'node', jobId), /generate/)
  assert.equal(provider.calls.length, before + 1)
  assert.equal((await f.ok(tasks + 'read', { jobId })).state, 'rejected')
  assert.equal((await f.ok(collab + 'read', { jobId })).items[0].result, '不通过')
  await f.reject(409, 'REVISION_CONFLICT', gateway + 'prepare', {
    requestId: 'deny',
    jobId,
    step: 'stock',
    ordinal: 1,
    tool: 'stock_lookup',
    args: lookup,
  })
  assert.equal(stack.count('dispatch'), 0)
  assert.equal(openInstances(f), 0)
})

test('BA49/T13 | pre-action review is reused when the parent summarizes a receipt', async (t) => {
  const { f, provider, job, stack } = await pair(t, true, false)
  provider.state.response = '通过'
  const before = provider.calls.length
  const { jobId } = await f.ok('/api/jobs', { ...job, tool: stockBinding('stock_lookup') })
  assert.equal((await runNode(f, 'node', jobId)).state, 'done')
  const wait = await f.ok(tasks + 'read', { jobId })
  assert.equal(wait.state, 'waiting')
  assert.equal(provider.calls.length, before + 1)
  assert.doesNotMatch(JSON.stringify(provider.calls.at(-1).request), /120/)
  const prepared = await f.ok(gateway + 'prepare', {
    requestId: 'check',
    jobId,
    step: 'stock',
    ordinal: 1,
    tool: 'stock_lookup',
    args: lookup,
  })
  const { id } = prepared
  let step = await f.ok(gateway + 'dispatch', {
    id,
    requestId: 'dispatch',
    expectedRevision: prepared.revision,
  })
  if (step.status === 'interaction_required') {
    await stack.authorize(step.url)
    step = await f.ok(gateway + 'continue', { id, requestId: 'continue', expectedRevision: step.revision })
  }
  assert.equal(step.status, 'succeeded')
  const receipt = await f.ok(tasks + 'read', { jobId })
  assert.equal(receipt.state, 'receipt')
  assert.equal(receipt.reviewPending, true)
  const resume = { jobId, requestId: 'summarize', expectedRevision: receipt.revision }
  await f.reject(409, 'REVIEW_REQUIRED', tasks + 'resume', {
    ...resume,
    requestId: 'skip-review',
    receiptOnly: true,
  })
  const next = await f.ok(tasks + 'resume', resume)
  assert.equal((await runNode(f, 'node2', next.attemptId)).state, 'done')
  const done = await f.ok(tasks + 'read', { jobId })
  assert.equal(done.state, 'succeeded')
  assert.equal(done.reviewPending, undefined)
  assert.equal(provider.calls.length, before + 2)
  assert.match(JSON.stringify(provider.calls.at(-1).request), /120/)
  assert.equal(rows(f, 'SELECT 1 FROM m_delegation').length, 1)
  assert.equal(openInstances(f), 0)
})

test('AI10/T59 | 已登记的写工具不能借协作者下单，重启复验不查目录', async (t) => {
  const { f, s, tool, observed, disconnect } = await frozenScenario(t, { writes: true, collaboration: true })
  assert.equal(tool.policy.effect, 'write')
  const agentId = 'order-delegate'
  const { basisId, version } = await readyRelease(f, {
    agentId,
    draftId: agentId,
    purpose: 'delegate',
    fields: ['text', 'tools'],
    config: { ...baseConfig, tools: [tool] },
    second: 'reader',
  })
  const edge = { agentId, basisId, version, required: true }
  const save = { ...saveDraft, config: { ...baseConfig, collaborators: [edge] } }
  disconnect()
  for (const requestId of ['before-restart', 'after-restart']) {
    if (requestId === 'after-restart') await f.start()
    await f.reject(403, 'FORBIDDEN', '/api/action', { ...save, requestId })
    assert.equal(observed.filter((o) => o.discovery || o.path.endsWith('/invocations')).length, 0)
    assert.equal(s.count('dispatch'), 0)
  }
})
