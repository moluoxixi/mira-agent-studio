import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isCatalogHealth,
  isDescriptionReview,
  isReviewPage,
  isTermPage,
} from '@mira/contracts/catalog-maintenance'
import { db03Fixture } from './db03-fixture.mjs'
import { testPlan } from './db03-matching.mjs'
import { agentId, agents, allow, journey, readyRelease } from './db03-journey.mjs'
import { onboard, form, publishInput, proposal } from '../authorization/onboarding.mjs'
import { random } from '../authorization/support.mjs'

const base = '/api/v1/capabilities/'
const terms = base + 'terms'
const review = base + 'reviewDescription'
const describe = base + 'describe'
const capabilities = ['capabilities', 'catalogops']

test('T72 | 原匹配人反馈精确到建议和缺项，去重后不改词表、不回放失权结果', async (t) => {
  const { f, ok, submit, publish } = await testPlan(t, true, {
    capabilities: ['catalogops'],
    setup(f) {
      for (const actor of ['admin', 'reader']) allow(f, actor, 'creation', 'feedback')
      allow(f, 'admin', 'capabilities', 'terms')
    },
  })
  const released = await publish()
  const chosen = await submit()
  assert.equal(chosen.state, 'ready')
  const feedback = '/api/v1/creation/feedback'
  const pin = { creationId: chosen.creationId, planId: chosen.planId }
  const list = { ...pin, action: 'list' }
  const { requirementId, ref, digest } = chosen.selections[0]
  const input = {
    ...pin,
    action: 'record',
    requirementId,
    ref,
    digest,
    expectedRevision: chosen.revision,
    requestId: 'feedback',
    reason: 'scope',
  }
  const glossary = await f.ok(terms, { action: 'list' })
  await f.reject(403, 'FORBIDDEN', feedback, list, 'reviewer')
  assert.notEqual((await f.call(feedback, input, 'reader')).status, 200)
  assert.notEqual((await f.call(feedback, input, 'admin', 'store')).status, 200)
  await f.reject(400, 'INVALID_REQUEST', feedback, { ...input, term: '可售' })
  await f.reject(409, 'REVISION_CONFLICT', feedback, { ...input, expectedRevision: chosen.revision + 1 })
  await f.reject(404, 'NOT_VISIBLE', feedback, { ...input, digest: 'other' })
  await f.reject(404, 'NOT_VISIBLE', feedback, {
    ...input,
    ref: { ...ref, serviceVersion: ref.serviceVersion + 1 },
  })
  const item = { requirementId, kind: ref.kind, reason: 'scope' }
  const receipt = { ...item, planId: pin.planId, revision: chosen.revision }
  const check = { ...input, lookupOnly: true }
  await f.reject(409, 'DELIVERY_UNKNOWN', feedback, check)
  assert.deepEqual((await f.ok(feedback, list)).items, [])
  assert.deepEqual(await f.ok(feedback, input), receipt)
  assert.deepEqual(await f.ok(feedback, input), receipt)
  assert.deepEqual(await f.ok(feedback, check), receipt)
  assert.deepEqual(await f.ok(feedback, { ...input, requestId: 'another' }), receipt)
  await f.reject(409, 'SUBMISSION_CONFLICT', feedback, { ...input, reason: 'fields' })
  await f.reject(409, 'REVISION_CONFLICT', feedback, { ...input, requestId: 'new', reason: 'fields' })
  assert.deepEqual(await f.ok(feedback, list), {
    planId: pin.planId,
    revision: chosen.revision,
    items: [item],
    unmet: 0,
    estimatedE8: chosen.costE8,
  })
  assert.deepEqual(await f.ok(terms, { action: 'list' }), glossary)
  const { serviceId, version } = released
  await ok('retireService', { serviceId, version, digest: released.digest, requestId: 'retire' })
  for (const body of [list, input, check]) assert.notEqual((await f.call(feedback, body)).status, 200)
  const next = await submit({ requestId: 'no-provider' })
  const gap = next.gaps[0]
  const missing = {
    creationId: next.creationId,
    planId: next.planId,
    action: 'record',
    requirementId: gap.requirementId,
    expectedKind: gap.expectedKind,
    expectedRevision: next.revision,
    requestId: 'missing',
    reason: 'missed',
  }
  const checkMissing = { ...missing, lookupOnly: true }
  await f.reject(409, 'DELIVERY_UNKNOWN', feedback, checkMissing)
  const recorded = await f.ok(feedback, missing)
  assert.equal(recorded.reason, 'missed')
  assert.deepEqual(await f.ok(feedback, checkMissing), recorded)
  const current = await f.ok(feedback, { ...list, planId: next.planId })
  assert.equal(current.unmet, next.gaps.length)
  assert.equal(current.items.length, 1)
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_catalog_feedback').get().n),
    2,
  )
})
const setup = (f) => {
  for (const user of ['admin', 'reviewer']) allow(f, user, 'capabilities', 'reviewDescription describe')
  allow(f, 'reader', 'capabilities', 'describe')
  allow(f, 'reviewer', 'agents', 'list')
}
const changes = (f, space) =>
  f.sql((db) =>
    db
      .prepare(
        'SELECT sequence, kind, revision FROM m_catalog_change WHERE tenant_id=? AND space_id=? ORDER BY sequence',
      )
      .all('north', space)
      .map((r) => [r.sequence, r.kind, r.revision]),
  )

