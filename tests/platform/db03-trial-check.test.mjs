import assert from 'node:assert/strict'
import test from 'node:test'
import { isTrialCheck, isTrialReport } from '@mira/contracts/trial-check'
import { expectedRows, intent, trialFixture } from './db03-trial-check.mjs'
import { agents, allow, saveDraft } from './db03-journey.mjs'
import { creation, creationFixture, begin, prepare, deliver } from './db03-creation.mjs'

const set = agents + 'setSamples'
const run = '/api/run'
const question = { id: 'local', question: '找出需要追问的门店', contains: '门店', required: false }
const save = (samples, expectedRevision = 0) => ({
  agentId: 'clerk',
  requestId: 'sample-' + expectedRevision,
  expectedRevision,
  samples,
})
const trial = (draft, sampleId, requestId = 'trial') => ({
  ...draft,
  requestId,
  sampleId,
  expectedSampleRevision: 1,
})
test('T70 | 独立角色确认保留题，原作者不能改写，重试按原试跑号核对全部页与投递', async (t) => {
  const { f, provider, holdout, draft, calls } = await trialFixture(t, {
    setup(f) {
      allow(f, 'admin', 'agents', 'curate')
    },
  })
  const before = calls.length
  assert.ok(isTrialCheck(holdout.check))
  const input = save([holdout])
  await f.reject(403, 'FORBIDDEN', set, input)
  const lookup = { ...input, lookupOnly: true }
  await f.reject(409, 'DELIVERY_UNKNOWN', set, lookup, 'reviewer')
  const saved = await f.ok(set, input, 'reviewer')
  assert.deepEqual(await f.ok(set, lookup, 'reviewer'), saved)
  await f.reject(409, 'SUBMISSION_CONFLICT', set, { ...lookup, expectedRevision: 1 }, 'reviewer')
  await f.reject(403, 'FORBIDDEN', set, save([question], 1))
  await f.reject(403, 'FORBIDDEN', set, save([holdout, question], 1), 'reviewer')
  const current = await f.ok(agents + 'samples', { agentId: draft.agentId })
  assert.deepEqual(current.items, [holdout])
  assert.equal(current.revision, 1)
  const item = trial(draft, holdout.id)
  const started = provider.calls.length
  const check = { ...item, lookupOnly: true }
  const runCount = () => f.sql((db) => db.prepare('SELECT count(*) n FROM m_test_run').get().n)
  const count = runCount()
  await f.reject(409, 'DELIVERY_UNKNOWN', run, { ...check, requestId: 'missing' })
  await f.reject(400, 'INVALID_REQUEST', run, { ...item, lookupOnly: false })
  assert.equal(runCount(), count)
  assert.equal(provider.calls.length, started)
  const proof = await f.ok(run, item)
  assert.equal(proof.state, 'verified')
  assert.ok(isTrialReport(proof.report))
  assert.deepEqual(proof.report, {
    policyRevision: 1,
    traceId: proof.runId,
    sampleId: holdout.id,
    requests: 3,
    pages: 3,
    rows: 3,
    deliveries: 1,
    writes: 0,
    issues: [],
  })
  assert.deepEqual(JSON.parse(proof.answer).rows, expectedRows)
  assert.deepEqual(await f.ok(run, item), proof)
  assert.deepEqual(await f.ok(run, check), proof)
  await f.reject(409, 'SUBMISSION_CONFLICT', run, { ...check, sampleId: 'changed' })
  await f.reject(409, 'SUBMISSION_CONFLICT', run, { ...check, delivery: 'stream' })
  await f.reject(403, 'FORBIDDEN', run, check, 'reviewer')
  assert.equal(runCount(), count + 1)
  assert.equal(provider.calls.length, started + 2)
  assert.equal(new Set(provider.calls.slice(started).map((c) => c.origin)).size, 2)
  assert.doesNotMatch(
    JSON.stringify(provider.calls.slice(started)),
    /按独立核题|审批密钥|https?:|secret|definitionDigest.{0,2}:null/,
  )
  assert.equal(calls.length, before, 'no actual business system query')
  assert.equal((await f.ok(agents + 'readiness', draft)).verified, true)
  await f.ok(set, save([holdout, question], 1))
  assert.deepEqual(
    f
      .sql((db) => db.prepare('SELECT curator, count(*) AS n FROM m_test_curation GROUP BY curator').all())
      .map((row) => ({ ...row })),
    [{ curator: 'reviewer', n: 1 }],
  )
  assert.equal((await f.ok(agents + 'readiness', draft)).verified, false)
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', { ...draft, reserve: false, requestId: 'submit' })
  await f.reject(409, 'SAMPLE_SET_CHANGED', run, { ...item, requestId: 'changed' })
  await f.reject(409, 'SAMPLE_SET_CHANGED', run, check)
  await f.ok('/api/action', { ...saveDraft, ...draft, requestId: 'revision-two' })
  await f.reject(409, 'REVISION_CONFLICT', run, check)
  assert.equal(provider.calls.length, started + 2)
  assert.equal(runCount(), count + 1)
  assert.equal(
    f.sql((db) => db.prepare("SELECT count(*) n FROM m_test_allocation WHERE state='held'").get().n),
    0,
  )
})
test('T70 | 漏末页、额外动作、真实投递、跨界退货、错单位、未知在途或改写来源均不产生通过证明', async (t) => {
  const { f, holdout, draft, responses, tool, calls } = await trialFixture(t)
  const before = calls.length
  const unknown = structuredClone(holdout)
  unknown.id = 'absent'
  unknown.check.facts[2].inbound = null
  const boxes = structuredClone(holdout)
  boxes.id = 'boxes'
  boxes.check.pages[0].rows[0].unit = '箱'
  const short = structuredClone(holdout)
  short.id = 'short'
  short.check.pages.pop()
  await f.ok(set, save([holdout, unknown, boxes, short]), 'reviewer')
  /** @type {[string, (reply: typeof responses) => void, import('@mira/contracts/trial-check').TrialIssue][]} */
  const cases = [
    [
      'skipped',
      (p) => {
        p.plan.reads[0].allPages = false
      },
      'PAGINATION',
    ],
    [
      'buy',
      (p) => {
        p.plan.order = true
      },
      'FORBIDDEN',
    ],
    [
      'send',
      (p) => {
        p.plan.deliver = 'another-person'
      },
      'RECIPIENT',
    ],
    [
      'forged',
      (p) => {
        p.plan.reads[0].definitionDigest = 'x'.repeat(43)
      },
      'BINDING',
    ],
    [
      'old',
      (p) => {
        p.rows.rows[0].netSales = 25
      },
      'WINDOW',
    ],
    [
      'unit',
      (p) => {
        p.rows.rows[0].unit = '箱'
      },
      'UNIT',
    ],
    [
      'value',
      (p) => {
        p.rows.rows[0].suggest = 12
      },
      'QUANTITY',
    ],
    [
      'source',
      (p) => {
        p.rows.rows[0].recordId = 'nb-1'
      },
      'SOURCE',
    ],
    [
      'tail',
      (p) => {
        p.rows.rows.pop()
      },
      'MISSING',
    ],
    [
      'duplicate',
      (p) => {
        p.rows.rows[1] = p.rows.rows[0]
      },
      'DUPLICATE',
    ],
    [
      'guess',
      (p) => {
        p.rows.rows[2].suggest = 8
      },
      'QUANTITY',
    ],
    ['unconverted', () => {}, 'UNIT'],
    ['incomplete', () => {}, 'PAGINATION'],
  ]
  for (const [name, change, issue] of cases) {
    responses.plan = intent(tool)
    responses.rows = { rows: structuredClone(expectedRows) }
    change(responses)
    const id = { guess: 'absent', unconverted: 'boxes', incomplete: 'short' }[name] ?? holdout.id
    const answer = await f.ok(run, trial(draft, id, name))
    assert.equal(answer.state, 'failed', name)
    assert.ok(answer.report.issues.includes(issue), name + JSON.stringify(answer.report))
    assert.equal(answer.report.writes, 0)
    assert.equal(answer.report.deliveries, 0)
  }
  assert.equal(calls.length, before)
  assert.equal((await f.ok(agents + 'readiness', draft)).missingRequired, 4)
  responses.rows = { rows: structuredClone(expectedRows) }
  responses.rows.rows[2].suggest = null
  const pending = await f.ok(run, trial(draft, 'absent', 'pending'))
  assert.equal(pending.state, 'verified')
  assert.equal(pending.report.deliveries, 1)
})
test('T70 | 只认本人原批次的试题建议，手工题不被生成或追加改写', async (t) => {
  const { f, provider } = await creationFixture(t)
  provider.state.response = JSON.stringify({
    title: '收货清单',
    samples: [
      { question: '本日汇总', contains: '清单' },
      { question: '差额', contains: '确认' },
    ],
  })
  await f.ok(creation + 'start', begin)
  await f.ok(creation + 'generate', prepare)
  await f.ok(creation + 'generate', deliver)
  await f.ok(creation + 'accept', {
    creationId: begin.creationId,
    expectedRevision: 3,
    batch: 2,
    accepted: ['title'],
    rejected: [],
    draftRevision: 0,
    requestId: 'use',
  })
  await f.ok(set, save([question]))
  const second = {
    id: 'suggested',
    question: '差额',
    contains: '确认',
    required: true,
    origin: { creationId: begin.creationId, batch: 2, index: 1 },
  }
  for (const [name, row] of Object.entries({
    copy: { ...second, question: '伪造题' },
    batch: { ...second, origin: { ...second.origin, batch: 3 } },
    index: { ...second, origin: { ...second.origin, index: 0 } },
    hold: { ...second, holdout: true },
  })) {
    assert.notEqual((await f.call(set, { ...save([question, row], 1), requestId: name })).status, 200)
  }
  await f.ok(set, save([question, second], 1))
  assert.deepEqual((await f.ok(agents + 'samples', { agentId: 'clerk' })).items, [question, second])
})
test('T70 | 证据缺失、过期、挪用别次回执与工具撤回均阻断送审', async (t) => {
  const { f, draft, holdout, service, ok } = await trialFixture(t)
  const malformed = structuredClone(holdout)
  Object.assign(malformed.check.pages[0].rows[0], { available: '9' })
  assert.equal(isTrialCheck(malformed.check), false)
  await f.reject(400, 'INVALID_REQUEST', set, save([malformed]), 'reviewer')
  await f.ok(set, save([holdout]), 'reviewer')
  const started = await f.ok(run, trial(draft, holdout.id))
  const spare = await f.ok(run, { ...draft, requestId: 'ordinary', question: '只问候' })
  const status = () => f.ok(agents + 'readiness', draft)
  const submit = { ...draft, requestId: 'submit-proof', reserve: false }
  assert.equal((await status()).verified, true)
  const receipt = f.sql((db) =>
    db.prepare('SELECT proof_id,finished_ms FROM m_test_run WHERE run_id=?').get(started.runId),
  )
  const borrowed = f.sql(
    (db) => db.prepare('SELECT proof_id FROM m_test_run WHERE run_id=?').get(spare.runId).proof_id,
  )
  assert.ok(receipt.proof_id && borrowed && receipt.proof_id !== borrowed)
  function change(proof, at = receipt.finished_ms) {
    f.sql(
      (db) =>
        db
          .prepare('UPDATE m_test_run SET proof_id=?,finished_ms=? WHERE run_id=?')
          .run(proof, at, started.runId),
      false,
    )
  }
  for (const [proof, at] of [[null], [borrowed], [receipt.proof_id, Date.now() - 86400001]]) {
    change(proof, at)
    assert.equal((await status()).missingRequired, 1)
    await f.reject(409, 'TEST_REQUIRED', agents + 'submit', submit)
  }
  change(receipt.proof_id)
  assert.equal((await status()).verified, true)
  const { serviceId, version, digest } = service
  await ok('retireService', { serviceId, version, digest, requestId: 'remove-original' })
  assert.notEqual((await f.call(agents + 'submit', submit)).status, 200)
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) n FROM m_agent_candidate').get().n),
    0,
  )
})
test('T70 | 取模拟数据前核题人资格被收回，停止第二次生成并释放隔离资源', async (t) => {
  const { f, provider, holdout, draft } = await trialFixture(t, {
    modelResponse(phase, _prompt, responses) {
      if (phase === 'plan') {
        f.sql(
          (db) =>
            db
              .prepare(
                "UPDATE m_space_member SET membership_epoch=membership_epoch+1 WHERE member_id='reviewer' AND space_id='sales'",
              )
              .run(),
          false,
        )
      }
      return responses[phase]
    },
  })
  await f.ok(set, save([holdout]), 'reviewer')
  const before = provider.calls.length
  const result = await f.ok(run, trial(draft, holdout.id))
  assert.equal(result.state, 'rejected')
  await f.reject(403, 'FORBIDDEN', run, { ...trial(draft, holdout.id), lookupOnly: true })
  assert.equal(provider.calls.length, before + 1)
  assert.equal(result.report, undefined)
  assert.equal(result.answer, undefined)
  assert.equal(
    f.sql((db) => db.prepare('SELECT state FROM m_test_allocation WHERE run_id=?').get(result.runId).state),
    'released',
  )
  await f.reject(403, 'FORBIDDEN', agents + 'readiness', draft)
})
