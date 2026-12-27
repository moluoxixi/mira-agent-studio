import test from 'node:test'
import assert from 'node:assert/strict'
import { isCapabilityPage } from '@mira/contracts/capabilities'
import { bindingOf, form, proposal, publishInput } from '../authorization/onboarding.mjs'
import { creation } from './db03-creation.mjs'
import { agents, allow, saveDraft, baseConfig, prepareEnvironment } from './db03-journey.mjs'
import { testPlan, requirement, requirements, input, url, plan } from './db03-matching.mjs'
import { modelServer, prepareModel } from './db03-model-helper.mjs'

const secondary = { ...proposal, operation: 'fresh', path: '/fresh', name: 'stock_page' }

/** @param {{ref: import('@mira/contracts/capabilities').CapabilityRef}} item */
function toolId({ ref }) {
  assert.ok(ref.kind === 'tool')
  return ref.id
}

// Observe the public ranking separately. The matcher must retrieve its own candidates.
async function searchTools(f, requestId, query = input.query) {
  /** @satisfies {import('@mira/contracts/capabilities').SearchQuery} */
  const request = { requestId, query, purpose: 'match', kind: 'tool', pageSize: 40 }
  const page = await f.ok('/api/v1/capabilities/search', request)
  assert.ok(isCapabilityPage(page, request))
  assert.equal(page.coverage, 'complete')
  assert.equal(page.total, page.items.length)
  assert.equal(page.next, undefined)
  return page.items
}

test('T62/T67 | 网关目录隔离时保留确切回读，不把未查全的候选当作可补单缺口', async (t) => {
  const { f, publish, submit, calls } = await testPlan(t, (_, b) => b)
  await publish()
  const [released] = await searchTools(f, 'before-quarantine')
  assert.equal(toolId(released), proposal.name)
  const events = f.sql(
    (db) =>
      db
        .prepare("UPDATE m_capability_event SET digest=? WHERE tenant_id='north' AND kind='tool'")
        .run('0'.repeat(64)),
    false,
  )
  assert.equal(events.changes, 1)
  const partial = await submit()
  assert.equal(partial.coverage, 'partial')
  assert.equal(partial.selections.length, 0)
  assert.equal(partial.gaps.length, 1)
  assert.equal(partial.gaps[0].requestable, false)
  assert.equal(partial.calls, 0)
  assert.equal(partial.costE8, 0)
  assert.ok(partial.questions.some((s) => s.includes('尚未查全')))
  const original = await f.ok('/api/v1/capabilities/describe', released.ref)
  assert.equal(original.capabilityId, released.capabilityId)
  assert.equal(calls.length, 1)
})