test('T72 | 词表按企业和当前空间分权保留同名异义，翻页按原身份与水位复核', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['content', ...capabilities] })
  allow(f, 'admin', 'capabilities', 'terms')
  allow(f, 'reader', 'capabilities', 'aliases')
  allow(f, 'reviewer', 'capabilities', 'repair')
  f.config.tenants[1].members[0].permissions.push('capabilities.terms')
  await f.start()
  const list = { action: 'list' }
  const term = {
    requestId: 'global',
    action: 'save',
    scope: 'enterprise',
    term: '可售',
    definition: '库存扣减待发货数量',
    expectedRevision: 0,
    reason: '企业库存口径',
  }
  await f.reject(403, 'FORBIDDEN', terms, list, 'reviewer')
  await f.reject(403, 'FORBIDDEN', base + 'repair', { action: 'status' })
  await f.reject(503, 'CAPABILITY_UNAVAILABLE', base + 'repair', { action: 'status' }, 'reviewer')
  await f.reject(403, 'FORBIDDEN', terms, term, 'reader')
  await f.reject(400, 'INVALID_REQUEST', terms, { ...term, tenant: 'south' })
  await f.reject(400, 'INVALID_REQUEST', terms, { ...term, term: '可\u202e售' })
  const checkTerm = { ...term, lookupOnly: true }
  await f.reject(409, 'DELIVERY_UNKNOWN', terms, checkTerm)
  await f.reject(400, 'INVALID_REQUEST', terms, { ...term, lookupOnly: false })
  await f.reject(403, 'FORBIDDEN', terms, checkTerm, 'reader')
  const receipt = await f.ok(terms, term)
  assert.deepEqual(await f.ok(terms, checkTerm), receipt)
  assert.deepEqual(receipt, { revision: 1, state: 'active', scope: 'enterprise', term: '可售' })
  assert.deepEqual(await f.ok(terms, term), receipt)
  await f.reject(409, 'SUBMISSION_CONFLICT', terms, { ...term, definition: '错写' })
  await f.reject(409, 'REVISION_CONFLICT', terms, { ...term, requestId: 'other' })
  const alias = { ...term, requestId: 'local', scope: 'space', definition: '扣除预留' }
  await f.reject(403, 'FORBIDDEN', terms, alias)
  await f.ok(terms, alias, 'reader')
  await f.ok(terms, { ...alias, requestId: 'store', definition: '货架实存' }, 'reader', 'store')
  const sales = await f.ok(terms, list)
  assert.ok(isTermPage(sales))
  assert.deepEqual(
    sales.items.map((r) => r.definition),
    [term.definition, alias.definition],
  )
  assert.ok(sales.items.every((r) => r.ambiguous))
  const store = await f.ok(terms, list, 'reader', 'store')
  assert.deepEqual(
    store.items.map((r) => r.definition),
    [term.definition, '货架实存'],
  )
  assert.deepEqual(await f.ok(terms, list, 'southAdmin'), { items: [] })
  const first = await f.ok(terms, { ...list, pageSize: 1 })
  const next = { ...list, pageToken: first.nextPageToken }
  assert.ok(isTermPage(first))
  assert.equal(first.items.length, 1)
  assert.deepEqual((await f.ok(terms, next)).items, [sales.items[1]])
  await f.reject(400, 'INVALID_REQUEST', terms, next, 'reader')
  await f.reject(400, 'INVALID_REQUEST', terms, next, 'admin', 'store')
  await f.reject(400, 'INVALID_REQUEST', terms, { ...next, pageToken: next.pageToken + 'x' })
  const retire = {
    action: 'retire',
    scope: 'space',
    term: '可售',
    requestId: 'close',
    reason: '统一定义',
    expectedRevision: 1,
  }
  await f.ok(terms, retire, 'reader')
  await f.reject(409, 'REVISION_CONFLICT', terms, next)
  assert.ok((await f.ok(terms, list)).items.every((r) => !r.ambiguous))
  assert.ok((await f.ok(terms, list, 'reader', 'store')).items.every((r) => r.ambiguous))
  assert.deepEqual(changes(f, '@tenant'), [[1, 'term', 1]])
  assert.deepEqual(changes(f, 'sales'), [
    [1, 'term', 1],
    [2, 'term', 2],
  ])
  assert.deepEqual(changes(f, 'store'), [[1, 'term', 1]])
  await f.stop()
  await f.start()
  assert.deepEqual(await f.ok(terms, list, 'reader', 'store'), store)
})

