export type { Link, AgentDirectory } from '@mira/contracts/agents'
import type { Connector } from '@mira/contracts/connections'
export type { EndpointKind, Connector } from '@mira/contracts/connections'
export type { DocumentMeta, Excerpt } from '@mira/contracts/knowledge'
import type { ResourceFile } from '@mira/contracts/files'
export type { ResourceFile } from '@mira/contracts/files'
import type { TurnStatus, Timeline, Conversation } from '@mira/contracts/jobs'
export type { TurnStatus, Timeline, Conversation } from '@mira/contracts/jobs'
import type { SandboxInfo } from '@mira/contracts/platform'
export type { SandboxInfo } from '@mira/contracts/platform'
import type { AgentConfig, Audience, Sample } from '@mira/contracts/agents'
import type { ChatRequest } from '@mira/contracts/sessions'
export type Endpoint = Connector & { key?: string }
export const jobLabel: Record<TurnStatus, string> = {
  scheduled: '已定时',
  approval: '待审批',
  queued: '排队中',
  running: '运行中',
  paused: '已暂停',
  done: '已完成',
  cancelled: '已取消',
  error: '失败',
  rejected: '已驳回',
}
export const pendingJob = (s: TurnStatus) => ['scheduled', 'approval', 'queued', 'running'].includes(s)
export type WorkItem = {
  activity?: import('@mira/contracts/sessions').Activity
  runningSince?: number
  environments?: import('./execution.ts').Environment[]
  pauseReason?: 'manual' | 'input' | 'login'
  progress?: import('./execution.ts').Progress
  actions?: import('./execution.ts').ActionSummary[]
  suggestion?: string
  artifacts?: ResourceFile[]
  answerDenied?: string
  attachmentDenied?: string
  artifactDenied?: string
  origins?: import('./knowledge.ts').Origin[]
  withheld?: boolean
  id: string
  team: string
  owner: string
  by: string
  agent: string
  name: string
  icon: number
  v: number
  session: string
  created: number
  updated: number
  due: number
  status: TurnStatus
  attempt: number
  text: string
  files: ResourceFile[]
  operation?: ChatRequest['operation']
  /** Revision the initiator acknowledged after the worker lost its lease or the answer failed. */
  receiptClosedAtRevision?: number
  /** Read-time view of an explicit, approved business result. Never persisted on a job. */
  operationResult?: {
    id: string
    kind: import('./business.ts').OperationKind
    source: string
    at: number
    fields: Record<string, string | number | boolean>
    canClose?: true
  }
  verification?: import('./quality.ts').Verification
  dataVerification?: import('./verification.ts').DataVerification
  policyVerification?: import('./policy-doc.ts').PolicyVerification
  answer: string
  error?: string
  history: Timeline[]
  sources: string[]
  evidence?: ResourceFile[]
  collaborators?: ResourceFile[]
  requiredApproval?: boolean
  skills: string[]
  runId?: string
  rating?: 'good' | 'bad'
  ms?: number
  tokens?: number
  needsApproval?: boolean
  reason?: string
  operationName?: string
  approvalSeal?: { by: string; at: number; proof: string }
  resourceStamp?: string
  assignedReviewer?: string
  deadline?: number
  replaces?: string
  requiresLogin?: boolean
  approvedBy?: string
  via?: 'a2a' | 'web' | 'staff'
  assignment?: import('./staff.ts').Assignment
  requestedBy?: string
  messageId?: string
  caller?: string
}
export type WorkSummary = Pick<
  WorkItem,
  | 'id'
  | 'by'
  | 'owner'
  | 'agent'
  | 'name'
  | 'icon'
  | 'v'
  | 'session'
  | 'created'
  | 'updated'
  | 'due'
  | 'status'
  | 'attempt'
  | 'reason'
  | 'operationName'
  | 'error'
  | 'needsApproval'
  | 'requiredApproval'
  | 'via'
  | 'pauseReason'
  | 'replaces'
  | 'assignedReviewer'
  | 'deadline'
  | 'requestedBy'
  | 'actions'
  | 'withheld'
> & { title: string; approvalRequestId?: string }
export type WorkList = {
  conversations: Conversation[]
  jobs: WorkSummary[]
  approvals: WorkSummary[]
  items: WorkItem[]
  order?: string[]
  more?: boolean
}

