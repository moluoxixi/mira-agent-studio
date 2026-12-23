import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyConfig } from '@mira/domain/types'
import type { Service } from '@mira/contracts/mcp'
import {
  operationConfirmation,
  operationChoices,
  lookupPrompt,
  operationLabel,
  mcpSummary,
} from './operation-choices.ts'

test('工具选择只展示已启用服务中、服务和 Agent 同时允许的操作，过滤资源类能力', () => {
  const config = emptyConfig('local')
  const service: Service = {
    id: 'allowed',
    source: 'sample',
    name: '仓库',
    description: '',
    enabled: true,
    at: 0,
    type: 'sample',
    allowed: ['data', 'book', 'unbound'],
    capabilities: ['data', 'book', 'denied', 'unbound'].map((id) => ({
      id,
      name: id,
      desc: '',
      kind: id === 'data' ? 'resource' : 'tool',
    })),
  }
  config.services = ['allowed', 'off', 'missing'].map((id) => ({ id, caps: ['data', 'book', 'denied'] }))
  const all = [service, { ...service, id: 'off', enabled: false }]
  assert.deepEqual(
    operationChoices(config, all).map(({ service, cap }) => [service.id, cap.id]),
    [['allowed', 'book']],
  )
  assert.deepEqual(operationChoices(undefined, all), [])
  service.labels = { book: { label: '登记存货', purpose: '登记数量', definition: 'v1' } }
  assert.equal(operationLabel(operationChoices(config, all)[0]), '登记存货（book）')
  assert.equal(mcpSummary(config, all), '1 个工具 · 1 项只读资源 · 7 项不可用')
  const library = { ...service, id: 'library', type: 'knowledge' as const }
  config.services = [
    { id: library.id, caps: ['data'] },
    { id: service.id, caps: ['book'] },
  ]
  assert.equal(mcpSummary(config, [...all, library]), '1 个工具')
  service.allowed = []
  assert.deepEqual(operationChoices(config, all), [])
})

test('查询型 Agent 的对话和试跑提示区分手动、分步和已绑定知识库，手动单独写入不能满足要求', () => {
  const config = emptyConfig('local')
  config.requireLookup = true
  const service: Service = {
    id: 'warehouse',
    source: 'w',
    type: 'sample',
    name: '仓储',
    enabled: true,
    at: 1,
    description: '',
    allowed: ['write', 'read'],
    capabilities: ['write', 'read'].map((id) => ({
      id,
      kind: 'tool',
      name: id,
      desc: '',
      readOnly: id === 'read',
    })),
  }
  config.services = [{ id: service.id, caps: service.allowed }]
  const all = [service]
  assert.match(lookupPrompt(config, all, false), /先选择只读/)
  assert.equal(lookupPrompt(config, all, true), '')
  assert.deepEqual(
    operationChoices(config, all).map((v) => v.cap.id),
    ['read'],
  )
  config.execution = 'auto'
  assert.equal(lookupPrompt(config, all, false), '')
  assert.match(lookupPrompt(config, all, false, true), /分步试跑/)
  config.library = { id: 'handbook', caps: ['find'] }
  assert.equal(lookupPrompt(config, all, false, true), '')
  assert.equal(operationChoices(config, all).length, 2)
  delete config.library
  service.allowed = ['write']
  assert.match(lookupPrompt(config, all, false, true), /绑定知识库/)
  assert.match(lookupPrompt(config, all, false), /恢复授权/)
  assert.equal(operationChoices(config, all).length, 0)
})