test('T72 | 描述复核拒绝自审、跨空间及旧修订，驳回保留上一核准版，撤权后原号也不可见', async (t) => {
  const { f } = await journey(t, {
    capabilities: [...capabilities, 'catalog'],
    setup(f) {
      setup(f)
      allow(f, 'admin', 'capabilities', 'repair search')
    },
  })
  const { version, basisId } = await readyRelease(f, { target: 'store' })
  const ref = { kind: 'agent', id: agentId, version }
  const read = { action: 'read', ref }
  await f.reject(403, 'FORBIDDEN', review, read, 'reader')
  await f.reject(404, 'NOT_VISIBLE', review, read, 'admin', 'store')
  await f.reject(404, 'NOT_VISIBLE', review, { ...read, ref: { ...ref, basisId } }, 'admin', 'store')
  const prior = await f.ok(describe, ref)
  const original = await f.ok(review, read)
  assert.ok(isDescriptionReview(original))
  assert.equal(original.sourceTitle, prior.definition.title)
  const base = { ref, sourceRevision: original.sourceRevision, expectedRevision: 0 }
  const propose = {
    ...base,
    action: 'propose',
    title: '仓储差异检查',
    reason: '说明适用场景',
    requestId: 'propose',
  }
  await f.reject(400, 'INVALID_REQUEST', review, { ...propose, fields: ['secret'] })
  await f.reject(409, 'REVISION_CONFLICT', review, {
    ...propose,
    sourceRevision: original.sourceRevision + 1,
  })
  assert.deepEqual(await f.ok(review, propose), { state: 'pending', revision: 1 })
  assert.deepEqual(await f.ok(describe, ref), prior)
  const approval = {
    ...base,
    expectedRevision: 1,
    action: 'approve',
    requestId: 'approve',
    reason: '与发布版一致',
  }
  assert.equal((await f.ok(review, read)).review.own, true)
  assert.equal((await f.ok(review, read, 'reviewer')).review.own, false)
  await f.reject(403, 'FORBIDDEN', review, approval)
  await f.reject(409, 'REVISION_CONFLICT', review, { ...approval, expectedRevision: 0 }, 'reviewer')
  const checkApproval = { ...approval, lookupOnly: true }
  await f.reject(409, 'DELIVERY_UNKNOWN', review, checkApproval, 'reviewer')
  const accepted = await f.ok(review, approval, 'reviewer')
  assert.deepEqual(await f.ok(review, checkApproval, 'reviewer'), accepted)
  assert.deepEqual(accepted, { state: 'approved', revision: 2 })
  assert.deepEqual(await f.ok(review, approval, 'reviewer'), accepted)
  const approved = { ...prior, description: { title: propose.title, revision: 2 } }
  assert.deepEqual(await f.ok(describe, ref), approved)
  const search = { purpose: 'author', query: propose.title, requestId: 'find-approved' }
  const matches = await f.ok('/api/v1/capabilities/search', search)
  assert.deepEqual(matches.items, [approved])
  await f.ok(review, { ...propose, requestId: 'second', expectedRevision: 2, title: '错误修订' })
  assert.deepEqual(await f.ok(describe, ref), approved)
  await f.ok(
    review,
    { ...approval, action: 'reject', expectedRevision: 3, requestId: 'reject', reason: '不符合实际' },
    'reviewer',
  )
  assert.deepEqual(await f.ok(describe, ref), approved)
  const result = await f.ok(review, read)
  assert.ok(isDescriptionReview(result))
  assert.equal(result.review.decisionReason, '不符合实际')
  assert.deepEqual(result.approved, approved.description)
  assert.deepEqual(changes(f, 'sales'), [[1, 'description', 2]])
  const repair = '/api/v1/capabilities/repair'
  const run = {
    action: 'rebuild',
    requestId: 'before-stop',
    reason: '复核公开描述',
    expectedRevision: (await f.ok(repair, { action: 'status' })).revision,
  }
  assert.equal((await f.ok(repair, run)).processed, 1)
  await f.ok(agents + 'withdraw', { agentId, expectedRevision: version, requestId: 'stop' })
  await f.reject(409, 'REVISION_CONFLICT', repair, run)
  await f.reject(409, 'REVISION_CONFLICT', repair, { ...run, lookupOnly: true })
  const before = await f.ok(repair, { action: 'status' })
  const after = await f.ok(repair, {
    action: 'rebuild',
    requestId: 'clean',
    reason: '撤回后清理索引',
    expectedRevision: before.revision,
  })
  assert.equal(after.cleaned, 0)
  f.sql((db) => {
    const key = ['north', approved.capabilityId]
    assert.equal(
      db
        .prepare('SELECT COUNT(*) n FROM m_catalog_document WHERE tenant_id=? AND capability_id=?')
        .get(...key).n,
      0,
    )
    assert.ok(
      db.prepare('SELECT COUNT(*) n FROM m_catalog_cleanup WHERE tenant_id=? AND capability_id=?').get(...key)
        .n > 0,
    )
  })
  assert.equal((await f.ok('/api/v1/capabilities/search', search)).total, 0)
  await f.reject(404, 'NOT_VISIBLE', review, approval, 'reviewer')
  await f.reject(404, 'NOT_VISIBLE', review, checkApproval, 'reviewer')
  await f.reject(404, 'NOT_VISIBLE', review, read)
  await f.reject(404, 'NOT_VISIBLE', describe, ref)
})

