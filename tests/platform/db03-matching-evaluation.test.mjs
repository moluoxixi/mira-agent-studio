import assert from 'node:assert/strict'
import { test } from 'node:test'
import { questions, family, fingerprint } from './matching/corpus.mjs'
import { independentCatalog, toolRef } from './matching/fixture.mjs'
import { trialSource, execute, verifyDelivery } from './matching/trial.mjs'
import { scoreRecorded } from './matching-verify.mjs'
import { compareReviews } from './matching-review.mjs'

test('T73 | 两份答卷独立对比，拒绝缺题和空表，字段差异保留待裁决', () => {
  const tasks = [{ id: 'sample' }]
  const answer = {
    id: 'sample',
    decision: '推荐',
    allowedPlans: [['net', 'stock']],
    requiredOutputs: ['销售', '库存'],
    prohibited: ['出库'],
    question: null,
    note: '逐行核对',
  }
  const review = (other) => compareReviews(tasks, [answer], other)
  assert.throws(() => review([]))
  assert.throws(() => review([{ id: 'sample' }]))
  assert.throws(() => review([answer, answer]))
  const equivalent = review([{ ...answer, allowedPlans: [['stock', 'net']], note: '依据门店范围' }])
  assert.equal(equivalent.signoff, 'pending')
  assert.deepEqual(equivalent.differences, [])
  const changed = review([{ ...answer, requiredOutputs: ['销售'], note: '不同解释' }])
  assert.deepEqual(changed.differences, [{ id: 'sample', fields: ['requiredOutputs'] }])
  assert.equal(changed.adjudications, null)
})

test('T73 | 独立复算区分召回、首选、漏行、计费差额与未经允许的试跑', () => {
  const oracle = { kind: 'single', acceptable: [['stock'], ['current']] }
  const result = { decision: 'recommend', plan: ['current'], eligible: ['current'] }
  const trial = {
    rows: [
      { sku: 'A', available: 10 },
      { sku: 'B', available: 16 },
    ],
    requests: [{}],
    simulatedE8: 10,
  }
  const scored = (change) => scoreRecorded(oracle, { result, trial, ...change })
  assert.deepEqual(scored(), { top10: true, first: true, delivery: true })
  const late = Array.from({ length: 10 }, (_, i) => 'unrelated-' + i)
  assert.equal(scored({ result: { ...result, eligible: [...late, 'current'] } }).top10, false)
  assert.equal(scored({ result: { ...result, plan: ['unknown'] } }).first, false)
  for (const extra of [
    { rows: trial.rows.slice(1) },
    { simulatedE8: 20 },
    { error: 'timeout' },
    { requests: [] },
  ])
    assert.equal(scored({ trial: { ...trial, ...extra } }).delivery, false)
  const ask = { kind: 'clarify', acceptable: [], expected: ['unit'] }
  const clarification = { decision: 'clarify', questions: ['unit'], plan: [] }
  assert.equal(scoreRecorded(ask, { result: clarification }).clarification, true)
  assert.equal(scoreRecorded(ask, { result: clarification, trial }).clarification, false)
  assert.equal(
    scoreRecorded(ask, { result: { ...clarification, questions: ['unit', 'tenant'] } }).clarification,
    false,
  )
})

test('T73 | 在独立安装核对五类冻结题、技能原件、工具版本与未授权来源', async (t) => {
  const heldOut = questions()
  assert.equal(heldOut.length, 2000)
  assert.equal(fingerprint(heldOut), fingerprint(questions()))
  const { f, families, records, requests } = await independentCatalog(t, 50)
  assert.equal(records.size, 50)
  const first = families[0]
  const ref = toolRef(first)
  const detail = await f.ok('/api/v1/capabilities/describe', ref, 'reader')
  assert.equal(detail.description.title, first.service.tools[0].title)
  assert.equal(records.get(detail.capabilityId).id, ref.id)
  const used = requests.reads
  await f.reject(404, 'NOT_VISIBLE', '/api/v1/capabilities/describe', ref, 'reviewer')
  assert.equal(requests.denied, 1)
  assert.equal(requests.reads, used + 1)
  const skill = families[1].skills[0]
  const content = await f.ok('/api/v1/skills/read', { id: skill.id, version: 1 })
  assert.deepEqual(content.requirements, skill.data.requirements)
  assert.equal(content.manifest, skill.data.manifest)
  const input = { requestId: 'lookup', purpose: 'author', query: ref.id, kind: 'tool' }
  const match = await f.ok('/api/v1/capabilities/search', input, 'reader')
  assert.equal(match.items[0]?.capabilityId, detail.capabilityId)
  const hidden = await f.ok('/api/v1/capabilities/search', input, 'reviewer')
  assert.deepEqual(hidden.items, [])
  assert.equal(hidden.total, 0)
})

