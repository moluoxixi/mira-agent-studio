import assert from 'node:assert/strict'
import test from 'node:test'
import { warehouseBinding } from '../tool-binding.ts'
import { confirmedRoute, isJobDetail, type JobDetail } from './platform.ts'
import { isAgentPath, isGrant, isJob, type AgentPath } from '../platform.ts'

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
  const read = warehouseBinding('stock_lookup', 'workbench', 'sales')
  const write = warehouseBinding('submit_outbound', 'workbench', 'sales')
  const selection = { ...offer, tools: [read, write] }
  const bound = { ...first, selection }
  assert.ok(confirmedRoute(bound, { ...selection }))
  assert.ok(!isAgentPath({ ...selection, tools: [read, { ...read, grantRevision: 2 }] }))
  for (const tools of [[read], [write, read], [{ ...read, grantRevision: 2 }, write]])
    assert.ok(!confirmedRoute(bound, { ...selection, tools }))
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

test('T76 只有待发送的库存读取或登记工具可以携带取消标记', () => {
  const ready = {
    jobId: 'job',
    sessionId: 'chat',
    attemptId: 'first',
    agentId: 'inventory',
    basisId: 'binding',
    revision: 1,
    round: 1,
    version: 1,
    updatedMs: 1,
    state: 'ready',
    tool: 'stock_lookup',
    cancelReadyRead: true,
  } as const
  const key = 'A'.repeat(43) + '-' + 'b'.repeat(43)
  for (const tool of ['stock_lookup', 'stock_availability', key]) assert.ok(isJob({ ...ready, tool }))
  for (const tool of [
    undefined,
    'get_outbound',
    'submit_outbound',
    'purchase_fulfillment',
    key.slice(1),
    'a'.repeat(87),
  ])
    assert.ok(!isJob({ ...ready, tool }))
  assert.ok(!isJob({ ...ready, state: 'succeeded' }))
})