test('T72 | 定向修复只汇总获准来源，重放不多做工作，私有记录不从水位或重复数推断', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['content', ...capabilities, 'catalog'] })
  for (const user of ['admin', 'reviewer']) allow(f, user, 'capabilities', 'describe repair')
  await f.start()
  const path = base + 'repair'
  const status = { action: 'status' }
  await f.reject(403, 'FORBIDDEN', path, status, 'reader')
  for (const [space, id] of [
    ['sales', 'one'],
    ['sales', 'two'],
    ['store', 'other'],
  ]) {
    const ref = { id, requestId: 'new-' + id }
    await f.ok(
      '/api/v1/souls/save',
      { ...ref, title: '门店现货', body: '仅有权者可查看', expectedRevision: 0 },
      'admin',
      space,
    )
    await f.ok('/api/v1/souls/publish', { ...ref, expectedRevision: 1 }, 'admin', space)
  }
  const before = await f.ok(path, status)
  assert.ok(isCatalogHealth(before))
  const input = {
    action: 'rebuild',
    requestId: 'fix',
    expectedRevision: before.revision,
    reason: '补齐当前空间',
  }
  await f.reject(400, 'INVALID_REQUEST', path, { ...input, targetSpace: 'store' })
  const lookup = { ...input, lookupOnly: true }
  await f.reject(409, 'DELIVERY_UNKNOWN', path, lookup)
  const receipt = await f.ok(path, input)
  assert.deepEqual(await f.ok(path, lookup), receipt)
  assert.ok(isCatalogHealth(receipt))
  assert.deepEqual(await f.ok(path, input), receipt)
  await f.reject(409, 'REVISION_CONFLICT', path, { ...input, requestId: 'new-fix' })
  const sales = await f.ok(path, status)
  assert.deepEqual(
    [sales.backlog, sales.processed, sales.duplicates, sales.watermark, sales.head],
    [0, 2, 1, 2, 2],
  )
  const store = await f.ok(path, status, 'admin', 'store')
  assert.equal(store.backlog + store.processed, 1)
  assert.equal(store.duplicates, 0)
  const count = () =>
    f.sql(
      (db) =>
        db
          .prepare("SELECT COUNT(*) n FROM m_catalog_work WHERE tenant_id='north' AND target_space='sales'")
          .get().n,
    )
  assert.equal(count(), 1)
  f.sql(
    (db) =>
      db
        .prepare(
          "UPDATE m_catalog_vector SET digest='damaged' WHERE work_key IN (SELECT work_key FROM m_catalog_work WHERE tenant_id='north' AND target_space='sales')",
        )
        .run(),
    false,
  )
  assert.equal((await f.ok(path, status)).invalid, 2)
  const recover = { ...input, requestId: 'recover', expectedRevision: sales.revision }
  const fixed = await f.ok(path, recover)
  assert.deepEqual([fixed.processed, fixed.invalid, fixed.cleaned], [2, 0, 1])
  assert.deepEqual(await f.ok(path, recover), fixed)
  assert.equal(count(), 1)
  f.config.tenants[0].catalogIndex = { maxVectors: 4 }
  await f.start()
  const release = await f.ok(path, status)
  const reloaded = await f.ok(path, { ...input, requestId: 'quota', expectedRevision: release.revision })
  assert.deepEqual([reloaded.processed, reloaded.invalid], [2, 0])
  assert.equal(count(), 1)
  const hidden = await f.ok(path, status, 'reviewer')
  for (const key of [
    'backlog',
    'processed',
    'duplicates',
    'missing',
    'cleaned',
    'invalid',
    'watermark',
    'head',
  ])
    assert.equal(hidden[key], 0, key)
})

