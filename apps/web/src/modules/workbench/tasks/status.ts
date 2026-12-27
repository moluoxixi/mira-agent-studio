import { isJob, type JobSummary } from '@mira/contracts/platform'
import { isRegisteredKey } from '@mira/contracts/tool-binding'

const states: Record<string, string> = {
  scheduled: '已预约',
  queued: '排队中',
  running: '执行中',
  needs_input: '待补充',
  waiting: '待办理',
  confirm: '待确认',
  ready: '待发送',
  interaction_required: '待企业授权',
  enterprise_pending: '等待企业处理',
  unknown: '待核对原单',
  receipt: '已收到回执',
  succeeded: '已完成',
  cancelled: '已取消',
  failed: '执行失败',
  rejected: '未获批准',
}
const tools: Record<string, string> = {
  stock_lookup: '查询库存',
  submit_outbound: '申请出库',
  get_outbound: '查出库单',
  purchase_fulfillment: '采购、预留与发货',
  cancel_outbound: '撤回出库申请',
  stock_availability: '查看库存余量',
}
export const jobLabel = (state: string) => states[state] ?? '状态待核对'
export const toolLabel = (name: string) =>
  isRegisteredKey(name) ? '企业工具' : Object.hasOwn(tools, name) ? tools[name] : name
export const cancelableRead = (job: JobSummary) => job.cancelReadyRead === true && isJob(job)
export const activeJob = (state: string) => state === 'queued' || state === 'running'