test('试跑、对话、普通成员均展示授权 MCP，停用后不退回原工具，只有可能写入的操作提醒副作用', () => {
  const config = emptyConfig('local')
  const service: Service = {
    id: 'src',
    name: '商品来源',
    source: 'product',
    type: 'sample',
    description: '',
    enabled: true,
    at: 0,
    allowed: ['q'],
    capabilities: [{ id: 'q', name: 'lookup', kind: 'tool', desc: '', definition: 'rev', readOnly: true }],
  }
  const via = { id: 'q', server: 'shop', definition: 'rev' }
  config.services = [{ id: 'src', caps: ['q'], via: [via] }]
  const server = {
    id: 'shop',
    name: '门店 MCP',
    enabled: true,
    description: '',
    at: 1,
    v: 1,
    accessRev: 0,
    tools: [{ service: 'src', cap: 'q', definition: 'rev', v: 1, name: 'lookup' }],
  }
  const [hit] = operationChoices(config, [service], [server])
  assert.equal(hit.service.name, '门店 MCP')
  assert.equal(service.name, '商品来源')
  assert.match(operationConfirmation(hit, { code: 'A01' }), /只读查询「门店 MCP \/ lookup」/)
  assert.doesNotMatch(operationConfirmation(hit, {}), /修改外部/)
  assert.match(operationConfirmation({ ...hit, cap: { ...hit.cap, readOnly: false } }, {}), /修改外部/)
  assert.deepEqual(operationChoices(config, [service], [{ ...server, enabled: false }]), [])
  assert.equal(mcpSummary(config, [service], []), '1 项不可用')
  config.services[0].via = [{ ...via, view: { name: server.name, enabled: true } }]
  assert.equal(operationChoices(config, [service])[0].service.name, server.name)
  assert.deepEqual(operationChoices(config, [service], []), [])
})

test('回执保留原单结果，出库前后和本次数量分别显示，不把查单完成写成出库成功', async () => {
  const { receiptFields } = await import('./receipt-fields.ts')
  const lookup = receiptFields({
    id: 'read',
    source: '仓储',
    kind: 'query',
    at: 1,
    fields: {
      operationId: 'read',
      outboundId: 'issue',
      receipt: 'DEN-42',
      operationStatus: 'denied',
      quantity: 9,
      stockBefore: 8,
      stock: 8,
      unit: '盒',
      sku: 'OAT-04',
    },
  })
  const cells = Object.fromEntries(lookup.map(({ label, value }) => [label, value]))
  assert.equal(cells.原单结果, '已拒绝')
  assert.equal(cells.申请数量, '9 盒')
  assert.equal(cells.变动前库存, '8 盒')
  assert.equal(cells.变动后库存, '8 盒')
  assert.equal(cells.回执号, 'DEN-42')
  assert.equal(cells.原操作编号, 'issue')
  assert.doesNotMatch(JSON.stringify(cells), /已出库|已办成/)
  const stock = receiptFields({
    id: 'read',
    source: '仓储',
    kind: 'query',
    at: 1,
    fields: { stock: 0, unit: '箱', note: '<b>原文</b>' },
  })
  assert.deepEqual(
    stock.map((c) => c.value),
    ['0 箱', '<b>原文</b>'],
  )
})

test('审批保留原始参数和值类型，核验失败不能改变已办结的回执或查单结论', async () => {
  const { approvalArgs, receiptNotice } = await import('./receipt-fields.ts')
  assert.equal(approvalArgs({ sku: 'TEA-03', quantity: 2 }), '商品编码（sku）　"TEA-03"\n数量（quantity）　2')
  for (const raw of [{}, { nested: { quantity: 2 } }, { sku: 'A', custom: 42 }, { toString: false }])
    assert.equal(approvalArgs(raw), JSON.stringify(raw, null, 2))
  assert.equal(approvalArgs({ quantity: '02' }), '数量（quantity）　"02"')
  assert.match(receiptNotice('write', { status: 'done' }), /已完成.*请勿重复提交/)
  assert.match(receiptNotice('critical', { status: 'denied' }), /已拒绝/)
  for (const note of [receiptNotice('query', { operationStatus: 'denied' }), receiptNotice('write', {})])
    assert.doesNotMatch(note, /已完成|已办成|成功/)
})