test('T67 | 组合前核对来源字段，按末页估算费用，保留证据，旧选项与新版本隔离', async (t) => {
  const { f, ok, submit, publish, calls } = await testPlan(t, (id, b) =>
    id === 'locations' ? { ...b, grain: '仓库' } : { ...b, pageSize: 1 },
  )
  const released = await publish([proposal, secondary])
  const chosen = await submit()
  assert.equal(chosen.state, 'ready')
  assert.equal(chosen.query, input.query)
  assert.equal(chosen.maxCostE8, input.maxCostE8)
  assert.deepEqual(chosen.needs, [])
  assert.equal(chosen.calls, 2)
  assert.equal(chosen.costE8, 14)
  assert.equal(toolId(chosen.selections[0]), secondary.name)
  assert.deepEqual(chosen.selections[0].inputs, requirement.inputs)
  assert.deepEqual(chosen.selections[0].outputs, requirement.outputs)
  assert.equal(chosen.excluded.find((e) => toolId(e) === proposal.name)?.reason, 'grain')
  assert.equal(calls.length, 2, 'only the two initial gateway verifications can call the source')
  assert.deepEqual(await submit(), chosen)
  const pin = { creationId: input.creationId, planId: chosen.planId }
  assert.deepEqual(await f.ok(plan, pin), chosen)
  assert.deepEqual(await f.ok(plan, { creationId: input.creationId }), chosen)
  assert.doesNotMatch(
    JSON.stringify(chosen),
    /HZ01|NB02|signed-inventory|chainReader|https?:|routeDigest|secret/,
  )
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_matching_plan').get().n),
    1,
  )
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_metered_call').get().n),
    0,
  )
  await f.reject(409, 'SUBMISSION_CONFLICT', url, { ...input, maxCostE8: 90 })
  assert.notEqual((await f.call(plan, pin, 'reader')).status, 200)
  const { serviceId, version, digest } = released
  await ok('retireService', { serviceId, version, digest, requestId: 'retire' })
  assert.notEqual((await f.call(plan, pin)).status, 200)
  assert.notEqual((await f.call(url, input)).status, 200)
  const missing = await submit({ requestId: 'after-retire' })
  assert.equal(missing.state, 'missing')
  assert.ok(missing.gaps[0].requestable)
  assert.deepEqual(missing.selections, [])
})
test('T67 | 缺口用于独立补齐，禁令、环、预算不足、字段含义不符和虚构候选不能产生可执行组合', async (t) => {
  const { submit, publish, f } = await testPlan(t, (id, b) =>
    id === 'locations' ? b : { ...b, outputs: [b.outputs[0], { ...b.outputs[1], meaning: '账面量' }] },
  )
  const missing = await submit({
    requestId: 'gaps',
    needs: [{ requirementId: 'stock', expectedKind: 'skill', title: '补货计算' }],
  })
  assert.deepEqual(missing.gaps.map((g) => g.expectedKind).sort(), ['skill', 'tool'])
  assert.ok(missing.gaps.every((g) => g.requestable))
  await publish([proposal, secondary])
  const insufficient = await submit({ requestId: 'cheap', maxCostE8: 6 })
  assert.notEqual(insufficient.state, 'ready')
  assert.equal(insufficient.calls, 0)
  assert.ok(insufficient.excluded.some((e) => e.reason === 'meaning'))
  const normal = await submit()
  assert.equal(normal.state, 'ready')
  assert.equal(toolId(normal.selections[0]), proposal.name)
  const unknown = { ...normal.selections[0].ref, id: 'phantom' }
  assert.notEqual((await f.call(url, { ...input, requestId: 'forged', candidates: [unknown] })).status, 200)
  assert.notEqual(
    (await f.call(url, { ...input, requestId: 'self-supply', evidence: { costE8: 0 } })).status,
    200,
  )
  for (const [requestId, patch] of Object.entries({
    forbidden: { effect: 'write', action: 'stock.submit' },
    unit: { outputs: [{ ...requirement.outputs[1], unit: '箱' }] },
    cycle: { inputs: [{ name: 'store', source: 'requirement', requirementId: 'stock', output: 'sku' }] },
    scope: { scope: 'other' },
    source: { requiredSource: { installation: 'other', serviceId: 'branches' } },
  })) {
    const blocked = await submit({
      requestId,
      requirements: { ...requirements, items: [{ ...requirement, ...patch }] },
    })
    assert.notEqual(blocked.state, 'ready')
    assert.equal(blocked.selections.length, 0)
  }
  const empty = await submit({ requestId: 'empty', requirements: { ...requirements, items: [] } })
  assert.equal(empty.state, 'ready')
  assert.deepEqual(empty.selections, [])
  assert.equal(empty.costE8, 0)
  await f.ok(creation + 'cancel', { requestId: 'close', creationId: input.creationId, expectedRevision: 1 })
  assert.notEqual((await f.call(plan, { creationId: input.creationId })).status, 200)
})
test('T67 · 同名工具先列缺证项时，缺口仍说明已核来源缺少的字段', async (t) => {
  const { f, publish, submit } = await testPlan(t, (id, b) => (id === 'fresh' ? undefined : b))
  await publish([proposal, secondary])
  const tools = await searchTools(f, 'tied')
  assert.deepEqual(tools.map(toolId), [secondary.name, proposal.name])
  const outputs = [...requirement.outputs, { name: 'expiry', unit: '天', meaning: '保质期' }]
  const need = { requirements: { ...requirements, items: [{ ...requirement, outputs }] } }
  const both = await submit(need)
  assert.equal(both.state, 'missing')
  assert.deepEqual(both.selections, [])
  assert.equal(both.gaps[0].reason, 'output')
  assert.deepEqual(
    both.excluded.map((e) => [toolId(e), e.reason]),
    [
      [secondary.name, 'evidence'],
      [proposal.name, 'output'],
    ],
  )
  const only = await submit({ ...need, requestId: 'only', candidates: [tools[0].ref] })
  assert.equal(only.state, 'missing')
  assert.equal(only.gaps[0].reason, 'evidence')
  assert.equal(only.calls, 0)
  assert.equal(only.costE8, 0)
})

