import type { Aggregate } from './web.ts'
import type { Model } from '@mira/contracts/models'

export const purposes = { live: '正式办理', retry: '重试', trial: '试跑', review: 'AI 评审' }
export type Purpose = keyof typeof purposes
export const services = { mcp: 'MCP', knowledge: '外部知识库', a2a: '远端 A2A', workspace: '执行环境' }
export type External = { kind: keyof typeof services; service: string; units?: number; id?: string }
export type Result = {
  status: 'done' | 'error' | 'cancelled'
  input?: number
  output?: number
  estimated?: boolean
}
export type ExternalResult = Pick<Result, 'status'> & { units?: number; amount?: number }
export const pricing = { free: '明确免费', priced: '已定价', unknown: '未定价' }
export type PricedModel = Model & { free?: boolean }
export function priceOf(m: PricedModel): keyof typeof pricing {
  if (m.free === true) return 'free'
  const { inputPrice: a, outputPrice: b } = m
  return a != null && b != null && Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b >= 0 && a + b > 0
    ? 'priced'
    : 'unknown'
}
export const scopes = {
  platform: '平台分配',
  team: '全团队',
  member: '成员',
  employee: '数字员工',
  agent: 'Agent',
  model: '模型',
}
export const periods = { day: '每日', month: '自然月', task: '单次任务' }
export const dimensions = { calls: '调用次数', tokens: 'Token', cost: '费用（元）' }
export type Scope = keyof typeof scopes
export type Period = keyof typeof periods
export type Target = { scope: Scope; target: string }
export type Limit = Target & {
  id: string
  period: Period
  calls: number
  tokens: number
  cost: number
  rpm: number
  concurrent: number
}
export type Grant = {
  id: string
  limit: string
  scope: Scope
  target: string
  root?: string
  metric: 'calls' | 'cost'
  amount: number
  until: number
  at: number
  user: string
  reason: string
  state: 'pending' | 'approved' | 'rejected' | 'expired'
  decided?: number
  by?: string
  note?: string
}
export type Balance = Limit & {
  reset: number
  used: Volume
  held: Volume
  extra: Volume
  minute: number
  running: number
  root?: string
  grants: string[]
}
export type Volume = { cost: number; tokens: number; calls: number }
export const signals = {
  budget: '预算使用率（%）',
  spend: '异常消费（元）',
  failure: '调用失败率（%）',
  offline: '服务不可用（连续失败次数）',
}
export type Rule = Target & {
  id: string
  logSource?: string
  signal: keyof typeof signals
  thresholds: number[]
  limit?: string
  metric: keyof Volume
  window: number
  minimum: number
  restrict: boolean
  owner: string
}
export type Alert = Target & {
  id: string
  event?: string
  source?: string
  from?: number
  to?: number
  rule: string
  owner: string
  at: number
  title: string
  value: number
  threshold: number
  restricted: boolean
  until: number
  ack?: number
  by?: string
  claimed?: number
  transferred?: number
  transferredBy?: string
  resolved?: number
  resolvedBy?: string
  revision?: number
  recovered?: number
  reason?: string
  root?: string
}
export type BillingTodo = {
  id: string
  title: string
  at: number
  due: number
  owner: string
  path: string
  action: string
}
export type Rate = {
  id: string
  kind: External['kind']
  service: string
  unit: string
  price?: number
  source: 'provider' | 'estimate' | 'unknown'
}
export type Baseline = {
  id: string
  minutes: number
  hourly: number
  reviewMinutes: number
  sample: number
  from: number
  to: number
}
export type Charge = {
  id: string
  at: number
  end?: number
  run: string
  root: string
  trace: string
  parent?: string
  staffCase?: string
  user: string
  employee?: string
  agent: string
  model: string
  kind: 'model' | External['kind']
  purpose: Purpose
  status: 'reserved' | 'running' | 'void' | Result['status']
  expires?: number
  pricing: keyof typeof pricing
  inputPrice?: number
  outputPrice?: number
  reservedCost: number
  reservedTokens: number
  input?: number
  output?: number
  original?: number
  amount?: number
  estimated?: boolean
  pending?: boolean
  receipt?: string
  service?: string
  unit?: string
  units?: number
  price?: number
  source?: Rate['source']
  rework?: boolean
}
export type Invoice = {
  id: string
  at: number
  call: string
  amount: number
  input?: number
  output?: number
  matched?: string
  prior?: number
  delta?: number
  by: string
}
export type Decision = {
  id: string
  at: number
  action: string
  target: string
  by: string
  reason: string
  before?: unknown
  after?: unknown
  root?: string
  run?: string
  call?: string
  receipt?: string
  staffCase?: string
  count?: number
}
export type Count = { pass: number; total: number }
export const rateNames = {
  tasks: '业务任务完成率',
  runs: '运行成功率',
  calls: '模型调用成功率',
  accepted: '人工验收通过率',
  first: '无需返工完成率',
}
export type Rates = Record<keyof typeof rateNames, Count>
export type Group = Aggregate & {
  runs: number
  waiting: number
  active: number
  input: number
  output: number
  tasks: number
  doneTasks: number
  unpriced: number
  estimated: number
  pending: number
  external: number
  reserved: number
  callDone: number
  callEnded: number
  legacy: number
  legacyCalls: number
  estimatedCost: number
  externalCost: number
}
export const roundMoney = (v: number) => Math.round(v * 1e8) / 1e8
export const showNumber = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 8 })
export const yuan = (n: number | undefined) => (n == null ? '未计价' : '¥' + showNumber(n))
export const ratio = ({ pass, total }: Count) =>
  total ? ((pass * 100) / total).toFixed(1).replace(/\.0$/, '') + '%' : '暂无数据'
