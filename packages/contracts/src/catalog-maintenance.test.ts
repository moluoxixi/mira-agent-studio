import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isCatalogHealth,
  isDescriptionReview,
  isFeedbackInput,
  isFeedbackPage,
  isFeedbackReceipt,
  isRepairInput,
  isReviewInput,
  isReviewPage,
  isReviewQueue,
  isTermInput,
  isTermPage,
} from './catalog-maintenance.ts'

const change = { reason: '核对范围', requestId: 'action-1', expectedRevision: 0 }

test('T72 待审清单只接受本地来源，拒绝错型筛选、重复条目与不完整翻页', () => {
  const filter = { action: 'pending', kind: 'all', mine: false }
  const pageToken = 'a'.repeat(64) + '_items'
  assert.ok(isReviewQueue({ ...filter, pageToken }))
  for (const extra of [{ mine: 'false' }, { kind: 'service' }, { pageToken: 'items' }, { actor: 'admin' }])
    assert.equal(isReviewQueue({ ...filter, ...extra }), false)
  const pending = {
    capabilityId: 'b'.repeat(64),
    ref: { kind: 'skill', id: 'count', version: 2 },
    title: '可售件数',
    sourceTitle: '库存',
    revision: 1,
    sourceRevision: 2,
    reason: '说明库存口径',
  }
  assert.ok(isReviewPage({ items: [pending] }))
  assert.equal(isReviewPage({ items: [pending, pending] }), false)
  assert.equal(isReviewPage({ items: [pending], nextPageToken: pageToken }), false)
  const full = Array.from({ length: 20 }, (_, i) => ({
    ...pending,
    capabilityId: i.toString(16).padStart(64, '0'),
    ref: { ...pending.ref, id: 'count-' + i },
  }))
  assert.ok(isReviewPage({ items: full, nextPageToken: pageToken }))
  for (const extra of [
    { ref: { kind: 'service', id: 'other', version: 1 } },
    { revision: 0 },
    { actor: 'admin' },
  ])
    assert.equal(isReviewPage({ items: [{ ...pending, ...extra }] }), false)
})

test('T72 匹配反馈以确切的建议或缺项为目标，拒绝混合目标、跨主体字段和重复统计', () => {
  const batch = { creationId: 'c1', planId: 'p1' }
  const common = {
    ...batch,
    action: 'record',
    requirementId: 'r1',
    expectedRevision: 1,
    requestId: 'f',
    reason: 'scope',
  }
  const ref = { kind: 'tool', id: 'check', version: 2, serviceId: 'stores', serviceVersion: 3 }
  const target = { ...common, ref, digest: 'approved' }
  assert.ok(isFeedbackInput(target))
  assert.ok(isFeedbackInput({ ...target, lookupOnly: true }))
  assert.equal(isFeedbackInput({ ...target, lookupOnly: false }), false)
  assert.equal(isFeedbackInput({ ...batch, action: 'list', lookupOnly: true }), false)
  assert.ok(isFeedbackInput({ ...common, expectedKind: 'tool', reason: 'missed' }))
  assert.ok(isFeedbackInput({ ...batch, action: 'list' }))
  for (const extra of [
    { expectedKind: 'tool' },
    { actor: 'other' },
    { reason: 'overwrite' },
    { expectedRevision: 0 },
    { digest: '' },
    { ref: { ...ref, serviceVersion: 0 } },
  ])
    assert.equal(isFeedbackInput({ ...target, ...extra }), false)
  const item = { requirementId: 'r1', kind: 'tool', reason: 'fields' }
  assert.ok(isFeedbackReceipt({ ...item, planId: 'p1', revision: 1 }))
  const page = { planId: 'p1', revision: 1, unmet: 1, estimatedE8: 10, items: [item] }
  assert.ok(isFeedbackPage(page))
  assert.equal(isFeedbackPage({ ...page, items: [item, item] }), false)
  assert.equal(isFeedbackPage({ ...page, items: [{ ...item, actor: 'private' }] }), false)
})

test('T72 仅当前身份指定的词表范围可写，拒绝隐形字符、空词条和额外参数', () => {
  const save = { ...change, action: 'save', scope: 'enterprise', term: '可售', definition: '扣除预留' }
  assert.ok(isTermInput(save))
  assert.ok(isTermInput({ ...save, lookupOnly: true }))
  assert.equal(isTermInput({ ...save, lookupOnly: false }), false)
  for (const extra of [
    { scope: 'other' },
    { spaceId: 'x' },
    { term: '可\u202e售' },
    { term: '  ' },
    { title: '改写' },
    { definition: '' },
    { requestId: 'x y' },
    { expectedRevision: -1 },
    { action: 'retire' },
  ])
    assert.equal(isTermInput({ ...save, ...extra }), false)
  assert.ok(isTermInput({ action: 'list', pageSize: 0 }))
  assert.equal(isTermInput({ action: 'list', pageToken: 'abc' }), false)
  const row = {
    term: save.term,
    definition: save.definition,
    scope: save.scope,
    revision: 1,
    state: 'active',
    ambiguous: true,
  }
  assert.ok(isTermPage({ items: [row] }))
  assert.equal(isTermPage({ items: [{ ...row, state: 'retired' }] }), false)
  assert.equal(isTermPage({ items: [{ ...row, privateKey: 'unknown' }] }), false)
})

test('T72 描述修订只接受确切版本和业务文案，审批与修复命令有独立形状', () => {
  const ref = { kind: 'skill', id: 'shipping', version: 4 }
  const propose = { ...change, action: 'propose', ref, title: '核对发货范围', sourceRevision: 3 }
  assert.ok(isReviewInput(propose))
  assert.ok(isReviewInput({ ...propose, lookupOnly: true }))
  assert.equal(isReviewInput({ ...propose, lookupOnly: false }), false)
  for (const extra of [
    { ref: { ...ref, space: 'sales' } },
    { sourceRevision: 0 },
    { title: '  ' },
    { fields: [] },
    { digest: 'fake' },
    { action: 'approve' },
    { approval: true },
  ])
    assert.equal(isReviewInput({ ...propose, ...extra }), false)
  const result = {
    revision: 1,
    sourceRevision: 3,
    sourceTitle: '发货',
    review: { title: propose.title, reason: change.reason, own: false, state: 'pending' },
  }
  assert.ok(isDescriptionReview(result))
  assert.equal(isDescriptionReview({ ...result, approved: { title: '未核实', revision: 8 } }), false)
  assert.equal(
    isDescriptionReview({ ...result, review: { ...result.review, decisionReason: '误核准' } }),
    false,
  )
  const repair = { ...change, action: 'rebuild' }
  assert.ok(isRepairInput(repair))
  assert.ok(isRepairInput({ ...repair, lookupOnly: true }))
  assert.equal(isRepairInput({ action: 'status', lookupOnly: true }), false)
  assert.equal(isRepairInput({ ...repair, lookupOnly: 'true' }), false)
  assert.equal(isRepairInput({ ...repair, tenant: 'other' }), false)
  assert.equal(isRepairInput({ ...repair, action: 'status' }), false)
  const status = {
    revision: 3,
    backlog: 2,
    invalid: 0,
    missing: 0,
    duplicates: 0,
    processed: 1,
    cleaned: 0,
    watermark: 1,
    head: 3,
    checkedMs: 1,
    costE8: 0,
  }
  assert.ok(isCatalogHealth(status))
  assert.equal(isCatalogHealth({ ...status, missing: -1 }), false)
  assert.equal(isCatalogHealth({ ...status, titles: ['private'] }), false)
})