test('T72 | 待复核队列先核来源，按提交人与类型分开，换人、换空间或核准后不可沿用旧页', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['content', ...capabilities] })
  for (const actor of ['admin', 'reader', 'reviewer'])
    allow(f, actor, 'capabilities', 'describe reviewDescription')
  allow(f, 'reviewer', 'souls', 'list')
  await f.start()
  for (let i = 0; i < 21; i++) {
    const id = 'pending-' + i,
      requestId = 'publish-' + i
    await f.ok('/api/v1/souls/save', {
      id,
      title: '初稿' + i,
      body: '正文不可直接披露',
      expectedRevision: 0,
      requestId,
    })
    await f.ok('/api/v1/souls/publish', { id, expectedRevision: 1, requestId })
    await f.ok(review, {
      action: 'propose',
      ref: { kind: 'soul', id, version: 1 },
      expectedRevision: 0,
      sourceRevision: 1,
      title: '核对可售' + i,
      reason: '补充用途',
      requestId,
    })
  }
  const query = { action: 'pending', mine: false, kind: 'all' }
  assert.deepEqual(await f.ok(review, query), { items: [] })
  assert.deepEqual(await f.ok(review, query, 'reader'), { items: [] })
  assert.deepEqual(await f.ok(review, { ...query, kind: 'skill' }, 'reviewer'), { items: [] })
  const first = await f.ok(review, query, 'reviewer')
  assert.ok(isReviewPage(first))
  assert.equal(first.items.length, 20)
  assert.ok(first.nextPageToken)
  assert.doesNotMatch(JSON.stringify(first), /正文不可|actor|proposer/)
  const mine = await f.ok(review, { ...query, mine: true })
  assert.deepEqual(mine.items, first.items)
  const next = { ...query, pageToken: first.nextPageToken }
  assert.equal((await f.ok(review, next, 'reviewer')).items.length, 1)
  await f.reject(400, 'INVALID_REQUEST', review, next, 'reader')
  await f.reject(403, 'FORBIDDEN', review, next, 'reviewer', 'store')
  await f.reject(
    400,
    'INVALID_REQUEST',
    review,
    { ...query, mine: true, pageToken: mine.nextPageToken },
    'admin',
    'store',
  )
  await f.reject(400, 'INVALID_REQUEST', review, { ...next, kind: 'soul' }, 'reviewer')
  const { ref, sourceRevision, revision: expectedRevision } = first.items[0]
  await f.ok(
    review,
    { action: 'approve', ref, sourceRevision, expectedRevision, requestId: 'approve', reason: '核对通过' },
    'reviewer',
  )
  await f.reject(409, 'REVISION_CONFLICT', review, next, 'reviewer')
  const current = await f.ok(review, query, 'reviewer')
  assert.equal(current.items.length, 20)
  assert.equal(current.nextPageToken, undefined)
})