export const ledgerStatuses = {
  reserved: '预留中',
  running: '执行中',
  void: '已释放',
  done: '已完成',
  error: '失败',
  cancelled: '已取消',
}
export const sourceNames = { estimate: '平台估算', provider: '服务方回传', unknown: '暂未计价' }
export const grantStates = { pending: '待审批', approved: '已批准', rejected: '已驳回', expired: '已到期' }
export const breakdowns = {
  members: '成员',
  employees: '数字员工',
  agents: 'Agent',
  models: '模型',
  cases: '业务事项',
  roots: '根任务',
}
export type Monitor = {
  id: string
  status: string
  owner: string
  at: number
  cost: number
  pending: number
  active: number
  steps: { id: string; type: string; status: string; ms: number }[]
  runs: { id: string; parent?: string; agent: string; status: string; ms: number; workspace?: string }[]
  staffCase?: string
  employee?: string
}
export type Insight = {
  id: string
  name: string
  sample: number
  success: number
  cost: number
  retry: number
  tokens: number
  previousCost: number
  previousSample: number
  roots: string[]
  suggestions: string[]
  perSuccess?: number
  model: string
  incomplete: boolean
}
export type Staffing = {
  id: string
  cases: number
  passed: number
  operation: number
  rework: number
  review?: number
  perSuccess?: number
  minutes?: number
  net?: number
  incomplete: boolean
}
export type Panel = {
  limits: Balance[]
  requestable: Limit[]
  rules: Rule[]
  alerts: Alert[]
  grants: Grant[]
  baselines: Baseline[]
  rates: Rate[]
  invoices: Invoice[]
  audits: Decision[]
}
export type Overview = {
  id: string
  name: string
  totals: Group
  rates: Rates
  users: number
  agents: number
  employees: number
  mean: number
  p95: number
  today: Volume
  month: Volume
  budget?: number
  unknown: number
  unknownToday: number
  allocation?: Limit
}
export type Report = Record<keyof typeof breakdowns, Group[]> & {
  since: number
  until: number
  previous: number
  days: Group[]
  totals: Group
  rates: Rates
  mean: number
  p95: number
  minute: number
  running: number
  monitor: Monitor[]
  charges: Charge[]
  restricted: Group
  failure: number
  retry: number
  review: number
  rework: number
  insights: Insight[]
  staffing: Staffing[]
  quality: { accuracy: Count; coverage: Count }
}
export type PlatformRow = Overview & {
  requests: Pick<Grant, 'id' | 'metric' | 'amount' | 'reason' | 'until'>[]
}
export type Commit = (payload: import('./types.ts').Action) => Promise<boolean>
export type Dialog = (op: string, initial?: Record<string, unknown>) => void
export type Drill = (
  key: 'user' | 'agent' | 'employee' | 'model' | 'staffCase' | 'root' | 'call',
  id: string,
) => void
