import assert from 'node:assert/strict'
import test from 'node:test'
import { checkedPlan, memoryWarning, availableTabs, attention } from './plan.ts'
import { pendingStaff } from './public.ts'
import { principal } from '../../../utils/request/platform.ts'

test('T14 主管只取当前岗位待办，按事项号返回详情，不把额外正文转交首页', async (t) => {
  t.after(() => {
    principal.value = null
  })
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    requests++
    assert.equal(path, '/api/v1/staff/todo')
    return Response.json({
      items: [{ staffId: 'counter', caseId: 'one', state: 'review', answer: '不应展示', dueMs: 3000 }],
    })
  })
  assert.deepEqual(await pendingStaff(), [])
  assert.equal(requests, 0)
  principal.value = {
    tenant: 'north',
    actor: 'clerk',
    space: 'sales',
    identityEpoch: 1,
    node: false,
    permissions: ['staff.read'],
  }
  assert.deepEqual(await pendingStaff(), [
    {
      kind: 'staff',
      id: 'one',
      label: '岗位 counter',
      state: '待核验',
      path: 'staff/counter/one',
      expiresMs: 3000,
    },
  ])
  assert.equal(requests, 1)
})

const input = {
  kind: 'daily' as const,
  assignmentId: 'role',
  planId: 'daily',
  text: '补货检查',
  hours: 8,
  source: 'W',
  time: '09:30',
  weekday: 1,
  useMemory: false,
  catchup: true,
}
test('T30 企业事件只提交来源，定时规则不带来源，每周须有有效星期', () => {
  assert.deepEqual(checkedPlan(input), {
    kind: 'daily',
    assignmentId: 'role',
    planId: 'daily',
    text: '补货检查',
    hours: 8,
    time: '09:30',
    useMemory: false,
    catchup: true,
  })
  assert.deepEqual(checkedPlan({ ...input, kind: 'event' }), {
    kind: 'event',
    assignmentId: 'role',
    planId: 'daily',
    text: '补货检查',
    hours: 8,
    source: 'W',
    useMemory: false,
  })
  assert.equal(checkedPlan({ ...input, kind: 'weekly', weekday: 8 }), undefined)
  assert.equal(checkedPlan({ ...input, hours: 745 }), undefined)
  assert.equal(checkedPlan({ ...input, time: '24:00' }), undefined)
})
test('T14 仅在岗可以配置计划，记忆限制按码点核算', () => {
  assert.deepEqual(availableTabs('trial', true, true), ['cases', 'profile'])
  assert.deepEqual(availableTabs('active', true, true), ['cases', 'plans', 'memories', 'profile'])
  assert.deepEqual(availableTabs('paused', false, false), ['cases', 'profile'])
  assert.equal(memoryWarning('🌿'.repeat(500), '已核对', true, 2), '')
  assert.ok(memoryWarning('🌿'.repeat(501), '已核对', true, 2))
  assert.ok(memoryWarning('便签', '', false, 2))
  assert.ok(memoryWarning('便签', '已核对', true, 3))
})
test('T30 盘点计划只能发送登记的派工号，不携带可改商品或私有记忆', () => {
  const draft = { ...input, inventoryId: 'count', sku: 'OTHER' }
  assert.deepEqual(checkedPlan(draft), { ...checkedPlan(input), inventoryId: 'count' })
  assert.equal(checkedPlan({ ...draft, useMemory: true }), undefined)
})
test('T14/30 待接管事项和需复核的计划分别计数，停岗只提示可接管事项', () => {
  const employee = {
    state: 'active',
    cases: ['human', 'closed', 'working', 'review', 'confirm', 'failed'].map((state) => ({
      state,
      caseId: state,
      trial: false,
      revision: 1,
    })),
    plans: ['review_required', 'revoked', 'skipped'].map((lastDecision) => ({
      planId: lastDecision,
      kind: 'event' as const,
      revision: 1,
      enabled: false,
      lastDecision,
    })),
  }
  assert.deepEqual(attention(employee), { cases: 4, plans: 2 })
  assert.deepEqual(attention({ ...employee, state: 'paused' }), { cases: 1, plans: 0 })
})