test('T72 | 第 101 条损坏时跨页续修，正确投影与原处理台账不重复写入', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['content', ...capabilities, 'catalog'] })
  allow(f, 'admin', 'capabilities', 'describe repair search')
  await f.start()
  for (let i = 0; i < 101; i++) {
    const ref = { id: 'audit-' + i, requestId: 'new-' + i }
    await f.ok('/api/v1/souls/save', { ...ref, title: '核对库存' + i, body: '复查记录', expectedRevision: 0 })
    await f.ok('/api/v1/souls/publish', { ...ref, expectedRevision: 1 })
  }
  const advance = async (requestId) =>
    f.ok(base + 'search', { requestId, query: '核对库存', purpose: 'browse', pageSize: 1 })
  await advance('a')
  await advance('b')
  const path = base + 'repair'
  const status = () => f.ok(path, { action: 'status' })
  assert.equal((await status()).processed, 101)
  const rows = () =>
    f.sql((db) =>
      db
        .prepare('SELECT capability_id,indexed_ms,work_key FROM m_catalog_document ORDER BY capability_id')
        .all(),
    )
  const original = rows()
  assert.equal(original.length, 101)
  f.sql(
    (db) =>
      db
        .prepare('UPDATE m_catalog_vector SET payload=? WHERE work_key=?')
        .run(Buffer.from('bad'), original.at(-1).work_key),
    false,
  )
  const broken = await status()
  assert.equal(broken.invalid, 1)
  const repaired = await f.ok(path, {
    action: 'rebuild',
    requestId: 'next',
    reason: '仅处理损坏项',
    expectedRevision: broken.revision,
  })
  assert.equal(repaired.invalid, 1)
  await f.stop()
  await f.start()
  await advance('resume')
  const result = await status()
  assert.deepEqual([result.invalid, result.processed, result.cleaned], [0, 101, 1])
  assert.deepEqual(rows().slice(0, 100), original.slice(0, 100))
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_catalog_work').get().n),
    101,
  )

  // Simulate a committed revocation while the delivery stream is stalled.
  // With no live rows, the repair cursor must still continue past 100 copies.
  f.sql(
    (db) =>
      db
        .prepare(
          "UPDATE m_capability SET state='revoked',revision=revision+1 WHERE tenant_id=? AND target_space=?",
        )
        .run('north', 'sales'),
    false,
  )
  const visible = await f.ok(path, {
    action: 'rebuild',
    requestId: 'revoked',
    reason: '清理撤回副本',
    expectedRevision: result.revision,
  })
  assert.deepEqual([visible.processed, visible.cleaned, visible.head], [0, 0, 0])
  assert.ok(rows().length <= 1)
  const page = await advance('resume-cleanup')
  assert.equal(page.total, 0)
  assert.deepEqual(rows(), [])
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_catalog_vector').get().n),
    0,
  )
})

