import type { Capability, ChatRequest, Service, IsolationRecord } from './types.ts'
import type { ResourceFile, TurnStatus } from './web.ts'

export const employeeLabels = { trial: '试岗', active: '在岗', paused: '已停用', retired: '已离岗' } as const
export type EmployeeStatus = keyof typeof employeeLabels
export type Lane = 'post' | 'personal'
export type StaffRecipient = { id: string; level: 'progress' | 'conclusion' }
export const staffConclusions = ['核对通过', '未通过', '需要补充材料', '已转人工核对'] as const
export type StaffHandover = {
  stamp: string
  cases: { id: string; title: string; status: CaseStatus }[]
  memories: { id: string; text: string }[]
  plans: { id: string; title: string }[]
}
// Issued exclusively by Staff.context after rechecking the live case and rule.
// The broker must independently attest the employee and the delegating principal.
export type StaffAuthority = {
  team: string
  lane: Lane
  employeeId: string
  code: string
  by: string
  caseId: string
  jobId: string
  agent: string
  version: number
  scope: string
  until: number
  trial: boolean
  rule?: string
  operation?: { service: string; cap: string }
  recipients: { id: string; level: 'progress' | 'conclusion' | 'detail' }[]
}
export type TrialReceipt = {
  staff: string
  code: string
  caseId: string
  job: string
  agent: string
  v: number
  grant: string
  proof: string
  by: string
  name: string
  at: number
}
export type StaffDelivery = {
  id: string
  staff: string
  code: string
  name: string
  level: StaffRecipient['level']
  status: CaseStatus
  conclusion?: string
}
export type StaffPerformance = {
  lane: Lane
  total: number
  completed: number
  cancelled: number
  reviewed: number
  firstPassed: number
  passed: number
  takeovers: number
  overdue: number
  firstPassRate?: number
  passRate?: number
  takeoverRate?: number
  cost: number
  estimated: boolean
  unpriced: boolean
  unitCost?: number
  baselineMinutes?: number
  savedMinutes?: number
  items: {
    id: string
    title: string
    status: CaseStatus
    created: number
    ended?: number
    deadline: number
    overdue: boolean
    firstPassed: boolean
    reviewed: boolean
    passed: boolean
    takeover: boolean
    cost: number
    estimated: boolean
    unpriced: boolean
  }[]
}
export type ToolGrant = { service: string; cap: string; field?: string; values?: string[] }
export type Badge = {
  id: string
  name: string
  code: string
  department: string
  title: string
  status: EmployeeStatus
  rev: number
}
export type Employee = Badge & {
  activated?: boolean
  trial?: TrialReceipt
  postGrant?: string
  handover?: { by: string; from: string; to: string; at: number; count: number }
  sealedThrough?: number
  manager: string
  duties: string
  dispatchers: string[]
  agents: { id: string; v: number; hash: string }[]
  tools: ToolGrant[]
  until?: number
}
export type StaffTool = {
  service: Pick<Service, 'id' | 'name' | 'approval'>
  cap: Capability
  limit?: string
}
export type EmployeeView = Badge & {
  managerName: string
  manage: boolean
  profile?: Employee
  planGrants?: (PlanGrant & { label: string; reference: string })[]
  duties: string
  until?: number
  abilities: { id: string; name: string; v: number; ready: boolean; personal: boolean; tools: StaffTool[] }[]
  open: number
  attention: number
}
export const caseLabels = {
  offered: '待接单',
  working: '执行中',
  review: '待确认',
  waiting: '等待中',
  human: '人工接管',
  failed: '需处理',
  closed: '已结案',
  cancelled: '已取消',
} as const
export type CaseStatus = keyof typeof caseLabels
export const finalCase = (status: CaseStatus) => status === 'closed' || status === 'cancelled'
export type CaseEvent = { at: number; by: string; action: string; note?: string; job?: string }
export type StaffCase = {
  postGrant?: string
  delegatedUntil?: number
  id: string
  staff: string
  lane: Lane
  title: string
  instruction: string
  agent: string
  created: number
  updated: number
  rev: number
  deadline: number
  remindAt?: number
  escalated?: number
  takenBy?: string
  ended?: number
  status: CaseStatus
  events: CaseEvent[]
  parent?: string
  child?: string
  accepted?: boolean
  from?: string
  event?: { source: string; id: string; reference: string }
  plan?: string
  job?: string
  jobStatus?: TurnStatus
  trial?: boolean
  confirmation?: TrialReceipt
  recipients?: StaffRecipient[]
  conclusion?: string
  reviewed?: { by: string; at: number; passed: boolean }
  reworks?: number
  takeover?: boolean
  overdue?: boolean
  baselineMinutes?: number
}
export type CaseOutput = {
  canRetry?: boolean
  pauseReason?: import('./web.ts').WorkItem['pauseReason']
  assignedReviewer?: string
  deadline?: number
  actions?: import('./execution.ts').ActionSummary[]
  suggestion?: string
  artifacts?: ResourceFile[]
  artifactDenied?: string
  id: string
  status: TurnStatus
  title: string
  v: number
  agent: string
  answer?: string
  error?: string
  evidence?: ResourceFile[]
  files?: string[]
  originalSlots?: number[]
  attachmentDenied?: string
  runId?: string
  due: number
  hidden?: boolean
  operation?: ChatRequest['operation']
  operationName?: string
  continued?: boolean
  useMemory?: boolean
  memoryReferences?: (string | null)[]
  isolation?: Pick<
    IsolationRecord,
    'provider' | 'state' | 'policyChecked' | 'harnessCompleted' | 'engine' | 'rounds' | 'environment'
  >
}
export type CaseSummary = Omit<StaffCase, 'events' | 'instruction'>
export type CaseDetail = StaffCase & { outputs: CaseOutput[] }
export type StaffMemory = {
  origins?: import('./knowledge.ts').Origin[]
  id: string
  lane: Lane
  text: string
  pinned: boolean
  rev: number
  by: string
  updated: number
}
export const repeatLabels = {
  daily: '每天',
  weekdays: '周一至周五',
  weekly: '每周',
  event: '业务事件',
} as const
// An optional prerequisite for activating a plan. These opaque fingerprints
// cannot authenticate a request or authorize any outbound operation.
export type PlanGrant = { source: string; approval: string; expires: number }
export type StaffPlan = {
  postGrant?: string
  gatewayGrant?: PlanGrant
  recipients?: StaffRecipient[]
  source?: string
  by: string
  id: string
  title: string
  instruction: string
  agent: string
  useMemory?: boolean
  repeat: keyof typeof repeatLabels
  time: string
  day: number
  hours: number
  next: number
  active: boolean
  error?: string
  last?: string
  rev: number
}
export type StaffBoard = {
  roster: EmployeeView[]
  colleagues: Badge[]
  current?: string
  cases: CaseSummary[]
  memories: StaffMemory[]
  plans: StaffPlan[]
  deliveries?: StaffDelivery[]
  contacts?: { id: string; name: string }[]
  trials?: CaseSummary[]
  pendingTrial?: string
  activationReason?: string
}
export type Assignment = {
  eventEpoch?: string
  until?: number
  grant?: string
  trial?: boolean
  caseId: string
  lane: Lane
  by: string
  access: string
  rev: number
  previous?: string
  useMemory?: boolean
  memories: { id: string; rev: number }[]
}
