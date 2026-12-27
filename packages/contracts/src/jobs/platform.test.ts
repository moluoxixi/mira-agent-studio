import assert from 'node:assert/strict'
import test from 'node:test'
import { confirmedRoute, isJobDetail, type JobDetail } from './platform.ts'
import { isAgentPath, isGrant, type AgentPath } from '../platform.ts'

test('T11/T26 首问固定代付空间、同意状态和指定收件范围', () => {
  const offer: AgentPath = {
    agentId: 'shop',
    basisId: 'offer',
    title: '盘点',
    version: 1,
    revision: 4,
    expiresMs: 400,
    payer: 'sponsor',
    sponsorSpace: 'finance',
    sponsorship: 'approved',
    purpose: 'chat',
    targetKind: 'space',
    target: 'store',
    fields: ['text', 'deliver'],
    state: 'active',
  }
  const first = { agentId: offer.agentId, basisId: offer.basisId, selection: offer }
  assert.ok(isAgentPath(offer))
  assert.ok(confirmedRoute(first, offer))
  for (const patch of [{ sponsorSpace: 'other' }, { sponsorship: 'revoked' }, { fields: ['text'] }])
    assert.ok(!confirmedRoute(first, { ...offer, ...patch }))
  for (const status of ['pending', 'revoked'] as const) {
    const row = { ...offer, sponsorship: status }
    assert.ok(isGrant({ ...row, author: 'author', digest: 'a'.repeat(64) }))
    assert.ok(!confirmedRoute({ ...first, selection: row }, row))
  }
  for (const patch of [
    { sponsorSpace: undefined },
    { sponsorSpace: 'store' },
    { sponsorSpace: 'bad/path' },
    { sponsorship: 'other' },
    { payer: 'source' },
    { payer: 'consumer' },
    { purpose: 'staff' },
    { purpose: 'delegate' },
    { targetKind: 'member' },
  ])
    assert.ok(!isAgentPath({ ...offer, ...patch }))
  for (const purpose of ['staff', 'delegate', 'a2a'])
    assert.ok(isAgentPath({ ...offer, purpose, targetKind: 'member', fields: ['text'] }))
  const direct: AgentPath = {
    agentId: 'shop',
    basisId: 'offer',
    title: '盘点',
    version: 1,
    revision: 4,
    expiresMs: 400,
    payer: 'source',
    purpose: 'chat',
    targetKind: 'space',
    target: 'store',
    fields: ['text'],
    state: 'active',
  }
  assert.ok(confirmedRoute({ ...first, selection: direct }, direct))
  assert.ok(!isAgentPath({ ...direct, sponsorSpace: 'finance' }))
  assert.ok(!isAgentPath({ ...direct, sponsorship: 'approved' }))
})

test('只显示当前任务的办理步骤、预约时间、原件和可复核引用', () => {
  const task: JobDetail = {
    jobId: 'j',
    attemptId: 'a',
    agentId: 'sales',
    sessionId: 's',
    basisId: 'b',
    round: 1,
    version: 1,
    revision: 2,
    updatedMs: 2,
    state: 'waiting',
    tool: 'purchase_fulfillment',
    purchaseStep: 'ship',
    callId: 'call',
    operationId: 'order',
    text: '按清单办理',
  }
  assert.ok(isJobDetail(task))
  assert.ok(isJobDetail({ ...task, state: 'scheduled', due: 999 }))
  assert.ok(!isJobDetail({ ...task, state: 'scheduled' }))
  assert.ok(!isJobDetail({ ...task, tool: 'get_outbound' }))
  assert.ok(!isJobDetail({ ...task, operationId: '../order' }))
  assert.ok(!isJobDetail({ ...task, retryable: 'yes' }))
  assert.ok(!isJobDetail({ ...task, state: 'succeeded' }))
  const file = { fileId: 'file', name: '库存.csv', mediaType: 'text/csv', size: 1, digest: 'a'.repeat(64) }
  const source = { citationId: 'ref', title: '入库凭证' }
  assert.ok(isJobDetail({ ...task, files: [file], citations: [source] }))
  assert.ok(!isJobDetail({ ...task, files: [file, file] }))
  assert.ok(!isJobDetail({ ...task, files: [{ ...file, name: '../库存.csv' }] }))
  assert.ok(!isJobDetail({ ...task, files: [{ ...file, digest: 'wrong' }] }))
  assert.ok(!isJobDetail({ ...task, citations: [source, source] }))
  assert.ok(!isJobDetail({ ...task, citations: [{ ...source, citationId: 'etc?' }] }))
})
