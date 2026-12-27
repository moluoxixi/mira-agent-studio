import assert from 'node:assert/strict'
import test from 'node:test'
import {
  availableReceiptFields,
  changeReceiptScope,
  managementFor,
  ruleWarning,
  toolWarning,
  type Rule,
} from './approval.ts'

test('AC92 编辑和复核独立收窄，未分配职责时不默认授予', () => {
  const granted = (...roles: string[]) => managementFor((key) => roles.includes(key))
  assert.deepEqual(granted('enterprise.read'), [])
  assert.deepEqual(granted('enterprise.tools.manage', 'enterprise.policy.review'), [
    'tools.manage',
    'policy.review',
  ])
  assert.deepEqual(granted('enterprise.admin', 'enterprise.tools.manage', 'enterprise.review'), [
    'tools.manage',
    'tools.review',
    'policy.review',
  ])
})
test('AC135 工具授权按登记的顺序裁剪字段，切换为只找回后清空回执明细', () => {
  const keys = ['operationId', 'status', 'revision']
  const all = [...keys, 'sku', 'after', 'receipt']
  assert.deepEqual(availableReceiptFields(all), ['sku', 'after', 'receipt'])
  assert.deepEqual(changeReceiptScope(all, ['receipt', 'invalid', 'sku'], false), [...keys, 'sku', 'receipt'])
  assert.deepEqual(changeReceiptScope(all, all, true), keys)
  assert.deepEqual(changeReceiptScope(all, keys, false), keys)
})

const read: Rule = {
  mode: 'portal',
  action: 'stock.read',
  reuseMode: 'C',
  adapter: 'oauth',
  digest: 'hash',
  enabled: true,
  readReuseSeconds: 300,
  writeReuse: false,
  writeReuseSeconds: 0,
  coalesceReads: false,
  evidenceReuseSeconds: 0,
}
test('T08 读写复用不可混用，写入须为保管适配与独立确认', () => {
  assert.equal(ruleWarning(read), '')
  assert.ok(ruleWarning({ ...read, readReuseSeconds: 301 }))
  assert.ok(ruleWarning({ ...read, mode: 'position' }))
  const write = {
    ...read,
    action: 'stock.submit',
    readReuseSeconds: 0,
    writeReuse: true,
    writeReuseSeconds: 1,
  }
  assert.ok(ruleWarning(write))
  assert.equal(ruleWarning({ ...write, adapter: 'existing' }), '')
  assert.ok(ruleWarning({ ...write, adapter: 'existing', coalesceReads: true }))
})
test('T08 旧范围、未知模式及路由复用字段都必须退回，页面不能推算 A 或 C', () => {
  for (const field of [
    { readGroup: 'stock_lookup@1+stock_availability@1' },
    { reuseMode: 'B' },
    { reuseMode: null },
    { reuseMode: '' },
    { cache: 300 },
    { members: ['stock_lookup'] },
    { route: { merge: true } },
  ])
    assert.match(ruleWarning({ ...read, ...field } as Rule), /重新/)
})
test('T07 工具开通必须明确选择至少一个已登记应用', () => {
  assert.ok(toolWarning({ enabled: true, clients: [] }))
  assert.equal(toolWarning({ enabled: false, clients: [] }), '')
  assert.equal(toolWarning({ enabled: true, clients: ['staff'] }), '')
})
