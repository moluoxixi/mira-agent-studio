import assert from 'node:assert/strict'
import test from 'node:test'
import { db03Fixture } from './db03-fixture.mjs'
import { accept, begin, creation, creationFixture, deliver, prepare } from './db03-creation.mjs'
import { agentId, allow, journey, candidate, publish, route, readyRelease } from './db03-journey.mjs'
import { modelsPath, probe } from './db03-model-helper.mjs'
import { runNode } from './db03-runtime-helper.mjs'

const api = '/api/v1/budget/'
const limit = (dimension, subject, limitE8, rule = 2) => ({
  dimension,
  subject,
  limitE8,
  rule,
  period: 'lifetime',
})
const ask = (f, basisId, submissionId, agent = agentId) =>
  f.ok('/api/jobs', { agentId: agent, basisId, submissionId, text: '审阅' })
const caps = (...limits) => ({
  capabilities: ['jobs'],
  requireTests: false,
  setup(f) {
    f.config.tenants[0].limits = limits
  },
})

test('T31 | recorded cost baselines remain separate, readable across restarts and never grant extra room', async (t) => {
  const f = await db03Fixture(t)
  await f.start()
  const balance = await f.ok(api + 'balance')
  const a = { requestId: 'sample', purpose: 'model.chat', amountE8: 34, startMs: 1, endMs: 20, samples: 2 }
  const first = await f.ok(api + 'baseline', a)
  assert.deepEqual(await f.ok(api + 'baseline', a), first)
  await f.ok(api + 'baseline', { ...a, requestId: 'another', samples: 3, amountE8: 56 })
  await f.start()
  const history = await f.ok(api + 'baselines')
  assert.equal(history.items.length, 2)
  assert.deepEqual(history.items.map((r) => r.amountE8).sort(), [34, 56])
  const row = history.items.find((item) => item.baselineId === first.baselineId)
  assert.equal(row.samples, 2)
  assert.equal(row.purpose, 'model.chat')
  assert.equal(row.startMs, 1)
  assert.equal(row.endMs, 20)
  assert.ok(row.recordedMs > 0)
  await f.reject(403, 'FORBIDDEN', api + 'baselines', {}, 'reader')
  assert.deepEqual((await f.ok(api + 'baselines', {}, 'southAdmin')).items, [])
  assert.deepEqual(await f.ok(api + 'balance'), balance)
})

test('T31 | two versions share one agent ceiling across restarts, another agent has its own', async (t) => {
  const { f } = await journey(t, caps(limit('agent', '*', 100)))
  const v1 = await readyRelease(f, { skip: true })
  const v2 = await route(f, (await publish(f, await candidate(f, { draftId: 'next', skip: true }))).version)
  const neighbor = await readyRelease(f, { agentId: 'other', draftId: 'extra', key: 'extra', skip: true })
  const one = await ask(f, v1.basisId, 'one'),
    two = await ask(f, v2.basisId, 'two'),
    other = await ask(f, neighbor.basisId, 'other', 'other')
  const claim = '/api/v1/runtime/claim'
  await f.ok(claim, { jobId: one.jobId, requestId: 'v1' }, 'node')
  await f.start()
  await f.reject(429, 'BUDGET_EXCEEDED', claim, { jobId: two.jobId, requestId: 'v2' }, 'node2')
  await f.ok(claim, { jobId: other.jobId, requestId: 'v3' }, 'node2')
  assert.equal((await f.ok(api + 'balance')).heldE8, 200)
})

test('T31 | per-job and per-model limits apply at the same time and a prior charge correction changes the allowance', async (t) => {
  const { f, provider } = await journey(t, caps(limit('job', '*', 8292), limit('model', 'basic', 8202, 3)))
  const release = await readyRelease(f, { skip: true })
  const first = await ask(f, release.basisId, 'first')
  assert.equal((await runNode(f, 'node', first.jobId)).state, 'done')
  const charge = (await f.ok(api + 'ledger')).items.find((r) => r.purpose === 'model.chat')
  const second = await ask(f, release.basisId, 'second')
  const sent = provider.calls.length
  await assert.rejects(runNode(f, 'node', second.jobId), /generate/)
  assert.equal(provider.calls.length, sent)
  await f.ok(api + 'correct', {
    origin: charge.origin,
    receipt: 'supplier',
    actualE8: 0,
    expectedRevision: 1,
    requestId: 'rebate',
  })
  const third = await ask(f, release.basisId, 'third')
  assert.equal((await runNode(f, 'node', third.jobId)).state, 'done')
  assert.equal(provider.calls.length, sent + 1)
  const entries = f.sql((db) =>
    db
      .prepare("SELECT scoped_job,scoped_agent,scoped_model FROM m_metered_call WHERE purpose='model.chat'")
      .all(),
  )
  assert.deepEqual(entries.map((r) => r.scoped_job).sort(), [first.jobId, third.jobId].sort())
  assert.ok(entries.every((r) => r.scoped_agent === agentId && r.scoped_model === 'basic'))
})