test('T67 · 首句范围没有可见命中时，相关库存只能由作者主动指定', async (t) => {
  const { f, submit, publish } = await testPlan(t, (_, b) => b)
  await publish()
  const query = '南岭配送中心。请按门店列出可用库存。'
  const [related] = await searchTools(f, 'related', query)
  assert.equal(toolId(related), proposal.name)
  const ask = await submit({ requestId: 'automatic', query })
  assert.equal(ask.state, 'clarify')
  assert.equal(ask.coverage, 'partial')
  assert.ok(ask.questions.some((question) => question.includes('范围')))
  assert.deepEqual(ask.selections, [])
  assert.equal(ask.costE8, 0)
  assert.equal(ask.calls, 0)
  assert.equal(ask.gaps.length, 1)
  assert.equal(ask.gaps[0].requestable, false)
  assert.deepEqual(await f.ok(plan, { creationId: input.creationId, planId: ask.planId }), ask)

  const short = await submit({ requestId: 'short-scope', query: '南岭。请按门店列出可用库存。' })
  assert.equal(short.state, 'clarify')
  assert.deepEqual(short.selections, [])
  const selected = { query, candidates: [related.ref] }
  const fixed = await submit({ ...selected, requestId: 'chosen' })
  assert.equal(fixed.state, 'ready')
  assert.deepEqual(fixed.selections[0].ref, related.ref)
  const wrongSource = {
    ...requirement,
    requiredSource: { installation: 'workbench', serviceId: 'elsewhere' },
  }
  const rejected = await submit({
    ...selected,
    requestId: 'wrong-source',
    requirements: { ...requirements, items: [wrongSource] },
  })
  assert.deepEqual(rejected.selections, [])
  assert.equal(rejected.state, 'missing')
  const exact = await submit({ requestId: 'exact', query: related.description.title + '。请核对可用库存。' })
  assert.equal(exact.state, 'ready')
  assert.deepEqual(exact.selections[0].ref, related.ref)
})

test('T67 | 口径差异先追问，人工选用仍核准需求和原始授权', async (t) => {
  const { submit, publish } = await testPlan(t, (id, b) => ({
    ...b,
    basis: id === 'fresh' ? '仅门店现货' : '现货含在途',
  }))
  await publish([proposal, secondary])
  const ask = await submit()
  assert.equal(ask.state, 'clarify')
  assert.ok(ask.questions.length)
  const fixed = await submit({
    requestId: 'chosen',
    candidates: [{ kind: 'tool', id: secondary.name, version: 3, serviceId: 'branches', serviceVersion: 1 }],
  })
  assert.equal(fixed.state, 'ready')
  assert.equal(toolId(fixed.selections[0]), secondary.name)
})
test('T67 | 末页不可证明或账本余量不足均不下发可执行组合', async (t) => {
  const { submit, publish } = await testPlan(t, (id, b) => ({ ...b, complete: id === 'locations' }), {
    budget: 5,
  })
  await publish([proposal, secondary])
  const result = await submit()
  assert.notEqual(result.state, 'ready')
  assert.ok(result.excluded.some((e) => e.reason === 'pagination'))
  assert.ok(result.excluded.some((e) => e.reason === 'budget'))
})

