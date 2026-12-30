import test from 'node:test'
import assert from 'node:assert/strict'
import { isCreationProgress, isCreationReceipt } from './creation.ts'

test('T64 创建回执只含定位信息，建议不能夹带工具、凭据或重写已确认项', () => {
  const receipt = {
    creationId: 'drafting',
    revision: 3,
    draft: { agentId: 'a', draftId: 'd', revision: 0 },
    batch: 2,
    origin: 'call',
  }
  const call = {
    modelId: 'base',
    modelVersion: 1,
    processor: 'local',
    fields: ['goal', 'forbidden'],
    payer: 'author',
    space: 'sales',
    maxE8: 1024,
    expiresMs: 123,
    billing: 'settled',
    amountE8: 10,
  }
  const ready = {
    ...receipt,
    kind: 'agent',
    goal: '汇总数目',
    forbidden: '禁止下单',
    state: 'ready',
    confirmed: ['title'],
    call,
    suggestions: { prompt: '核实后汇总' },
  }
  assert.ok(isCreationReceipt(receipt))
  assert.ok(isCreationProgress(ready))
  assert.ok(!isCreationReceipt({ ...receipt, revision: 0 }))
  for (const change of [
    { suggestions: { title: '已决定的新名称' } },
    { suggestions: { tools: ['submit'] } },
    { state: 'cancelled' },
    { call: { ...call, token: 'private' } },
    { call: { ...call, fields: ['prompt'] } },
    { call: { ...call, maxE8: Number.MAX_SAFE_INTEGER + 1 } },
    { call: { ...call, amountE8: undefined } },
    { call: { ...call, amountE8: -1 } },
    { call: { ...call, billing: 'held' } },
    { batch: 4 },
    { draft: { ...receipt.draft, revision: -1 } },
    { confirmed: ['unknown'] },
  ])
    assert.ok(!isCreationProgress({ ...ready, ...change }))
  const { suggestions, ...progress } = ready
  const { amountE8, ...reserved } = call
  assert.ok(isCreationProgress({ ...progress, state: 'reserved', call: { ...reserved, billing: 'held' } }))
  assert.ok(!isCreationProgress({ ...progress, state: 'reserved' }))
  assert.ok(!isCreationProgress({ ...ready, call: { ...reserved, billing: 'sent' } }))
  assert.ok(!isCreationReceipt(ready))
})

test('MCP 建议只提供有依据的表单字段或待补信息，不能指定连接、凭据、样例或风险', () => {
  const row = {
    creationId: 'mcp',
    revision: 3,
    batch: 2,
    origin: 'call',
    kind: 'mcp',
    goal: 'GET /branches\n输入 store\n返回 sku, available',
    forbidden: '不写入',
    state: 'ready',
    confirmed: [],
    call: {
      modelId: 'basic',
      modelVersion: 1,
      processor: 'local',
      fields: ['goal', 'forbidden'],
      payer: 'admin',
      space: 'sales',
      maxE8: 100,
      expiresMs: 123,
      billing: 'settled',
      amountE8: 10,
    },
  }
  const tool = {
    serviceId: 'branches',
    name: 'stock_by_store',
    method: 'GET',
    path: '/branches',
    parameters: ['store'],
    fields: ['sku'],
  }
  assert.ok(isCreationProgress({ ...row, mcpSuggestion: tool }))
  assert.ok(isCreationProgress({ ...row, goal: '查库存', mcpSuggestion: { requirement: '请提供登记操作' } }))
  assert.ok(!isCreationProgress({ ...row, goal: '查库存', mcpSuggestion: tool }))
  assert.ok(!isCreationProgress({ ...row, state: 'cancelled', mcpSuggestion: tool }))
  assert.ok(!isCreationProgress({ ...row, suggestions: { title: '库存' }, mcpSuggestion: tool }))
  for (const patch of [
    { serviceId: 'procurement' },
    { name: 'bad id' },
    { method: 'POST' },
    { path: '/branch' },
    { fields: ['sku', 'sku'] },
    { fields: ['cost'] },
    { parameters: ['stor'] },
    { fields: [] },
    { connectionId: 'admin' },
    { effect: 'read' },
    { sample: { store: 'demo' } },
    { requirement: '混合' },
  ])
    assert.ok(!isCreationProgress({ ...row, mcpSuggestion: { ...tool, ...patch } }))
})

