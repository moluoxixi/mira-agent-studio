import type { ResourceFile } from './files.ts'
import type { ChatRequest } from './sessions.ts'
export type TurnStatus =
  'scheduled' | 'approval' | 'queued' | 'running' | 'paused' | 'done' | 'cancelled' | 'error' | 'rejected'
export type Timeline = { at: number; text: string; runId?: string }
export type Conversation = {
  id: string
  title: string
  agent: string
  name: string
  icon: number
  v: number
  created: number
  updated: number
  pinned: boolean
  count: number
  status: TurnStatus
  current: boolean
  match?: string
}

export type JobReceipt = { id: string; session: string }
export type ApprovalCommand = {
  op: 'approve' | 'reject'
  team: string
  id: string
  approvalRequestId: string
  expectedRevision: number
  commandId: string
  proof?: string
  reason?: string
}
export type ApprovalReceipt = {
  ok: true
  approvalRequestId: string
  attempt: number
  decision: 'approved' | 'rejected'
}
export type JobSubmission = {
  op: 'send'
  team: string
  agent: string
  v: number
  session?: string
  text: string
  files?: ResourceFile[]
  nonce: string
  replaces?: string
  confirmCorrection?: boolean
  operation?: ChatRequest['operation']
  confirmed?: boolean
  due?: number
  approval?: boolean
  reason?: string
}
export type JobListRequest = {
  op: 'list'
  team: string
  session?: string
  search?: string
  known?: Record<string, string>
}