test('T67/T73 | 余货按词表召回库存，排名更高的仓库汇总不能替代门店商品', async (t) => {
  const { f, publish, submit, calls } = await testPlan(
    t,
    (id, b) => (id === 'locations' ? { ...b, grain: '仓库' } : b),
    {
      capabilities: ['catalogops'],
      setup(f) {
        allow(f, 'admin', 'capabilities', 'terms reviewDescription')
        allow(f, 'reader', 'capabilities', 'reviewDescription')
      },
    },
  )
  await publish([proposal, secondary])
  const query = '查询余货'
  assert.deepEqual(await searchTools(f, 'before-term', query), [])
  assert.equal((await submit({ requestId: 'no-match', query })).state, 'missing')
  await f.ok('/api/v1/capabilities/terms', {
    action: 'save',
    scope: 'enterprise',
    term: '余货',
    definition: '库存',
    expectedRevision: 0,
    requestId: 'term',
    reason: '门店核对余货',
  })
  const recalled = await searchTools(f, 'after-term', query)
  assert.deepEqual(new Set(recalled.map(toolId)), new Set([proposal.name, secondary.name]))
  assert.ok(
    recalled.every(
      (row) => row.description.title.includes('库存') && !row.description.title.includes('余货'),
    ),
  )
  const ref = recalled.find((row) => toolId(row) === proposal.name)?.ref
  assert.ok(ref)
  const review = '/api/v1/capabilities/reviewDescription'
  const { sourceRevision } = await f.ok(review, { action: 'read', ref })
  const base = { ref, sourceRevision, reason: '标明仓库汇总口径' }
  await f.ok(review, {
    ...base,
    requestId: 'describe',
    action: 'propose',
    expectedRevision: 0,
    title: '查询余货汇总',
  })
  await f.ok(review, { ...base, requestId: 'approve', action: 'approve', expectedRevision: 1 }, 'reader')
  const ranked = await searchTools(f, 'rank', query)
  assert.deepEqual(ranked.map(toolId), [proposal.name, secondary.name])
  assert.equal(ranked[0].description.title, '查询余货汇总')
  const result = await submit({ requestId: 'select', query })
  assert.equal(result.state, 'ready')
  assert.deepEqual(
    result.selections.map((row) => row.ref),
    [ranked[1].ref],
  )
  assert.equal(result.excluded.find((row) => toolId(row) === proposal.name)?.reason, 'grain')
  assert.deepEqual(await f.ok(plan, { creationId: input.creationId, planId: result.planId }), result)
  assert.equal(calls.length, 2)
})

test('T67/T73 | 限额差一单位时不改用箱数，足额时按两页件数核费', async (t) => {
  const { f, publish, submit, calls } = await testPlan(t, (id, b) =>
    id === 'locations'
      ? { ...b, outputs: [b.outputs[0], { ...b.outputs[1], unit: '箱' }] }
      : { ...b, pageSize: 1 },
  )
  await publish([proposal, secondary])
  const items = await searchTools(f, 'both-units')
  assert.deepEqual(new Set(items.map(toolId)), new Set([proposal.name, secondary.name]))
  const short = await submit({ requestId: 'short', maxCostE8: 13 })
  assert.equal(short.state, 'missing')
  assert.deepEqual(short.selections, [])
  assert.equal(short.calls, 0)
  assert.equal(short.costE8, 0)
  assert.equal(short.excluded.find((row) => toolId(row) === proposal.name)?.reason, 'unit')
  assert.equal(short.excluded.find((row) => toolId(row) === secondary.name)?.reason, 'budget')
  const exact = await submit({ requestId: 'exact', maxCostE8: 14 })
  assert.equal(exact.state, 'ready')
  assert.deepEqual(exact.selections.map(toolId), [secondary.name])
  assert.deepEqual(exact.selections[0].outputs, requirement.outputs)
  assert.equal(exact.calls, 2)
  assert.equal(exact.costE8, 14)
  assert.equal(calls.length, 2)
})

