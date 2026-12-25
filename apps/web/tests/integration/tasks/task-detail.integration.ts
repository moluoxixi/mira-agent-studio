import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import * as vue from 'vue'
import { visit, type Row, deferred } from '../../helpers/studio.ts'

for (const reopen of [false, true])
  test(
    '操作未完成时' + (reopen ? '关闭后重开同一任务' : '打开另一项任务') + '，迟到回执不关闭当前详情',
    async (t) => {
      const jobs = [
        { id: 'one', status: 'scheduled', due: 100 },
        { id: 'two', status: 'scheduled', due: 200 },
      ]
      const list = { jobs, approvals: [], items: [] }
      const { studio, mount } = visit(t, 'tasks', list)
      const page = await mount('modules/workbench/tasks/index')
      const done = deferred<boolean>()
      Object.assign(studio, { api: async (_: string, x: Row) => (x.op === 'cancel' ? done.promise : list) })
      page.open(jobs[0])
      const waiting = page.detail.update('cancel')
      page.detail.closeDetail()
      const second = jobs[reopen ? 0 : 1]
      page.open(second)
      await vue.nextTick()
      done.resolve(true)
      await waiting
      assert.equal(page.picked.value?.id, second.id)
    },
  )

test('重新核对同一项申请时忽略上次弹窗的迟到参数，只能按当前回执审批', async (t) => {
  const item = {
    id: 'op',
    status: 'approval',
    due: 100,
    operationName: '核对交接',
    updated: 3,
    approvalRequestId: 'request-3',
  }
  const list = { jobs: [], approvals: [item], items: [] }
  const { studio, mount } = visit(t, 'tasks/review', list)
  const page = await mount('modules/workbench/tasks/index')
  const first = deferred<Row>(),
    next = deferred<Row>()
  const calls: Row[] = []
  let count = 0
  Object.assign(studio, {
    api: async (_: string, x: Row) => {
      if (x.op === 'inspect') {
        assert.equal(x.approvalRequestId, item.approvalRequestId)
        return ++count === 1 ? first.promise : next.promise
      }
      if (x.op === 'approve') {
        calls.push(x)
        return true
      }
      return list
    },
  })
  page.open(item)
  page.detail.closeDetail()
  page.open(item)
  next.resolve({ proof: 'current' })
  await setImmediate()
  first.resolve({ proof: 'stale' })
  await setImmediate()
  assert.equal(page.detail.proposed.value?.proof, 'current')
  await page.detail.update('approve')
  assert.deepEqual(
    calls.map((c) => c.proof),
    ['current'],
  )
  assert.equal(calls[0].approvalRequestId, item.approvalRequestId)
  assert.equal(calls[0].expectedRevision, item.updated)
  assert.ok(calls[0].commandId)
  assert.equal('due' in calls[0], false)
})

test('W26 · 同任务的下一轮申请不能继承旧弹窗的审批或理由，重新打开后才可决定', async (t) => {
  const first = { id: 'one', due: 100, status: 'approval', approvalRequestId: 'old', updated: 3 }
  const current = { ...first, approvalRequestId: 'current', updated: 4 }
  const list = { jobs: [], approvals: [first], items: [] }
  const { calls, mount } = visit(t, 'tasks/review/one', list)
  const page = await mount('modules/workbench/tasks/index')
  assert.equal(page.picked.value.approvalRequestId, 'old')
  page.detail.reason.value = '旧意见'
  list.approvals = [current]
  await page.load()
  await vue.nextTick()
  await page.detail.update('approve')
  await page.detail.update('reject')
  assert.equal(page.picked.value, undefined)
  assert.equal(
    calls.some((c) => c.op === 'approve' || c.op === 'reject'),
    false,
  )
  page.open(current)
  assert.equal(page.detail.reason.value, '')
  page.detail.reason.value = '补充确认'
  await page.detail.update('reject')
  const [sent] = calls.filter((c) => c.op === 'reject')
  assert.equal(sent.approvalRequestId, current.approvalRequestId)
  assert.equal(sent.expectedRevision, current.updated)
  assert.equal(sent.reason, '补充确认')
  assert.ok(sent.commandId)
})

