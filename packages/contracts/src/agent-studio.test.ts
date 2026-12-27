import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isDraftContent,
  isAgentSamples,
  isEditorOptions,
  isAgentReview,
  isReviewItem,
  type ReviewItem,
} from './agent-studio.ts'

test('编辑器拒绝不完整或跨边界的选择、正文、题集和审核回执', () => {
  const model = { id: 'base', version: 1, preferred: true }
  const options = { models: [model], environments: [] }
  assert.ok(isEditorOptions(options))
  assert.ok(!isEditorOptions({ ...options, models: [model, { ...model, id: 'other' }] }))
  const draft = { title: '未完成', revision: 1, config: {} }
  assert.ok(isDraftContent(draft))
  assert.ok(!isDraftContent({ ...draft, config: { prompt: '角色', soul: model } }))
  assert.ok(!isDraftContent({ ...draft, config: { model: { id: 'base', version: 0 } } }))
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
    tools: ['submit_outbound'],
  }
  assert.ok(isReviewItem(item))
  assert.ok(isReviewItem({ ...item, tools: ['purchase_fulfillment'] }))
  assert.ok(!isReviewItem({ ...item, tools: ['purchase_fulfillment'], votesRequired: 1 }))
  assert.ok(!isReviewItem({ ...item, inventoryReviewers: 1 }))
  assert.ok(isReviewItem({ ...item, inventoryReviewers: 1, tools: ['submit_outbound', 'stock_lookup'] }))
  assert.ok(!isReviewItem({ ...item, inventoryReviewers: 2, tools: ['submit_outbound', 'stock_lookup'] }))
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