test('T72 | 网关工具仅核准文案，动作、风险、字段、版本与审批策略均不被覆盖', async (t) => {
  const { f, ok } = await onboard(t, {
    capabilities,
    setup(f) {
      setup(f)
      allow(f, 'reviewer', 'enterprise', 'read')
      allow(f, 'reader', 'capabilities', 'reviewDescription')
    },
  })
  const receipt = await ok('publishService', publishInput(await ok('verifyTools', form())))
  const ref = {
    kind: 'tool',
    id: proposal.name,
    version: proposal.routeRevision,
    serviceId: 'branches',
    serviceVersion: 1,
  }
  const counts = () =>
    f.sql((db) =>
      db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM m_capability) AS facts,
        (SELECT COUNT(*) FROM m_capability_delivery) AS deliveries,
        (SELECT COUNT(*) FROM m_capability_event) AS events`,
        )
        .get(),
    )
  const before = counts()
  const missing = {
    ref,
    action: 'propose',
    sourceRevision: 1,
    expectedRevision: 0,
    reason: '只核对原回执',
    title: '从未提交',
    requestId: 'missing',
    lookupOnly: true,
  }
  await f.reject(400, 'INVALID_REQUEST', review, { ...missing, lookupOnly: false })
  await f.reject(409, 'DELIVERY_UNKNOWN', review, missing)
  assert.deepEqual(counts(), before)
  const prior = await f.ok(describe, ref)
  const { sourceRevision } = await f.ok(review, { action: 'read', ref })
  const base = { ref, sourceRevision, reason: '按服务发布版核对', expectedRevision: 0, requestId: 'tool' }
  const propose = { ...base, action: 'propose', title: '核对可售库存' }
  for (const patch of [
    { effect: 'write' },
    { fields: [] },
    { approval: false },
    { definition: { action: 'stock.write' } },
  ])
    await f.reject(400, 'INVALID_REQUEST', review, { ...propose, ...patch })
  await f.ok(review, propose)
  const approval = { ...base, action: 'approve', expectedRevision: 1 }
  await f.reject(404, 'NOT_VISIBLE', review, approval, 'reviewer')
  const approved = await f.ok(review, approval, 'reader')
  const check = { ...approval, lookupOnly: true }
  assert.deepEqual(await f.ok(review, check, 'reader'), approved)
  assert.deepEqual(await f.ok(describe, ref), {
    ...prior,
    description: { title: propose.title, revision: 2 },
  })
  await ok('retireService', {
    requestId: random(),
    serviceId: 'branches',
    version: 1,
    digest: receipt.digest,
  })
  const priorDelivery = counts()
  await f.reject(404, 'NOT_VISIBLE', review, check, 'reader')
  assert.deepEqual(counts(), priorDelivery)
  await f.reject(404, 'NOT_VISIBLE', review, { action: 'read', ref })
  await f.reject(404, 'NOT_VISIBLE', describe, ref)
})