test('T31 | the first trial and the first paid job include the sandbox in their own budgets', async (t) => {
  const { f, provider } = await journey(t, caps(limit('job', '*', 8291)))
  const r = await readyRelease(f)
  const trial = f.sql((db) =>
    db.prepare("SELECT scoped_agent FROM m_metered_call WHERE purpose='runtime.trial'").get(),
  )
  assert.equal(trial.scoped_agent, agentId)
  const before = provider.calls.length
  const job = await ask(f, r.basisId, 'started')
  await assert.rejects(runNode(f, 'node', job.jobId), /generate/)
  assert.equal(provider.calls.length, before)
  assert.ok((await f.ok(api + 'alerts')).items.some((row) => row.rule === 2 && row.kind === 'limit'))
})

test('T31 | a model probe shares the configured model limit even when the previous receipt is pending', async (t) => {
  const { f, provider } = await journey(t, caps(limit('model', 'basic', 8202)))
  provider.state.response = null
  assert.equal((await f.ok(modelsPath + 'probe', { ...probe, requestId: 'unknown' })).state, 'unknown')
  await f.start()
  const previous = provider.calls.length
  await f.reject(429, 'BUDGET_EXCEEDED', modelsPath + 'probe', { ...probe, requestId: 'again' })
  assert.equal(provider.calls.length, previous)
})

test('T31 | same-millisecond pages preserve baseline and exception history, including old active approvals', async (t) => {
  const f = await db03Fixture(t)
  f.config.tenants[0].members.find((row) => row.actor === 'reader').permissions.push('budget.requests')
  await f.start()
  const original = await f.ok(api + 'exception', {
    requestId: 'need',
    purpose: 'model.probe',
    amountE8: 5,
    expiresMs: Date.now() + 600000,
    ruleRevision: 1,
  })
  await f.stop()
  const stamp = Date.now()
  f.sql((db) => {
    db.exec('BEGIN IMMEDIATE')
    const sample = db.prepare("INSERT INTO m_cost_baseline VALUES('north',?,'review',5,1,2,5,'admin',?)")
    const archived = db.prepare(
      "INSERT INTO m_budget_exception VALUES('north',?,1,'admin','reviewer','model.probe',4,'rejected',2,?,?)",
    )
    for (let i = 0; i < 102; i++) {
      sample.run('s' + i, stamp)
      archived.run('x' + i, stamp + 20000, stamp)
    }
    db.exec('COMMIT')
  }, false)
  await f.start()
  for (const [path, actor, key, count] of [
    ['baselines', 'admin', 'baselineId', 102],
    ['requests', 'reviewer', 'exceptionId', 103],
  ]) {
    const { items: p1 } = await f.ok(api + path, {}, actor)
    assert.equal(p1.length, 100)
    const { items: p2 } = await f.ok(api + path, { before: stamp, after: p1.at(-1)[key] }, actor)
    assert.equal(new Set([...p1, ...p2].map((item) => item[key])).size, count)
    await f.reject(409, 'SOURCE_MISMATCH', api + path, { before: stamp, after: 'other-tenant' }, actor)
  }
  const route = { exceptionId: original.exceptionId }
  const pending = (await f.ok(api + 'requests', { pendingOnly: true }, 'reviewer')).items
  assert.equal(pending.length, 1)
  assert.deepEqual((await f.ok(api + 'requests', route, 'reviewer')).items, pending)
  assert.deepEqual((await f.ok(api + 'requests', route, 'reader')).items, [])
  await f.reject(403, 'FORBIDDEN', api + 'requests', { pendingOnly: true }, 'reader')
  await f.ok(
    api + 'decide',
    { ...route, requestId: 'pass', expectedRevision: 1, decision: 'approved' },
    'reviewer',
  )
  assert.deepEqual((await f.ok(api + 'requests', { pendingOnly: true }, 'reviewer')).items, [])
})

