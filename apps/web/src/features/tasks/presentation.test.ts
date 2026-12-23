import assert from 'node:assert/strict'
import test from 'node:test'
import type { ActionSummary } from '@mira/contracts/execution'
import { retryLabel, retryReason, scheduleReason, taskGroup, taskStatus } from './presentation.ts'

const operation: ActionSummary = {
  id: 'step',
  kind: 'operation',
  label: '提交申请',
  status: 'uncertain',
  at: 1,
  updated: 2,
}

test('已完成或取消的任务若回执未明，仍显示在待处理，不能直接重新办理', () => {
  for (const status of ['done', 'cancelled', 'error'] as const) {
    const item = { status, actions: [operation] }
    assert.equal(taskGroup(item), '待处理')
    assert.match(taskStatus(item), /核对回执/)
    assert.match(retryReason(item), /核对操作回执/)
  }
  assert.equal(taskGroup({ status: 'scheduled' }), '进行中')
  assert.equal(taskGroup({ status: 'done' }), '已结束')
  assert.equal(taskGroup({ status: 'cancelled' }), '已结束')
  assert.equal(taskGroup({ status: 'approval' }), '待处理')
  assert.equal(
    taskGroup({
      status: 'cancelled',
      actions: [{ ...operation, kind: 'agent', remoteId: 't', status: 'error' }],
    }),
    '待处理',
  )
})

test('重试区分未送达、等待协作、已执行操作和资料撤回', () => {
  const failed = {
    status: 'error',
    operationName: '提交申请',
    actions: [{ ...operation, status: 'error', outcome: 'unavailable' }],
  } as const
  const item = { ...failed, actions: [...failed.actions] }
  assert.equal(retryReason(item), '')
  assert.match(retryLabel(item), /未送达/)
  assert.match(retryReason({ ...item, withheld: true }), /资料/)
  assert.match(retryReason({ ...item, actions: [{ ...operation, status: 'done' }] }), /核对外部操作/)
  assert.equal(
    retryLabel({
      status: 'paused',
      actions: [{ ...operation, kind: 'agent', status: 'input', remoteId: 'a' }],
    }),
    '继续查询原任务',
  )
})

test('预约在编辑时和提交瞬间共用时限，精确到 365 天，允许清除预约', () => {
  const now = Date.parse('2026-01-01T00:00:00Z')
  const fmt = (offset: number) => new Date(now + offset).toISOString()
  const year = 365 * 86400000
  assert.equal(scheduleReason('', now, true), '')
  assert.notEqual(scheduleReason('', now), '')
  assert.notEqual(scheduleReason('invalid', now, true), '')
  assert.equal(scheduleReason(fmt(year), now), '')
  assert.match(scheduleReason(fmt(year + 1), now), /365/)
  assert.equal(scheduleReason(fmt(60000), now), '')
  assert.notEqual(scheduleReason(fmt(60000), now + 60000), '')
})

test('业务已完成但任务中断时提示从对话核对原回执，不建议重新发起出库', () => {
  for (const status of ['paused', 'error'] as const) {
    const reason = retryReason({
      status,
      operationName: '出库',
      actions: [{ ...operation, status: 'done', outcome: 'done' }],
    })
    assert.match(reason, /对话.*回执/)
    assert.doesNotMatch(reason, /重新发起|重新申请|重试/)
  }
})