test('T66 文件差异只能来自当前技能修订，拒绝同径、越界、受保护文件或命令', () => {
  const row = {
    creationId: 'draft',
    revision: 3,
    batch: 2,
    origin: 'call',
    kind: 'skill',
    goal: '盘点',
    forbidden: '不出库',
    state: 'ready',
    confirmed: [],
    skillDraft: { id: 'stock', revision: 1, digest: 'a'.repeat(64) },
    preserved: ['SKILL.md'],
    call: {
      modelId: 'base',
      modelVersion: 1,
      processor: 'local',
      fields: ['goal', 'forbidden'],
      payer: 'owner',
      space: 'retail',
      maxE8: 20,
      expiresMs: 12,
      billing: 'settled',
      amountE8: 10,
    },
    fileSuggestions: [{ path: 'examples/normal.md', action: 'add', text: '品类齐全时比较可售量' }],
  }
  assert.equal(isCreationProgress(row), true)
  const item = row.fileSuggestions[0]
  for (const change of [
    { skillDraft: { ...row.skillDraft, digest: 'missing' } },
    { kind: 'mcp' },
    { state: 'changed' },
    { fileSuggestions: [item, item] },
    { fileSuggestions: [{ ...item, path: 'scripts/hidden.sh' }] },
    { fileSuggestions: [{ ...item, path: 'assets/../a.txt' }] },
    { fileSuggestions: [{ ...item, execute: true }] },
    { fileSuggestions: [{ ...item, path: 'SKILL.md', action: 'replace', beforeDigest: 'a'.repeat(64) }] },
    { fileSuggestions: [{ ...item, action: 'delete' }] },
    { preserved: [item.path] },
  ])
    assert.equal(isCreationProgress({ ...row, ...change }), false)
})

test('T68 交付建议和缺口回执保留精确批次，拒绝已确认依赖、接收人或实体编号注入', () => {
  const progress = {
    creationId: 'create',
    revision: 3,
    draft: { agentId: 'a', draftId: 'd', revision: 1 },
    batch: 2,
    origin: 'stock',
    kind: 'agent',
    goal: '补货',
    forbidden: '禁止下单',
    state: 'ready',
    confirmed: ['title', 'prompt'],
    suggestions: { instructions: '只列出建议。' },
    call: {
      modelId: 'basic',
      modelVersion: 1,
      processor: 'test',
      fields: ['goal', 'forbidden'],
      payer: 'owner',
      space: 'sales',
      maxE8: 10,
      expiresMs: 10,
      billing: 'settled',
      amountE8: 1,
    },
  }
  const support = {
    questions: ['使用哪个时区？'],
    resources: [{ kind: 'soul', query: '复核', reason: '核对库存口径' }],
    samples: [{ question: '缺少销量呢？', contains: '待确认' }],
    requirements: { schemaVersion: 1, vocabularyRevision: 1, confirmed: false, items: [] },
  }
  assert.ok(isCreationProgress({ ...progress, support }))
  assert.ok(isCreationProgress({ ...progress, focus: 'instructions' }))
  for (const change of [
    { support: { ...support, recipient: 'reader' } },
    { support: { ...support, resources: [{ ...support.resources[0], version: 1 }] } },
    { support: { ...support, samples: [{ ...support.samples[0], required: true }] } },
    { support: { ...support, requirements: { ...support.requirements, confirmed: true } } },
    { focus: 'prompt' },
    { focus: 'instructions', confirmed: [], suggestions: { title: '改名' } },
    { suggestions: { instructions: 'a'.repeat(2001) } },
    { confirmed: ['instructions'] },
  ])
    assert.equal(isCreationProgress({ ...progress, ...change }), false)
})