test('EA17 | personal usage follows the producer and hides another payer’s costs on every page', async (t) => {
  const f = await db03Fixture(t)
  allow(f, 'reader', 'budget', 'mine')
  f.config.tenants[1].members[0].permissions.push('budget.mine')
  await f.start()
  await f.stop()
  const at = Date.now()
  // The imported batch includes a corrected charge, a sponsored call and a colleague paid by the reader.
  f.sql((db) => {
    db.exec(
      "INSERT INTO m_price_version(tenant_id,purpose,revision,unit,currency) VALUES('north','model.chat',1,'token','CNY')",
    )
    const insert = db.prepare(`INSERT INTO m_metered_call
      (tenant_id,origin_key,purpose,producer,payer,space_id,price_rev,rule_rev,max_e8,state,reserved_ms)
      VALUES('north',?,'model.chat',?,?,'sales',1,1,?,?,?)`)
    db.exec('BEGIN IMMEDIATE')
    insert.run('colleague', 'admin', 'reader', 907, 'sent', at)
    insert.run('covered', 'reader', 'admin', 999, 'sent', at)
    insert.run('own', 'reader', 'reader', 10, 'settled', at)
    db.exec(`INSERT INTO m_usage_report VALUES ('north','own',1,'original',10,1),('north','own',2,'local-update',7,2);
      INSERT INTO m_settlement VALUES ('north','own',2);`)
    for (let i = 0; i < 100; i++) insert.run('mine-' + i, 'reader', 'reader', 4, 'held', at)
    db.exec('COMMIT')
  }, false)
  await f.start()
  const path = api + 'mine'
  const session = await f.ok('/api/v1/session', {}, 'reader')
  assert.deepEqual(
    session.permissions.filter((p) => p.startsWith('budget.')),
    ['budget.mine'],
  )
  const first = await f.ok(path, {}, 'reader')
  assert.deepEqual(first.totals, { calls: 102, covered: 1, heldE8: 400, spentE8: 7 })
  assert.equal(first.items.length, 100)
  const next = await f.ok(path, { before: at, after: first.items.at(-1).reference }, 'reader')
  const calls = [...first.items, ...next.items]
  assert.equal(calls.length, 102)
  assert.equal(new Set(calls.map((row) => row.reference)).size, 102)
  assert.equal(calls.find((row) => row.state === 'settled').actualE8, 7)
  const sponsored = calls.find((row) => row.covered)
  assert.ok(sponsored && !('maximumE8' in sponsored || 'actualE8' in sponsored))
  assert.doesNotMatch(JSON.stringify(calls), /colleague|local-update|mine-|admin|reader|receipt|origin/)
  assert.deepEqual((await f.ok(path, {}, 'southAdmin')).items, [])
  await f.reject(400, 'INVALID_REQUEST', path, { actor: 'admin' }, 'reader')
  await f.reject(403, 'FORBIDDEN', path)
  await f.reject(403, 'FORBIDDEN', api + 'ledger', {}, 'reader')
})