test('编辑时间时任务在另一端开始，收起改期输入，保留进度，不能继续提交旧时间', async (t) => {
  const job = { id: 'one', status: 'scheduled', due: Date.now() + 300000 }
  const list = { jobs: [job], approvals: [], items: [] }
  const { calls, mount } = visit(t, 'tasks', list)
  const page = await mount('modules/workbench/tasks/index')
  page.open(job)
  await vue.nextTick()
  assert.equal(page.detail.canReschedule.value, true)
  page.detail.mode.value = 'time'
  job.status = 'running'
  await page.load()
  await vue.nextTick()
  assert.equal(page.picked.value.status, 'running')
  assert.equal(page.detail.mode.value, 'detail')
  assert.equal(page.detail.canReschedule.value, false)
  await page.detail.update('reschedule')
  assert.equal(
    calls.some((call) => call.op === 'reschedule'),
    false,
  )
})

test('任务按链接类型和编号定位，关闭后刷新不重开，撤销时不回退到私人任务', async (t) => {
  const item = { id: 'one', due: 1 }
  const list = {
    jobs: [item],
    approvals: [{ id: 'other', due: 1 }, item],
    items: [],
  }
  const review = await visit(t, 'tasks/review/one', list).mount('modules/workbench/tasks/index')
  assert.equal(review.tab.value, '待我审批')
  assert.equal(review.picked.value.id, 'one')
  list.approvals = []
  await review.load()
  assert.equal(review.missing.value, true)
  assert.equal(review.picked.value, undefined)
  const job = await visit(t, 'tasks/item/one', list).mount('modules/workbench/tasks/index')
  assert.equal(job.tab.value, '全部')
  assert.equal(job.picked.value.id, 'one')
  job.detail.closeDetail()
  await job.load()
  assert.equal(job.picked.value, undefined)
  const ordinary = await visit(t, 'tasks/review', list).mount('modules/workbench/tasks/index')
  assert.equal(ordinary.tab.value, '待我审批')
  assert.equal(ordinary.missing.value, false)
})

test('任务从进行中变为已结束时保留当前详情，失去访问权时关闭，恢复后不会自行打开', async (t) => {
  const item = { id: 'one', status: 'scheduled', due: 100 }
  const list = { jobs: [item], approvals: [], items: [] }
  const page = await visit(t, 'tasks', list).mount('modules/workbench/tasks/index')
  page.choose('进行中')
  page.open(item)
  await vue.nextTick()
  item.status = 'cancelled'
  await page.load()
  assert.equal(page.group('进行中').length, 0)
  assert.equal(page.picked.value.status, 'cancelled')
  list.jobs = []
  await page.load()
  assert.equal(page.picked.value, undefined)
  assert.equal(page.key.value, '')
  list.jobs = [item]
  await page.load()
  assert.equal(page.picked.value, undefined)
})

test('任务筛选不串用同编号的个人任务和审批记录，切换分类后清除搜索和来源', async (t) => {
  const own = {
    id: 'one',
    status: 'scheduled',
    due: 200,
    title: '个人任务',
    via: 'web',
  }
  const approval = {
    ...own,
    title: '待审批申请',
    via: 'staff',
    status: 'approval',
  }
  const page = await visit(t, 'tasks', {
    jobs: [own],
    approvals: [approval],
    items: [],
  }).mount('modules/workbench/tasks/index')
  page.q.value = '  个人 '
  page.source.value = 'web'
  assert.deepEqual(page.items.value, [own])
  page.choose('待我审批')
  assert.equal(page.filtered.value, false)
  assert.deepEqual(page.items.value, [approval])
  page.open(approval)
  assert.equal(page.detail.selected.value, undefined)
  assert.equal(page.picked.value.title, '待审批申请')
  assert.equal(page.detail.canDecide.value, true)
  page.detail.closeDetail()
  page.choose('全部')
  page.open(own)
  assert.equal(page.detail.application.value, undefined)
  assert.equal(page.picked.value.title, '个人任务')
  assert.equal(page.detail.canDecide.value, false)
})
