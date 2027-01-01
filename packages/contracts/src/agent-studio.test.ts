import { isToolSet, warehouseBinding } from './tool-binding.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  agentPageSize,
  isAgentListQuery,
  isAgentPage,
  isDraftContent,
  isAgentSamples,
  isEditorOptions,
  isAgentReview,
  isReviewItem,
  type ReviewItem,
} from './agent-studio.ts'

test('T50 草稿与正式版按种类、上限和投影校验，拒绝旧整包、跨种类和多余正文', () => {
  const drafts = { kind: 'drafts' } as const
  const active = { kind: 'versions', state: 'active' } as const
  const draft = { agentId: 'a', draftId: 'd', revision: 1, title: '盘点', sourceVersion: null, changedMs: 1 }
  const release = { agentId: 'a', version: 1, title: '盘点', reviewId: 'r', publishedMs: 1, state: 'active' }
  assert.ok(isAgentListQuery(drafts))
  assert.ok(isAgentListQuery({ ...active, pageToken: 'next', pageSize: 101 }))
  assert.equal(agentPageSize(drafts), 20)
  assert.equal(agentPageSize({ ...active, pageSize: 0 }), 20)
  assert.equal(agentPageSize({ ...active, pageSize: 101 }), 100)
  for (const query of [
    {},
    { ...drafts, state: 'active' },
    { ...active, state: 'withdrawn' },
    { ...active, space: 'other' },
    { ...active, pageToken: '' },
    { ...drafts, pageSize: -1 },
    { ...active, pageSize: 0.5 },
  ])
    assert.ok(!isAgentListQuery(query))
  assert.ok(isAgentPage({ ...drafts, items: [draft], nextPageToken: 'next' }, drafts))
  assert.ok(isAgentPage({ kind: 'versions', items: [release] }, active))
  assert.ok(!isAgentPage({ kind: 'versions', items: [{ ...release, state: 'withdrawn' }] }, active))
  for (const response of [
    { drafts: [draft], versions: [] },
    { ...drafts, items: [], nextPageToken: 'next' },
    { ...drafts, items: [draft], versions: [] },
    { ...drafts, items: [release] },
    { kind: 'versions', items: [draft] },
    { ...drafts, items: [{ ...draft, contentId: 'private' }] },
    { ...drafts, items: [{ ...draft, revision: 0 }] },
    { ...drafts, items: Array(21).fill(draft) },
  ])
    assert.ok(!isAgentPage(response, drafts))
})

test('编辑器拒绝不完整或跨边界的选择、正文、题集和审核回执', () => {
  const model = { id: 'base', version: 1, preferred: true }
  const options = { models: [model], environments: [] }
  assert.ok(isEditorOptions(options))
  assert.ok(!isEditorOptions({ ...options, models: [model, { ...model, id: 'other' }] }))
  const draft = { title: '未完成', revision: 1, config: { tools: [] } }
  assert.ok(isDraftContent(draft))
  assert.ok(!isDraftContent({ ...draft, config: { tools: [], prompt: '角色', soul: model } }))
  assert.ok(!isDraftContent({ ...draft, config: { tools: [], model: { id: 'base', version: 0 } } }))
  assert.ok(!isAgentSamples({ revision: 1, items: [{ id: '', question: 'a', contains: 'a' }] }))
  const review = {
    title: '候选',
    agentId: 'a',
    draftId: 'd',
    author: 'u',
    reviewId: 'r',
    draftRevision: 1,
    revision: 1,
    votesRequired: 2,
    verified: true,
    state: 'pending',
    digest: 'a'.repeat(64),
  }
  assert.ok(isAgentReview(review))
  assert.ok(!isAgentReview({ ...review, votesRequired: 0 }))
  assert.ok(!isAgentReview({ ...review, digest: 'bad' }))
  const item: ReviewItem = {
    ...review,
    delivery: 'whole',
    execution: 'flow',
    knowledge: false,
    collaborators: 1,
    inventoryReviewers: 0,
    canDecide: true,
    votesCast: 1,
    tools: [warehouseBinding('submit_outbound', 'workbench', 'sales')],
  }
  assert.ok(isReviewItem(item))
  assert.ok(
    isReviewItem({ ...item, tools: [warehouseBinding('purchase_fulfillment', 'workbench', 'sales')] }),
  )
  assert.ok(
    !isReviewItem({
      ...item,
      tools: [warehouseBinding('purchase_fulfillment', 'workbench', 'sales')],
      votesRequired: 1,
    }),
  )
  assert.ok(!isReviewItem({ ...item, inventoryReviewers: 1 }))
  assert.ok(
    isReviewItem({
      ...item,
      inventoryReviewers: 1,
      tools: [
        warehouseBinding('submit_outbound', 'workbench', 'sales'),
        warehouseBinding('stock_lookup', 'workbench', 'sales'),
      ],
    }),
  )
  assert.ok(
    !isReviewItem({
      ...item,
      inventoryReviewers: 2,
      tools: [
        warehouseBinding('submit_outbound', 'workbench', 'sales'),
        warehouseBinding('stock_lookup', 'workbench', 'sales'),
      ],
    }),
  )
  assert.ok(!isReviewItem({ ...item, votesRequired: 1 }))
  assert.ok(!isReviewItem({ ...item, votesCast: 3 }))
  assert.ok(!isReviewItem({ ...item, collaborators: 3 }))
  assert.ok(!isReviewItem({ ...item, tools: [] }))
})

