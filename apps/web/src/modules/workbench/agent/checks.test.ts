import test from 'node:test'
import assert from 'node:assert/strict'
import { checkRows, parseCheck, readCheck, reportMessage, checkBinding, trialRows } from './checks.ts'
import { agentTabs } from './permission.ts'

test('助手栏目只列出当前身份有权查看的选项，每个栏目有自己的操作说明', () => {
  const all = agentTabs(() => true, 'sales')
  assert.deepEqual([...new Set(all.map((tab) => tab.group))], ['日常使用', '发布管理'])
  assert.equal(new Set(all.map((tab) => tab.intro)).size, all.length)
  const personal = agentTabs(
    (key) => ['agents.available', 'grants.list', 'deployments.list'].includes(key),
    null,
  )
  assert.deepEqual(
    personal.map((tab) => tab.key),
    ['available', 'deployments'],
  )
  assert.match(personal[1].intro, /投放/)
})

const binding = {
  serviceId: 'branches',
  version: 1,
  name: 'inventory',
  toolVersion: 3,
  definitionDigest: 'a'.repeat(43),
}
const item = { sku: 'p01', unit: '件' }
const example = {
  schemaVersion: 1,
  rule: 'replenishment',
  binding,
  fromMs: 100,
  toMs: 200,
  pages: [
    { store: 'HZ', page: 1, more: true, rows: [{ ...item, recordId: 'one', available: 9 }] },
    { store: 'NB', page: 1, more: false, rows: [{ ...item, recordId: 'two', available: 12 }] },
    { store: 'HZ', page: 2, more: false, rows: [{ ...item, sku: 'p02', recordId: 'three', available: 0 }] },
  ],
  facts: [
    {
      ...item,
      store: 'HZ',
      target: 24,
      inbound: 4,
      transactions: [
        { id: 'sale', atMs: 100, quantity: 20 },
        { id: 'refund', atMs: 151, quantity: -3 },
        { id: 'next', atMs: 200, quantity: 8 },
      ],
    },
    { ...item, store: 'NB', target: 10, inbound: 2, transactions: [] },
    { ...item, store: 'HZ', sku: 'p02', target: 8, inbound: null, transactions: [] },
  ],
}
test('T70 只读合成文件逐店计算，可用零与在途未知分开，区间末日的下一笔不计入', async () => {
  const text = JSON.stringify(example)
  const check = await readCheck(new File([text], '试题.json'))
  assert.deepEqual(check, example)
  assert.deepEqual(
    checkRows(check).map((r) => [r.netSales, r.available, r.suggest]),
    [
      [17, 9, 11],
      [0, 12, 0],
      [0, 0, null],
    ],
  )
  assert.equal(checkBinding(check, [{ ...binding, policy: { action: 'stock.read', effect: 'read' } }]), true)
  assert.equal(
    checkBinding(check, [{ ...binding, policy: { action: 'stock.submit', effect: 'write' } }]),
    false,
  )
  assert.equal(
    checkBinding(check, [
      { ...binding, definitionDigest: 'x'.repeat(43), policy: { action: 'stock.read', effect: 'read' } },
    ]),
    false,
  )
  assert.match(reportMessage('PAGINATION'), /页/)
  const wrong = structuredClone(check)
  wrong.pages[0].rows[0].unit = '箱'
  assert.equal(checkRows(wrong)[0].suggest, null)
  const repeated = structuredClone(check)
  repeated.pages.push(check.pages[0])
  assert.equal(checkRows(repeated)[0].suggest, null)
  const truncated = structuredClone(check)
  truncated.pages.pop()
  assert.equal(checkRows(truncated)[0].suggest, null)
  const returned = { store: 'HZ', sku: 'p01', recordId: 'one', netSales: 17, suggest: 11, unit: '件' }
  assert.deepEqual(trialRows(JSON.stringify({ rows: [returned] })), [returned])
  assert.deepEqual(trialRows(JSON.stringify({ rows: [{ ...returned, suggest: null }] })), [
    { ...returned, suggest: null },
  ])
  assert.deepEqual(trialRows(JSON.stringify({ rows: [{ ...returned, suggest: '11' }] })), [])
  assert.deepEqual(trialRows('未核实'), [])
})
test('T70 非合成字段、超量、凭据及错误格式本地拒绝，独立核题不要求编辑原稿', async () => {
  for (const value of [
    '{',
    JSON.stringify({ ...example, url: 'https://example.invalid' }),
    JSON.stringify({ ...example, pages: [] }),
    JSON.stringify({ ...example, fromMs: 201 }),
    JSON.stringify({ ...example, binding: { ...binding, token: 'private' } }),
  ])
    assert.throws(() => parseCheck(value), /格式|结构/)
  await assert.rejects(readCheck(new File(['x'.repeat(65537)], 'test.json')), /64/)
  await assert.rejects(readCheck(new File([JSON.stringify(example)], 'test.txt')), /JSON/)
  const grants = ['agents.curate', 'agents.samples', 'agents.setSamples']
  const active = (list: string[], space: string | null) =>
    agentTabs((p) => list.includes(p), space).map((item) => item.key)
  assert.deepEqual(active(grants, 'sales'), ['checks'])
  for (const key of grants)
    assert.deepEqual(
      active(
        grants.filter((p) => p !== key),
        'sales',
      ),
      [],
    )
  assert.deepEqual(active(grants, null), [])
})