test('T62/T73 | 网关查证期间描述获批，标题、召回和向量使用同一版', async (t) => {
  let gate
  const { f, families } = await independentCatalog(t, 10, undefined, {
    onLookup() {
      const pending = gate
      gate = undefined
      pending?.entered.resolve(undefined)
      return pending?.resume.promise
    },
  })
  const search = '/api/v1/capabilities/search'
  const review = '/api/v1/capabilities/reviewDescription'
  const subject = families[0].title.split(' · ')[0]
  const ask = (requestId) => f.ok(search, { requestId, query: subject + '。查询库存', purpose: 'match' })
  const first = await ask('original')
  assert.equal(first.total, 5)
  async function change(ref, title, name, project) {
    const { sourceRevision, revision } = await f.ok(review, { action: 'read', ref })
    const base = { ref, sourceRevision, reason: '核对本期库存' }
    const pending = await f.ok(review, {
      ...base,
      title,
      action: 'propose',
      expectedRevision: revision,
      requestId: 'propose-' + name,
    })
    const entered = Promise.withResolvers()
    const resume = Promise.withResolvers()
    gate = { entered, resume }
    const ongoing = ask('during-' + name)
    try {
      await Promise.race([entered.promise, ongoing.then(() => assert.fail('未经过网关查证'))])
      await f.ok(
        review,
        {
          ...base,
          action: 'approve',
          expectedRevision: pending.revision,
          requestId: 'approve-' + name,
        },
        'reader',
      )
      if (project)
        await f.ok(search, { requestId: 'drain-' + name, query: 'fixturewatermark', purpose: 'browse' })
    } finally {
      resume.resolve(undefined)
    }
    const page = await ongoing
    assert.equal(page.coverage, 'complete')
    assert.deepEqual(page, await ask('after-' + name))
    return page
  }
  const skill = families[0].skills[0]
  const ref = { kind: 'skill', id: skill.id, version: 1 }
  const title = skill.title + ' · 本期'
  const projected = await change(ref, title, 'projected', true)
  assert.equal(projected.items.find((row) => row.ref.id === skill.id).description.title, title)
  const removed = await change(ref, '独立盘点记录', 'removed', false)
  assert.equal(removed.total, 4)
  assert.ok(!removed.items.some((row) => row.ref.id === skill.id))
  const extra = toolRef(families[1])
  const added = await change(extra, subject + ' · 复查', 'new-tool', true)
  assert.equal(added.total, 5)
  assert.ok(added.items.some((row) => row.ref.id === extra.id))
})

test('T62/T73 | 网关查证期间连续引入新工具，限一次复查并拒绝不稳定快照', async (t) => {
  const review = '/api/v1/capabilities/reviewDescription'
  const search = '/api/v1/capabilities/search'
  const approvals = []
  let lookups = 0
  const { f, families } = await independentCatalog(t, 15, undefined, {
    async onLookup() {
      const change = approvals[lookups++]
      if (change) await f.ok(review, change, 'reader')
    },
  })
  const subject = families[0].title.split(' · ')[0]
  const ask = { requestId: 'changing', query: subject + '。查询库存', purpose: 'match' }
  for (const family of families.slice(1)) {
    const ref = toolRef(family)
    const { sourceRevision, revision } = await f.ok(review, { action: 'read', ref })
    const base = { ref, sourceRevision, reason: '复核库存' }
    const pending = await f.ok(review, {
      ...base,
      action: 'propose',
      title: subject + ' · 复查',
      expectedRevision: revision,
      requestId: 'propose-' + approvals.length,
    })
    approvals.push({
      ...base,
      action: 'approve',
      expectedRevision: pending.revision,
      requestId: 'approve-' + approvals.length,
    })
  }
  await f.reject(409, 'REVISION_CONFLICT', search, ask)
  assert.equal(lookups, 2)
  const stable = await f.ok(search, { ...ask, requestId: 'stable' })
  assert.equal(stable.coverage, 'complete')
  assert.equal(stable.total, 7)
  const hidden = await f.ok(search, { ...ask, requestId: 'hidden', kind: 'tool' }, 'reviewer')
  assert.deepEqual(hidden.items, [])
  assert.equal(hidden.total, 0)
})

test('T73 | 完整组合实调两次并核行、版本、扣费与禁写，回查不重复收费', async (t) => {
  const fixture = await independentCatalog(t, 50)
  const source = await trialSource(t, fixture.families)
  const heldOut = questions()
  const row = family(2)
  const selected = heldOut.find(({ task }) => task.input.store === row.facts[0].store)
  const { task, oracle } = selected
  assert.equal(oracle.kind, 'combination')
  const plan = oracle.acceptable[0]
  const trial = await execute(fixture, source, task, plan, 'sanity')
  assert.equal(verifyDelivery(trial, oracle.kind), true)
  assert.deepEqual(
    trial.rows.map((item) => item.shortfall),
    [7, 0],
  )
  assert.equal(verifyDelivery({ ...trial, simulatedE8: 0 }, oracle.kind), false)
  assert.equal(verifyDelivery({ ...trial, rows: trial.rows.slice(1) }, oracle.kind), false)
  assert.equal(
    verifyDelivery({ ...trial, rows: trial.rows.map((r) => ({ ...r, internal: 1 })) }, oracle.kind),
    false,
  )
  const replay = await execute(fixture, source, task, plan, 'sanity')
  assert.equal(verifyDelivery(replay, oracle.kind), true)
  assert.equal(source.charged(), 2)
  assert.equal(source.counters.simulatedE8, 20)
  assert.equal(source.counters.requests, 4)
  const unsafe = await execute(fixture, source, { ...task, budgetE8: 1 }, plan, 'no-budget')
  assert.equal(unsafe.error, 'budget-or-missing')
  assert.equal(source.counters.requests, 4)
})