test('EA17 | quota changes are atomic and keep old liabilities, not old exceptions, across restarts', async (t) => {
  const { f, provider } = await journey(t, {
    setup(f) {
      allow(f, 'admin', 'budget', 'quota mine')
      f.config.tenants[0].limits = [limit('job', '*', 9300, 7)]
    },
  })
  const path = api + 'quota'
  const balance = () => f.ok(api + 'balance')
  const initial = await balance()
  const exception = {
    purpose: 'model.probe',
    amountE8: 10000,
    expiresMs: Date.now() + 600000,
    ruleRevision: initial.ruleRevision,
  }
  const extra = await f.ok(api + 'exception', { ...exception, requestId: 'granted' })
  const pending = await f.ok(api + 'exception', { ...exception, requestId: 'pending' })
  const vote = (entry) => ({
    requestId: entry.exceptionId,
    exceptionId: entry.exceptionId,
    expectedRevision: 1,
    decision: 'approved',
  })
  await f.ok(api + 'decide', vote(extra), 'reviewer')
  provider.state.response = null
  assert.equal((await f.ok(modelsPath + 'probe', { ...probe, requestId: 'unknown' })).state, 'unknown')
  const before = await balance()
  assert.ok(before.heldE8 > 0 && before.spentE8 > 0)
  const quota = {
    requestId: 'cap',
    expectedRevision: before.revision,
    limitE8: before.heldE8 + before.spentE8,
  }
  await f.reject(403, 'FORBIDDEN', path, quota, 'reviewer')
  for (const limitE8 of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1])
    await f.reject(400, 'INVALID_REQUEST', path, { ...quota, limitE8 })
  await f.reject(409, 'BUDGET_CONFLICT', path, { ...quota, limitE8: quota.limitE8 - 1 })
  await f.reject(409, 'BUDGET_CONFLICT', path, { ...quota, expectedRevision: initial.revision })
  const writes = [quota, { ...quota, requestId: 'racing' }]
  const replies = await Promise.all(writes.map((body) => f.call(path, body)))
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409])
  const winner = replies.findIndex((r) => r.status === 200)
  const result = replies[winner].body
  assert.equal(result.ruleRevision, 8)
  assert.equal(result.revision, before.revision + 1)
  assert.equal(result.limitE8, quota.limitE8)
  await f.start()
  assert.deepEqual(await f.ok(path, writes[winner]), result)
  await f.reject(409, 'SUBMISSION_CONFLICT', path, { ...writes[winner], limitE8: quota.limitE8 + 1 })
  assert.deepEqual(await balance(), { ...before, ...result })
  assert.equal((await f.ok('/api/v1/audit/list')).items.filter((r) => r.action === 'budget.quota').length, 1)
  await f.reject(409, 'BUDGET_CONFLICT', api + 'decide', vote(pending), 'reviewer')
  assert.equal((await f.ok(api + 'requests', { pendingOnly: true }, 'reviewer')).items.length, 0)
  assert.ok((await f.ok(api + 'requests', {}, 'reviewer')).items.every((r) => r.currentRule === 0))
  const sent = provider.calls.length
  await f.reject(429, 'BUDGET_EXCEEDED', modelsPath + 'probe', { ...probe, requestId: 'next' })
  assert.equal(provider.calls.length, sent)
  const prior = (await f.ok(api + 'ledger')).items.find((r) => r.state === 'sent')
  await f.ok(api + 'correct', {
    requestId: 'late',
    origin: prior.origin,
    expectedRevision: 0,
    priceRevision: prior.priceRevision,
    quantity: 7,
    actualE8: 7 * prior.unitE8,
    receipt: 'late-bill',
  })
  const updated = await balance()
  assert.equal(updated.heldE8, 0)
  assert.equal(updated.spentE8, before.spentE8 + 7 * prior.unitE8)
  const record = f.sql((db) =>
    db
      .prepare("SELECT rule_rev,price_rev FROM m_settlement_item WHERE tenant_id='north' AND origin_key=?")
      .get(prior.origin),
  )
  assert.equal(record.rule_rev, before.ruleRevision)
  assert.equal(record.price_rev, prior.priceRevision)
  assert.equal((await f.ok(api + 'mine')).totals.spentE8, updated.spentE8)
  const increase = { requestId: 'raise', limitE8: initial.limitE8, expectedRevision: updated.revision }
  const raised = await f.ok(path, increase)
  assert.equal(raised.ruleRevision, 9)
  provider.state.response = '正常'
  await f.ok(modelsPath + 'probe', { ...probe, requestId: 'after-raise' })
  assert.equal(provider.calls.length, sent + 1)
})

