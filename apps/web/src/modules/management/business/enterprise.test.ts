import assert from 'node:assert/strict'
import test from 'node:test'
import { authorizationLink, stockArgs, receiptState, stockFields, preparation } from './enterprise.ts'
import { pendingBusiness } from './public.ts'
import { readReceipt } from './client.ts'
import { principal } from '../../../utils/request/platform.ts'

test('T09/T24 原业务号和仓储回执号分别查单，回包必须对应查询的号码', async (t) => {
  const row = {
    id: 'call',
    jobId: 'job',
    tool: 'submit_outbound',
    args: { sku: 'MILK-01' },
    revision: 2,
    operationId: 'operation',
    receiptId: 'ticket',
    status: 'succeeded',
  }
  let count = 0
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/v1/enterprise/receipt')
    const body = JSON.parse(String(init.body))
    assert.equal(Object.keys(body).length, 1)
    count++
    return Response.json(row)
  })
  assert.deepEqual(await readReceipt({ receiptId: 'ticket' }), row)
  assert.deepEqual(await readReceipt({ operationId: 'operation' }), row)
  await assert.rejects(readReceipt({ receiptId: 'operation' }), { code: 'BAD_RESPONSE' })
  await assert.rejects(readReceipt({ operationId: 'ticket' }), { code: 'BAD_RESPONSE' })
  await assert.rejects(readReceipt({ operationId: 'operation', receiptId: 'ticket' }), {
    code: 'BAD_RESPONSE',
  })
  assert.equal(count, 4)
})

test('T24 只读本人待办按原任务定位，未获授权不调用，异常编号不生成链接', async (t) => {
  t.after(() => {
    principal.value = null
  })
  let requests = 0
  const row = { jobId: 'mine', tool: 'submit_outbound', state: 'confirm', text: '不展示' }
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    requests++
    assert.equal(path, '/api/v1/enterprise/todo')
    return Response.json({ items: [row] })
  })
  assert.deepEqual(await pendingBusiness(), [])
  assert.equal(requests, 0)
  principal.value = {
    tenant: 'north',
    actor: 'clerk',
    space: 'sales',
    identityEpoch: 1,
    node: false,
    permissions: ['enterprise.receipt', 'jobs.read'],
  }
  assert.deepEqual(await pendingBusiness(), [
    {
      kind: 'business',
      id: 'mine',
      label: '申请出库',
      state: '待本人确认',
      path: 'business/mine',
    },
  ])
  row.jobId = '../invalid'
  await assert.rejects(pendingBusiness(), { code: 'BAD_RESPONSE' })
})

test('T24 授权入口须为受控交互页，未知状态只能查单', () => {
  const path = '/gateway/v1/interactions/abc-123/start'
  for (const origin of ['https://iam.example', 'http://127.0.0.1:10104'])
    assert.equal(authorizationLink(origin + path), origin + path)
  for (const bad of [
    'https://u@iam.example' + path,
    'http://iam.example' + path,
    'javascript:alert(1)',
    'https://iam.example/redirect',
    'https://iam.example' + path + '?next=1',
  ])
    assert.equal(authorizationLink(bad), '')
  assert.equal(receiptState('unknown').next, 'check')
  assert.equal(receiptState('enterprise_pending').next, 'check')
  assert.equal(receiptState('unrecognized').next, 'check')
  assert.equal(receiptState('confirmation').next, 'confirm')
})

test('T24 只锁定当前工具字段，详情不回显意外字段', () => {
  assert.deepEqual(stockArgs('cancel_outbound', 'milk-01', 2, 'order'), { original: 'order' })
  assert.equal(stockArgs('cancel_outbound', 'milk-01', 2, ''), null)
  assert.deepEqual(stockArgs('stock_lookup', 'milk-01', 2, 'order'), { sku: 'MILK-01' })
  assert.deepEqual(stockArgs('get_outbound', 'milk-01', 2, 'order'), { operationId: 'order' })
  assert.deepEqual(stockArgs('submit_outbound', 'milk-01', 2, ''), { sku: 'MILK-01', quantity: 2 })
  assert.equal(stockArgs('submit_outbound', 'milk-01', 0, ''), null)
  assert.equal(stockArgs('submit_outbound', 'milk-01', 21, ''), null)
  assert.equal(stockArgs('other', 'milk-01', 2, ''), null)
  assert.deepEqual(stockFields({ sku: 'MILK-01', secret: 'hidden', available: 0 }), [
    ['商品编码', 'MILK-01'],
    ['可用量', '0'],
  ])
})

test('T09 申请说明和禁用提示只要求当前业务适用的字段', () => {
  const cancel = preparation('cancel_outbound')
  assert.match(cancel.hint, /撤单.*单独确认/)
  assert.match(cancel.why, /原出库单号/)
  assert.doesNotMatch(cancel.why, /商品|数量/)
  assert.match(preparation('get_outbound').why, /原业务号/)
  assert.doesNotMatch(preparation('get_outbound').hint, /单独确认/)
  for (const name of ['stock_lookup', 'stock_availability']) {
    const query = preparation(name)
    assert.match(query.why, /商品编码/)
    assert.doesNotMatch(query.why, /数量|单号/)
  }
  assert.match(preparation('submit_outbound').why, /出库数量.*1.*20/)
})
