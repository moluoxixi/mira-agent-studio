import type { Service, Capability } from './mcp.ts'
import type { Origin } from './knowledge.ts'

export type EmployeeStatus = 'trial' | 'paused' | 'active' | 'retired'
export type Lane = 'post' | 'personal'
export type StaffRecipient = { id: string; level: 'progress' | 'conclusion' }
export type EventPlanRequest = {
  op: 'plan'
  repeat: 'event'
  team: string
  staff: string
  staffRev: number
  title: string
  text: string
  agent: string
  lane: 'post'
  useMemory: boolean
  recipients: StaffRecipient[]
  source: string
  hours: number
  id?: string
  rev?: number
  gatewayGrant?: string
}
export type EventPlanReceipt = { id: string; path: string; token: string }
export type StaffHandover = {
  stamp: string
  cases: { id: string; title: string; status: CaseStatus }[]
  memories: { id: string; text: string }[]
  plans: { id: string; title: string }[]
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
export type Badge = {
  id: string
  name: string
  code: string
  department: string
  title: string
  status: EmployeeStatus
  rev: number
}
export type StaffTool = {
  service: Pick<Service, 'id' | 'name' | 'approval'>
  cap: Capability
  limit?: string
}
export type CaseStatus =
  'review' | 'cancelled' | 'waiting' | 'offered' | 'working' | 'human' | 'failed' | 'closed'
export type CaseEvent = { at: number; by: string; action: string; note?: string; job?: string }
export type StaffMemory = {
  origins?: Origin[]
  id: string
  lane: Lane
  text: string
  pinned: boolean
  rev: number
  by: string
  updated: number
}
