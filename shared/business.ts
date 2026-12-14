import type { WorkItem } from './web.ts'
import type { ActionSummary } from './execution.ts'

export type OperationKind = 'query' | 'write' | 'critical'
export type BusinessRule = {
  service: string
  tool: string
  kind: OperationKind
  enabled: boolean
  agents: string[]
  people: string[]
  approvers: string[]
  until: number
  fields: string[]
  results: string[]
  scopeField?: string
  scopes?: Record<string, string[]>
  amountField?: string
  amountLimit?: number
  quantityField?: string
  quantityLimit?: number
  dayLimit?: number
  dailyAmount?: number
  receiptTool?: string
  revision: number
  definition: string
}
export type Stop = {
  kind: 'team' | 'agent' | 'tool' | 'staff' | 'connection' | 'share'
  key: string
  at: number
  by: string
  reason: string
}
export type BusinessSettings = {
  revision: number
  rules: BusinessRule[]
  stops: Stop[]
  epochs?: Record<string, number>
}
export type OperationState =
  'sending' | 'accepted' | 'done' | 'denied' | 'invalid' | 'unknown' | 'unavailable'
export const operationStates: Record<OperationState, string> = {
  sending: '等待回执',
  accepted: '已受理，待确认',
  done: '已办成',
  denied: '业务拒绝',
  invalid: '参数错误',
  unknown: '结果未知',
  unavailable: '服务未送达',
}
export type OperationRecord = {
  id: string
  team: string
  job: string
  at: number
  updated: number
  owner: string
  actor: string
  agent: string
  service: string
  tool: string
  definition: string
  approval?: string
  approver?: string
  actorScope: string
  staffCase?: string
  lane?: 'post' | 'personal'
  version: number
  argsHash: string
  request: string
  rule?: number
  delegate?: string
  state: OperationState
  receipt?: string
  evidence?: string
  checkedBy?: string
  previous?: string
  amount?: number
  next?: string
  run: string
  trace?: string
}
export type ReceiptView = Pick<
  OperationRecord,
  | 'id'
  | 'job'
  | 'at'
  | 'updated'
  | 'state'
  | 'approval'
  | 'receipt'
  | 'evidence'
  | 'checkedBy'
  | 'previous'
  | 'next'
  | 'agent'
  | 'service'
  | 'tool'
  | 'approver'
  | 'owner'
> & { canCheck: boolean; canLookup: boolean }
export type BusinessView = { receipts: ReceiptView[]; settings?: BusinessSettings }
export const outstanding = (s: OperationState) => s === 'sending' || s === 'accepted' || s === 'unknown'
type TaskProgress = { actions?: ActionSummary[]; pauseReason?: string }
export function pendingReceipt(steps?: ActionSummary[]) {
  return steps?.some(
    (s) =>
      s.status === 'uncertain' ||
      s.status === 'pending' ||
      (s.kind === 'operation' && (s.status === 'running' || (!!s.outcome && outstanding(s.outcome)))),
  )
}
export function canResumeOperation(j: TaskProgress) {
  const ops = j.actions?.filter((s) => s.kind === 'operation') || []
  if (!ops.length)
    return (
      j.pauseReason === 'login' ||
      !!j.actions?.some((s) => s.kind === 'agent' && s.status === 'input' && s.remoteId)
    )
  return (
    ops.some((s) => s.status === 'error' && s.outcome === 'unavailable') &&
    ops.every(
      (s) =>
        (s.status === 'done' && s.outcome === 'done') ||
        (s.status === 'error' && s.outcome === 'unavailable'),
    )
  )
}
export function nextStep(item: Pick<WorkItem, 'status'> & TaskProgress) {
  const steps = item.actions || []
  if (steps.some((s) => s.status === 'pending'))
    return '请按原编号核对远端取消状态，已完成的业务操作不会撤销。'
  if (steps.some((s) => s.status === 'uncertain' || s.outcome === 'accepted' || s.outcome === 'unknown'))
    return '请在业务回执中按操作编号查单。无法自动查单时，由获授权的负责人登记单号、证据和结论。'
  if (item.status === 'paused' && item.pauseReason === 'login') return '请由原发起人登录后确认续办。'
  if (item.status === 'approval') return '等待指定审批人核对本次申请。'
  if (item.status === 'paused' && steps.some((s) => s.kind === 'agent' && s.status === 'input' && s.remoteId))
    return '请在对端确认进度后继续查询原任务，不会重复派单。'
  if (item.status === 'paused' && steps.some((s) => s.kind === 'input' && s.status === 'input'))
    return '请补充所需信息后继续。'
  if (steps.some((s) => s.outcome === 'invalid')) return '请修正参数后重新申请。'
  if (steps.some((s) => s.outcome === 'denied')) return '请联系业务负责人核实拒绝原因，再决定是否重新申请。'
  if (steps.some((s) => s.status === 'expired')) return '审批已失效，请核对授权后重新申请。'
  const failed = steps.find((s) => s.status === 'error' && s.outcome === 'unavailable')
  if (failed) return '请先检查服务连接。恢复后可从「' + failed.label + '」继续，已完成步骤不会重放。'
  return ''
}
export function progressLabel(item: Pick<WorkItem, 'status'> & { actions?: ActionSummary[] }) {
  const steps = item.actions || []
  if (steps.some((s) => s.status === 'pending')) return '取消待确认'
  if (
    item.status === 'cancelled' &&
    steps.some((s) => s.kind === 'agent' && s.remoteId && s.status === 'error')
  )
    return '待人工处理'
  if (steps.some((s) => s.outcome === 'accepted')) return '已受理，待核对'
  if (steps.some((s) => s.status === 'uncertain' || s.outcome === 'unknown')) return '结果未知，需核对回执'
  if (
    ['error', 'paused', 'rejected'].includes(item.status) &&
    steps.some((s) => s.status === 'done') &&
    steps.some((s) => ['error', 'declined', 'expired'].includes(s.status))
  )
    return '部分成功'
  if (steps.some((s) => s.outcome === 'invalid')) return '参数错误'
  if (steps.some((s) => s.status === 'declined')) return '已明确拒绝'
  if (item.status === 'paused' && steps.some((s) => s.status === 'input'))
    return steps.some((s) => s.kind === 'agent' && s.status === 'input') ? '等待续查' : '等待补充'
  if (steps.some((s) => s.status === 'expired')) return '待人工处理'
  if (item.status === 'error' && steps.some((s) => s.kind === 'operation' && s.status === 'done'))
    return '部分成功'
  return ''
}
