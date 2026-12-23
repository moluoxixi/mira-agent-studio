import { canResumeOperation, pendingReceipt, progressLabel } from '@mira/domain/business'
import { retryBlock } from '@mira/domain/execution'
import { jobLabel, type WorkItem } from '@mira/domain/web'

type Status = Pick<WorkItem, 'status' | 'actions'>
export const taskStatus = (j: Status) => progressLabel(j) || jobLabel[j.status]
export function taskGroup(j: Status) {
  if (['queued', 'running', 'scheduled'].includes(j.status)) return '进行中'
  if (pendingReceipt(j.actions) || progressLabel(j) === '待人工处理') return '待处理'
  return j.status === 'done' || j.status === 'cancelled' ? '已结束' : '待处理'
}

type Retry = Status &
  Pick<WorkItem, 'withheld' | 'pauseReason' | 'operationName'> &
  Partial<Pick<WorkItem, 'operation'>>
export function retryReason(j: Retry) {
  if (j.withheld) return '资料访问权限已变化，请在获得授权后新建对话'
  if (
    (j.operationName || j.operation) &&
    j.actions?.length === 1 &&
    j.actions[0].kind === 'operation' &&
    j.actions[0].status === 'done' &&
    j.actions[0].outcome === 'done'
  )
    return '业务操作已完成，请打开原对话核对回执。若无法查看，请联系管理员核对权限。'
  return (
    retryBlock(j.actions) ||
    ((j.operationName || j.operation) && !canResumeOperation(j)
      ? '请先核对外部操作结果，再从对话中重新发起并确认'
      : '')
  )
}
export function retryLabel(j: Status) {
  if (j.actions?.some((s) => s.status === 'input' && s.remoteId)) return '继续查询原任务'
  if (j.actions?.some((s) => s.outcome === 'unavailable')) return '重新申请未送达步骤'
  return j.status === 'paused' ? '继续办理' : '重新运行'
}
export function scheduleReason(time: string, now: number, optional = false) {
  if (!time) return optional ? '' : '请选择执行时间'
  const due = Date.parse(time)
  if (!Number.isFinite(due) || due <= now) return '请选择未来的执行时间'
  if (due > now + 365 * 86400000) return '请选择未来 365 天以内的执行时间'
  return ''
}