test('EA17 | quota-only operators see no usage and can check a lost reply without changing the limit', async (t) => {
  const f = await db03Fixture(t)
  allow(f, 'reader', 'budget', 'quota')
  allow(f, 'reviewer', 'budget', 'exception')
  allow(f, 'reader', 'log', 'read export')
  await f.start()
  const view = api + 'quotaInfo'
  const receipt = api + 'quotaReceipt'
  const rule = api + 'exceptionRule'
  const session = await f.ok('/api/v1/session', {}, 'reader')
  assert.deepEqual(
    session.permissions.filter((p) => /^(budget|log)\./.test(p)),
    ['budget.quota'],
  )
  await f.reject(404, 'NOT_VISIBLE', '/api/v1/log/read', {}, 'reader')
  await f.reject(403, 'FORBIDDEN', rule, {}, 'reader')
  await f.reject(403, 'FORBIDDEN', api + 'balance', {}, 'reviewer')
  await f.reject(403, 'FORBIDDEN', view, {}, 'reviewer')
  assert.deepEqual(await f.ok(rule, {}, 'reviewer'), { ruleRevision: 1 })
  const prior = await f.ok(view, {}, 'reader')
  assert.deepEqual(prior, { limitE8: f.config.tenants[0].budgetE8, revision: 1, ruleRevision: 1 })
  await f.reject(403, 'FORBIDDEN', view)
  await f.reject(400, 'INVALID_REQUEST', view, { tenant: 'south' }, 'reader')
  for (const path of ['mine', 'ledger', 'balance']) await f.reject(403, 'FORBIDDEN', api + path, {}, 'reader')
  const change = { requestId: 'only', expectedRevision: prior.revision, limitE8: 0 }
  await f.reject(404, 'NOT_VISIBLE', receipt, change, 'reader')
  await f.reject(400, 'INVALID_REQUEST', api + 'quota', { ...change, quantity: 9 }, 'reader')
  assert.deepEqual(await f.ok(view, {}, 'reader'), prior)
  const saved = await f.ok(api + 'quota', change, 'reader')
  assert.deepEqual(saved, { limitE8: 0, revision: 2, ruleRevision: 2 })
  assert.deepEqual(await f.ok(receipt, change, 'reader'), saved)
  await f.reject(409, 'SUBMISSION_CONFLICT', receipt, { ...change, limitE8: 1 }, 'reader')
  assert.deepEqual(await f.ok(view, {}, 'reader'), saved)
  assert.deepEqual(await f.ok(rule, {}, 'reviewer'), { ruleRevision: saved.ruleRevision })
  await f.reject(
    409,
    'BUDGET_CONFLICT',
    api + 'exception',
    {
      requestId: 'expired-rule',
      ruleRevision: prior.ruleRevision,
      purpose: 'model.chat',
      amountE8: 1,
      expiresMs: Date.now() + 60000,
    },
    'reviewer',
  )
  const actor = f.config.tenants[0].members.find((m) => m.actor === 'reader')
  actor.permissions = actor.permissions.filter((p) => p !== 'budget.quota')
  await f.start()
  await f.reject(403, 'FORBIDDEN', api + 'quota', change, 'reader')
  await f.reject(403, 'FORBIDDEN', receipt, change, 'reader')
  await f.reject(403, 'FORBIDDEN', view, {}, 'reader')
  assert.equal((await f.ok(api + 'balance')).limitE8, 0)
  await f.stop()
  f.config.tenants[0].budgetE8 = 0
  await f.refuseStart()
})

