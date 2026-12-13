import type { Capability, ChatRequest, Service, IsolationRecord } from './types.ts'
import type { ResourceFile, TurnStatus } from './web.ts'

export const employeeLabels = { trial: '试岗', active: '在岗', paused: '已停用', retired: '已离岗' } as const
export type EmployeeStatus = keyof typeof employeeLabels
export type Lane = 'post' | 'personal'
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
}
export type CaseOutput = {
  actions?: import('./execution.ts').ActionSummary[]
  suggestion?: string
  artifacts?: ResourceFile[]
  id: string
  status: TurnStatus
  title: string
  v: number
  agent: string
  answer?: string
  error?: string
  evidence?: ResourceFile[]
  files?: string[]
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
export type StaffPlan = {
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
}
export type Assignment = {
  eventEpoch?: string
  caseId: string
  lane: Lane
  by: string
  access: string
  rev: number
  previous?: string
  useMemory?: boolean
  memories: { id: string; rev: number }[]
}
