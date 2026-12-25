import test from 'node:test'
import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import type { ResourceFile } from '@mira/contracts/files'
import { deferred, visit } from '../../helpers/studio.ts'

const operation = { service: 'service', cap: 'cap', args: { quantity: 3 } }
const employee = {
  id: 'employee',
  rev: 7,
  status: 'active',
  manage: true,
  abilities: [
    {
      id: 'lead',
      v: 2,
      ready: true,
      personal: true,
      tools: [{ service: { id: 'service' }, cap: { id: 'cap' } }],
    },
    { id: 'backup', ready: true, personal: true, tools: [] },
    { id: 'office', ready: true, personal: false, tools: [] },
  ],
}
const item = {
  id: 'case',
  rev: 3,
  title: '核对周末交接',
  agent: 'lead',
  job: 'JOB',
  lane: 'personal',
  outputs: [{ id: 'JOB', agent: 'lead', v: 2, status: 'done', answer: '仅供原助手参考' }],
}
const file = new File(['示例'], '清单.txt')
test('交办时切换委托范围清空附件、操作、接收人和材料，旧读取完成后不重新附加', async (t) => {
  const { mount, imports, calls, studio } = visit(t, 'staff', { id: 'new' })
  // Match the application blocker while this component reads a local file.
  studio.attempt = async (fn, { background = false } = {}) => {
    if (!background) studio.ui.pending++
    try {
      return await fn()
    } finally {
      if (!background) studio.ui.pending--
    }
  }
  const delayed = deferred<ResourceFile>()
  imports['utils/files/extract'].extractFile = () => delayed.promise
  const page = await mount('modules/workbench/staff/components/EmployeeAssignment/index', {
    employee,
    contacts: [],
  })
  page.title.value = '值班'
  page.text.value = '核对出勤'
  page.receivers.value = [{ id: 'manager', level: 'progress' }]
  page.draft.change(operation)
  page.draft.confirmed.value = true
  page.draft.reason.value = '仅用于岗位'
  page.draft.approval.value = true
  const pending = page.draft.addFiles([file])
  assert.equal(studio.ui.pending, 0)
  assert.match(page.why.value, /读取/)
  await page.submit()
  assert.equal(calls.length, 0)
  page.lane.value = 'personal'
  page.lane.value = 'post'
  page.lane.value = 'personal'
  assert.deepEqual(
    page.available.value.map((a: { id: string }) => a.id),
    ['lead', 'backup'],
  )
  assert.equal(page.text.value, '')
  assert.equal(page.title.value, '')
  assert.equal(page.draft.reason.value, '')
  assert.equal(page.draft.confirmed.value, false)
  assert.equal(page.draft.approval.value, false)
  assert.deepEqual(page.receivers.value, [])
  page.text.value = '整理交接事项'
  page.title.value = '本人清单'
  await page.submit()
  assert.equal(calls.length, 1)
  const [submitted] = calls
  assert.equal(submitted.op, 'create')
  assert.equal(submitted.lane, 'personal')
  assert.equal(submitted.staffRev, 7)
  assert.equal(submitted.operation, undefined)
  assert.deepEqual(submitted.files, [])
  assert.deepEqual(submitted.recipients, [])
  assert.ok(submitted.nonce)
  delayed.resolve({ name: '岗位附件', text: '严禁串入' })
  await pending
  assert.deepEqual(page.draft.files.value, [])
  assert.deepEqual(submitted.files, [])
})
test('续办保留原事项身份与版本，切换执行 Agent 后不再引用上轮结果或复用操作', async (t) => {
  const { mount, imports, calls } = visit(t, 'staff', { id: 'case' })
  imports['utils/files/extract'].extractFile = async (f: File) => ({ name: f.name, text: await f.text() })
  const page = await mount('modules/workbench/staff/components/ContinueCase/index', { employee, item })
  page.text.value = '复核新清单'
  page.usePrevious.value = true
  page.draft.change(operation)
  assert.match(page.why.value, /确认/)
  page.draft.confirmed.value = true
  page.agent.value = 'backup'
  page.agent.value = 'lead'
  await nextTick()
  assert.equal(page.usePrevious.value, false)
  assert.equal(page.draft.op.value, undefined)
  assert.equal(page.draft.confirmed.value, false)
  await page.draft.addFiles([file])
  await page.submit()
  assert.equal(calls.length, 1)
  const [call] = calls
  assert.equal(call.op, 'run')
  assert.equal(call.id, item.id)
  assert.equal(call.rev, item.rev)
  assert.equal(call.lane, item.lane)
  assert.equal(call.previous, undefined)
  assert.equal(call.operation, undefined)
  assert.equal(call.deadline, undefined)
  assert.equal(call.recipients, undefined)
  assert.equal(call.team, 'A')
  assert.deepEqual(call.files, [{ name: '清单.txt', text: '示例' }])
})

test('续办引用只限同一事项刚完成的可见结果，换版、易人、失败或已撤回时不携带', async (t) => {
  for (const [patch, id] of [
    [{}, 'JOB'],
    [{ hidden: true }, undefined],
    [{ status: 'error' }, undefined],
    [{ status: 'paused' }, undefined],
    [{ v: 1 }, undefined],
    [{ id: 'early' }, undefined],
    [{ agent: 'other' }, undefined],
  ] as const) {
    const { mount, calls } = visit(t, 'staff', { id: item.id })
    const page = await mount('modules/workbench/staff/components/ContinueCase/index', {
      employee,
      item: { ...item, outputs: [{ ...item.outputs[0], ...patch }] },
    })
    page.text.value = '根据本轮材料继续'
    page.usePrevious.value = true
    await page.submit()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].previous, id)
  }
})

test('事件型计划仅按岗位授权提交，不夹带临时附件和一次性操作', async (t) => {
  const { mount, calls, studio } = visit(t, 'staff', { id: 'p' })
  studio.admin.value = true
  const page = await mount('modules/workbench/staff/components/EmployeeAssignment/index', {
    employee,
    contacts: [],
    recurring: true,
  })
  page.repeat.value = 'event'
  page.eventSource.value = '演示仓储'
  page.title.value = '到货'
  page.text.value = '核对到货清单'
  await page.submit()
  assert.equal(calls.length, 1)
  const [call] = calls
  assert.equal(call.op, 'plan')
  assert.equal(call.repeat, 'event')
  assert.equal(call.lane, 'post')
  assert.equal(call.source, '演示仓储')
  assert.equal(call.staffRev, 7)
  assert.equal(call.operation, undefined)
  assert.equal(call.files, undefined)
})