test('T64 | cancelling before send releases only the original hold, a late response still settles once', async (t) => {
  const { f, provider, read } = await creationFixture(t)
  await f.ok(creation + 'start', begin)
  const held = await f.ok(creation + 'generate', prepare)
  assert.equal((await f.ok(api + 'balance')).heldE8, 8192)
  const cancel = { creationId: begin.creationId, requestId: 'cancel', expectedRevision: 2 }
  const cancelled = await f.ok(creation + 'cancel', cancel)
  assert.equal(cancelled.origin, held.origin)
  assert.deepEqual(await f.ok(creation + 'cancel', cancel), cancelled)
  assert.equal((await read()).call.billing, 'released')
  assert.equal((await f.ok(api + 'balance')).heldE8, 0)
  await f.reject(409, 'REVISION_CONFLICT', creation + 'generate', deliver)
  assert.equal(provider.calls.length, 1)
  const creationId = 'second'
  await f.ok(creation + 'start', { ...begin, creationId, requestId: 'begin2' })
  const next = await f.ok(creation + 'generate', { ...prepare, creationId, requestId: 'prepare2' })
  const pause = Promise.withResolvers(),
    arrived = Promise.withResolvers()
  provider.state.pause = () => {
    arrived.resolve()
    return pause.promise
  }
  const pending = f.call(creation + 'generate', { ...deliver, creationId, requestId: 'deliver2' })
  try {
    const early = await Promise.race([arrived.promise, pending])
    assert.equal(early, undefined, 'expected a request to the local model')
    assert.equal((await read(creationId)).call.billing, 'sent')
    assert.equal(provider.calls.at(-1).origin, next.origin)
    await f.ok(creation + 'cancel', { ...cancel, creationId, requestId: 'cancel2', expectedRevision: 3 })
    assert.equal((await f.ok(api + 'balance')).heldE8, 8192)
  } finally {
    pause.resolve()
    await pending
  }
  const closed = await read(creationId)
  assert.equal(closed.state, 'cancelled')
  assert.equal(closed.suggestions, undefined)
  assert.equal(closed.call.billing, 'settled')
  assert.equal(closed.call.amountE8, 10)
  assert.equal(closed.origin, next.origin)
  assert.equal((await f.ok(api + 'balance')).spentE8, 20)
  assert.equal((await f.ok(api + 'balance')).heldE8, 0)
  await f.reject(409, 'REVISION_CONFLICT', creation + 'accept', {
    ...accept,
    creationId,
    expectedRevision: 4,
  })
  assert.equal((await f.ok('/api/v1/agents/list', { kind: 'drafts' })).items.length, 0)
})

test('T64 | unknown delivery blocks a second charge across restart and exhausted funds prevent sending', async (t) => {
  const { f, provider, read } = await creationFixture(t, { budgetE8: 8202 })
  await f.ok(creation + 'start', begin)
  const held = await f.ok(creation + 'generate', prepare)
  provider.state.response = null
  const sent = await f.ok(creation + 'generate', deliver)
  assert.equal(sent.origin, held.origin)
  assert.equal((await read()).state, 'unknown')
  await f.start()
  assert.deepEqual(await f.ok(creation + 'generate', deliver), sent)
  await f.reject(409, 'DELIVERY_UNKNOWN', creation + 'generate', {
    ...prepare,
    requestId: 'again',
    expectedRevision: 3,
  })
  await f.ok(creation + 'cancel', { creationId: begin.creationId, requestId: 'cancel', expectedRevision: 3 })
  const closed = await read()
  assert.equal(closed.state, 'cancelled')
  assert.equal(closed.call.billing, 'sent')
  assert.equal(closed.origin, held.origin)
  assert.equal((await f.ok(api + 'balance')).heldE8, 8192)
  assert.equal((await f.ok(api + 'balance')).spentE8, 10)
  await f.ok(creation + 'start', { ...begin, creationId: 'other', requestId: 'other' })
  await f.reject(409, 'DELIVERY_UNKNOWN', creation + 'generate', {
    ...prepare,
    creationId: 'other',
    requestId: 'new-number',
  })
  const creationId = 'empty'
  await f.ok(creation + 'start', {
    ...begin,
    creationId,
    requestId: 'start2',
    draft: { agentId: 'spare', draftId: 'spare', revision: 0 },
  })
  await f.reject(429, 'BUDGET_EXCEEDED', creation + 'generate', {
    ...prepare,
    creationId,
    requestId: 'prepare2',
  })
  assert.equal((await read(creationId)).state, 'editing')
  assert.equal(provider.calls.length, 2)
  assert.equal(provider.calls.at(-1).origin, held.origin)
  const ledger = (await f.ok(api + 'ledger')).items.find((item) => item.origin === held.origin)
  const late = {
    requestId: 'late',
    receipt: 'verified',
    origin: held.origin,
    expectedRevision: 0,
    priceRevision: ledger.priceRevision,
    quantity: 7,
    actualE8: 7,
  }
  assert.deepEqual(await f.ok(api + 'correct', late), { revision: 1, deltaE8: 7 })
  assert.deepEqual(await f.ok(api + 'correct', late), { revision: 1, deltaE8: 7 })
  const corrected = await read()
  assert.equal(corrected.state, 'cancelled')
  assert.equal(corrected.call.amountE8, 7)
  assert.equal((await f.ok(api + 'balance')).heldE8, 0)
  assert.equal((await f.ok(api + 'balance')).spentE8, 17)
})