// The streamed task body and its separately recorded rating may change independently.
export const itemRevision = (j: WorkItem) =>
  [
    j.updated,
    j.status,
    j.attempt,
    j.rating || '',
    j.withheld ? 'hidden' : '',
    j.answerDenied || '',
    j.attachmentDenied || '',
    j.artifactDenied || '',
    ...(j.operationResult ? [j.operationResult.id] : []),
  ].join('/')
export const reviewLabel = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已驳回',
  withdrawn: '已撤回',
  expired: '已失效',
} as const
export type Review = {
  id: string
  by: string
  user: string
  at: number
  name: string
  agent: string
  rev: number
  hash: string
  checkRev: number
  audience: Audience
  members: string[]
  note: string
  restore?: number
  proof?: import('./types.ts').TestProof
  releaseRev?: number
  pilot?: string[]
  assigned?: string
  transfers?: { at: number; from?: string; to?: string; reason: string }[]
  deadline?: number
  status: keyof typeof reviewLabel
  decided?: number
  reviewer?: string
  reason?: string
}
export type CatalogKind = 'skill' | 'agent' | 'prompt' | 'knowledge' | 'mcp'
export const catalogLabels: Record<CatalogKind, string> = {
  skill: 'Skill',
  agent: 'Agent 模板',
  prompt: '角色提示词',
  knowledge: '知识文档',
  mcp: 'MCP 服务',
}
// Only services the receiving team can rediscover with its own connection.
// A library's grants and a managed business route stay with their owner.
export const catalogMcp = (s: import('@mira/contracts/mcp').Service) =>
  !s.api && !s.managedApi && (s.type === 'sample' || s.type === 'http')
export type Contribution = {
  /** Derived for obsolete listings. The old record stays in the owner database. */
  historyOnly?: boolean
  requireLookup?: boolean
  id: string
  family: string
  revision: number
  team: string
  teamName: string
  user: string
  by: string
  at: number
  status: keyof typeof reviewLabel | 'removed'
  kind: CatalogKind
  name: string
  description: string
  source: string
  version: number
  slug?: string
  icon?: number
  starter?: string
  body: string
  files?: ResourceFile[]
  note: string
  reviewer?: string
  decided?: number
  reason?: string
  audience: 'public' | 'selected' | 'team'
  targets: string[]
}
export type Prompt = {
  id: string
  owner: string
  name: string
  scope: 'personal' | 'team'
  versions: { v: number; at: number; by: string; body: string }[]
}
export type Quota = {
  scope: 'team' | 'member' | 'agent' | 'model'
  id: string
  calls: number
  tokens: number
  cost: number
  rpm: number
  concurrent: number
}
export const scopeLabels = { team: '全团队', member: '成员', agent: 'Agent', model: '模型' } as const
export type Aggregate = {
  id: string
  name: string
  calls: number
  tokens: number
  cost: number
  errors: number
  ms: number
  good: number
  bad: number
  completed: number
  stopped: number
}
export type Metrics = {
  totals: Aggregate
  days: Aggregate[]
  agents: Aggregate[]
  members: Aggregate[]
  models: Aggregate[]
  quotas: (Quota & { usage: Aggregate; minute: number; running: number })[]
  p95: number
  since: number
}
export type Snapshot = { config: AgentConfig; checks?: Sample[]; version: number }
export type PlatformTeam = {
  id: string
  name: string
  members: number
  agents: number
  live: number
  connections: number
  today: number
  budget: number
  ceiling: number
}
export type RuntimeReview = {
  at: number
  waiting: number
  expired: number
  receipts: number
  manual: number
  pending: number
  cleanup: number
  notices: boolean
}
export type PlatformInfo = {
  review?: RuntimeReview
  sandbox?: SandboxInfo
  storage?: { online: boolean; objects: boolean; cleanup: boolean }
  queue?: { online: boolean; delivered: number }
  telemetry?: { mode: 'otlp' | 'langfuse'; online?: boolean; sent: number; dropped: number }
  bao?: boolean
  teams: PlatformTeam[]
  accounts: number
  pending: number
  active: number
  oidc: boolean
  broker: boolean
  local: boolean
}