import { isAgentPath, isGrant, isDeployment, type AgentPath } from './platform.ts'

test('授权对象、部署修订和试点的回执按范围校验，不能凭不完整数据变更策略', () => {
  const path: AgentPath = {
    basisId: 'b',
    agentId: 'a',
    title: '门店',
    version: 1,
    revision: 3,
    purpose: 'chat',
    payer: 'consumer',
    targetKind: 'space',
    target: 's',
    state: 'active',
    expiresMs: Date.now() + 10000,
    fields: ['text'],
  }
  assert.ok(isAgentPath(path))
  assert.ok(!isAgentPath({ ...path, fields: ['files'] }))
  assert.ok(!isAgentPath({ ...path, fields: ['text', 'text'] }))
  assert.ok(!isAgentPath({ ...path, basisId: 'x/y' }))
  assert.ok(!isAgentPath({ ...path, payer: 'other' }))
  assert.ok(isAgentPath({ ...path, choice: { kind: 'pilot', revision: 1, expiresMs: path.expiresMs } }))
  assert.ok(!isAgentPath({ ...path, choice: { kind: 'pilot', revision: 1 } }))
  assert.ok(!isAgentPath({ ...path, choice: { kind: 'default', revision: 0 } }))
  assert.ok(!isAgentPath({ ...path, choice: { kind: 'only', revision: 2 } }))
  assert.ok(!isGrant(path))
  assert.ok(isGrant({ ...path, author: 'a', digest: 'f'.repeat(64) }))
  const d = { ...path, pilotRevision: 1, defaultRevision: 2, automatic: true }
  assert.ok(isDeployment(d))
  assert.ok(isDeployment({ ...d, activatedMs: 1, stoppedMs: 5, finishUntil: 5 }))
  assert.ok(!isDeployment({ ...d, activatedMs: 0 }))
  assert.ok(!isDeployment({ ...d, activatedMs: 5, stoppedMs: 4, finishUntil: 5 }))
  assert.ok(!isDeployment({ ...d, activatedMs: 1, stoppedMs: 8, finishUntil: 7 }))
  assert.ok(!isDeployment({ ...d, pilotRevision: -1 }))
  assert.ok(!isDeployment({ ...d, pilot: true }))
  assert.ok(isDeployment({ ...d, pilotPaused: true, pilotExpiresMs: path.expiresMs }))
  assert.ok(!isDeployment({ ...d, pilot: true, pilotPaused: true, pilotExpiresMs: path.expiresMs }))
  assert.ok(isDeployment({ ...d, pilot: true, pilotExpiresMs: path.expiresMs }))
  assert.ok(!isDeployment({ ...d, pilot: true, pilotExpiresMs: path.expiresMs + 1 }))
})

test('工具按来源唯一绑定，移除其他工具不会扩大授权或忽略禁用动作', () => {
  const read = warehouseBinding('stock_lookup', 'workbench', 'sales')
  const write = warehouseBinding('submit_outbound', 'workbench', 'sales')
  assert.ok(isToolSet([read, write]))
  assert.ok(isToolSet([read]))
  assert.ok(!isToolSet([read, { ...read, grantRevision: 2 }]))
  assert.ok(!isToolSet([{ ...read, forbidden: [write.policy.action] }, write]))
})