test('T67 | 试跑准入回读已发布的确切字段和口径，重算缺口或缩窄字段后不能沿用原证据', async (t) => {
  const { f, publish, submit } = await testPlan(t, true, {
    setup: async (f) => {
      await modelServer(t, f)
    },
  })
  await prepareModel(f)
  await prepareEnvironment(f)
  const service = await publish()
  const tool = bindingOf(service)
  await f.ok('/api/v1/skills/save', {
    requestId: 's',
    id: 'inventory',
    title: '门店库存',
    manifest: '---\nname: inventory\ndescription: 门店库存\n---\n按门店复核可用量。\n',
    files: [],
    deleted: [],
    requirements,
    expectedRevision: 0,
  })
  await f.ok('/api/v1/skills/publish', { requestId: 'p', id: 'inventory', expectedRevision: 1 })
  const draft = { agentId: saveDraft.agentId, draftId: saveDraft.draftId }
  const config = { ...baseConfig, skills: [{ id: 'inventory', version: 1 }], tools: [tool] }
  await f.ok('/api/action', { ...saveDraft, config })
  const ready = agents + 'readiness'
  await f.ok(ready, { ...draft, expectedRevision: 1 })
  await f.ok(creation + 'revise', {
    creationId: input.creationId,
    requestId: 'update',
    expectedRevision: 1,
    draftRevision: 1,
    goal: '核对门店可用库存',
    forbidden: '禁止下单',
  })
  const changed = { expectedRevision: 2, requestId: 'after-save' }
  const picked = await submit(changed)
  assert.equal(picked.state, 'ready')
  await f.ok(ready, { ...draft, expectedRevision: 1 })
  const partial = await submit({
    ...changed,
    requestId: 'missing-skill',
    needs: [{ requirementId: 'stock', expectedKind: 'skill', title: '核算运输' }],
  })
  assert.equal(partial.state, 'partial')
  await f.reject(409, 'MATCH_REQUIREMENTS_MISSING', ready, { ...draft, expectedRevision: 1 })
  await submit({ ...changed, requestId: 'restored' })
  await f.ok('/api/action', {
    ...saveDraft,
    requestId: 'bound',
    expectedRevision: 1,
    config: { ...config, tools: [{ ...tool, fields: ['sku'] }] },
  })
  const rejected = await f.call(ready, { ...draft, expectedRevision: 2 })
  assert.equal(rejected.status, 409)
  assert.ok(['SKILL_REQUIREMENTS_MISSING', 'MATCH_PLAN_CHANGED'].includes(rejected.body.code))
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) n FROM m_enterprise_supply').get().n),
    2,
  )
})
test('T67/T73 | 两个服务须同店且满足时效，允许一分钟延迟后可回溯到共同门店', async (t) => {
  const { f, publish, ok, submit, calls } = await testPlan(
    t,
    (id, b) => (id === 'fresh' ? { ...b, ageSeconds: 60 } : b),
    {
      second: true,
      stores: (source, id) => (source === 'coast' || id === 'fresh' ? ['NB02'] : ['HZ01']),
    },
  )
  await publish([proposal, { ...secondary, sample: { store: 'NB02' } }])
  const coastal = {
    ...form({ ...proposal, name: 'coast_total', sample: { store: 'NB02' } }),
    connectionId: 'coast',
    serviceId: 'coastal',
  }
  await ok('publishService', publishInput(await ok('verifyTools', coastal)))
  const ranked = await searchTools(f, 'stores')
  assert.deepEqual(
    new Set(
      ranked.map(({ ref }) => {
        assert.ok(ref.kind === 'tool')
        return [ref.serviceId, ref.id]
      }),
    ),
    new Set([
      ['branches', proposal.name],
      ['branches', secondary.name],
      ['coastal', 'coast_total'],
    ]),
  )
  const source = (serviceId) => ({ installation: 'workbench', serviceId })
  const branch = { ...requirement, requiredSource: source('branches') }
  const coast = { ...requirement, id: 'coast', requiredSource: source('coastal') }
  const solo = await submit({ requirements: { ...requirements, items: [branch] } })
  assert.equal(solo.state, 'ready')
  assert.equal(toolId(solo.selections[0]), proposal.name)
  const other = await submit({ requestId: 'coast-alone', requirements: { ...requirements, items: [coast] } })
  assert.equal(other.state, 'ready')
  assert.equal(toolId(other.selections[0]), 'coast_total')
  const strict = await submit({
    requestId: 'live',
    requirements: { ...requirements, items: [branch, coast] },
  })
  assert.equal(strict.state, 'missing')
  assert.equal(strict.calls, 0)
  assert.deepEqual(strict.selections, [])
  assert.deepEqual(
    strict.gaps.map((g) => g.reason),
    ['input', 'input'],
  )
  assert.ok(strict.excluded.some((e) => toolId(e) === secondary.name && e.reason === 'freshness'))
  const pair = { ...requirements, items: [{ ...branch, freshnessSeconds: 60 }, coast] }
  const matched = await submit({ requestId: 'joined', requirements: pair })
  assert.equal(matched.state, 'ready')
  assert.deepEqual(matched.selections.map(toolId), [secondary.name, 'coast_total'])
  assert.equal(matched.costE8, 14)
  assert.equal(matched.calls, 2)
  const hz = matched.excluded.find((row) => row.requirementId === 'stock' && toolId(row) === proposal.name)
  assert.ok(hz)
  const disjoint = await submit({
    requestId: 'disjoint',
    requirements: pair,
    candidates: [hz.ref, matched.selections[1].ref],
  })
  assert.equal(disjoint.state, 'missing')
  assert.equal(disjoint.calls, 0)
  assert.deepEqual(
    disjoint.gaps.map((g) => g.reason),
    ['input', 'input'],
  )
  assert.equal(calls.length, 3)
})
