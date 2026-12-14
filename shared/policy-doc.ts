import type { Origin } from './knowledge.ts'
import type { StaffMemory, Lane } from './staff.ts'
import type { DocumentMeta } from './web.ts'

export type PolicyEdition = {
  doc: string
  v: number
  meta: DocumentMeta
  topic: string
  scope: string
  part: number
  sentence: number
  owner: string
  approver: string
  submittedBy: string
  submitted: number
  from: number
  until: number
  decision?: 'approved' | 'rejected' | 'withdrawn'
  decided?: number
  reason?: string
  endedBy?: string
  originalUntil?: number
}

export type PolicyDocument = {
  doc: string
  owner: string
  approver: string
  editions: PolicyEdition[]
}

// A newer effective edition supersedes all earlier editions permanently. Expiration
// does not reinstate the old rule. Approval cannot be backdated.
export function effectiveEdition(policy: PolicyDocument, now = Date.now()) {
  const last = policy.editions
    .filter((e) => e.decision === 'approved' && e.decided && e.decided <= now && e.from <= now)
    .sort((a, b) => b.v - a.v)[0]
  return last && now < last.until ? last : undefined
}
export function editionStatus(p: PolicyDocument, e: PolicyEdition, now = Date.now()) {
  if (e.decision === 'rejected') return '已驳回'
  if (e.decision === 'withdrawn') return '已撤回'
  if (!e.decision) return '待审核'
  if (now >= e.until) return '已过期'
  if (e.from > now) return '待生效'
  return effectiveEdition(p, now)?.v === e.v ? '现行' : '历史'
}

export const verdicts = { verified: '已核验', error: '发现错误', unknown: '无法核验' } as const
export type PolicyVerdict = keyof typeof verdicts
export const factKinds = { quote: '直接引用', calculation: '计算', inference: '推断' } as const
export type PolicyCitation = Origin & {
  doc: string
  version: number
  part: string
  sentence: number
  scope: string
  topic: string
  name: string
  from: number
  until: number
}
export type PolicyFinding = {
  status: PolicyVerdict
  kind: keyof typeof factKinds
  message: string
  citations: PolicyCitation[]
}
export type PolicyVerification = {
  status: PolicyVerdict
  label: string
  checkedAt: number
  next: string
  findings: PolicyFinding[]
}
export type PolicyCheckOptions = { libraries?: string[]; question?: string; operation?: boolean }
export const issueLabels = {
  missing: '缺少依据',
  expired: '制度已过期',
  conflict: '有效制度冲突',
  mismatch: '结论与依据不符',
  incomplete: '条件或证据不足',
} as const
export type PolicyIssue = {
  id: string
  library: string
  doc?: string
  topic: string
  reason: keyof typeof issueLabels
  owner: string
  first: number
  last: number
  count: number
  result?: string
  resolvedBy?: string
  resolvedAt?: number
}
export type PolicyTodo = {
  id: string
  title: string
  owner: string
  due: number
  route: string
  action: string
}
export type ReviewMemory = StaffMemory & {
  sourceJob?: string
  sourceCase?: string
  staffRev?: number
  reviewBy?: number
  confirmedBy?: string
  confirmedAt?: number
  previousOrigins?: Origin[]
}
export type MemoryReviewRow = {
  staff: string
  name: string
  id: string
  lane: Lane
  text: string
  rev: number
  reviewBy: number
  reason: string
  confirmedBy?: string
  confirmedAt?: number
  origins: Origin[]
  replacements: Origin[]
  previousOrigins?: Origin[]
  canConfirm: boolean
}
export type PolicyLinkView = {
  id: string
  name: string
  direction: 'incoming' | 'outgoing'
  state: 'pending' | 'active' | 'paused' | 'revoked'
  rev: number
  service?: string
  record: string
  revokeSeconds: number
  concurrency: number
  availability: number
  charge: string
  until: number
  count: number
  tested: boolean
  pair: boolean
  probeDoc?: string
  confirmed?: number
  probes?: { name: string; decision: string; at: number; v?: number; part?: string; ms: number }[]
}
export type PolicyBoard = {
  policies: PolicyDocument[]
  issues: PolicyIssue[]
  memories: MemoryReviewRow[]
  links: PolicyLinkView[]
  tasks: { id: string; name: string; origins: Origin[] }[]
  todos: PolicyTodo[]
}
export type PolicyPassage = {
  meta: DocumentMeta & { status?: string }
  lines: string[]
  part: number
  quote: string
}
export type PolicyMutation = (input: import('./types.ts').Action, success: string) => Promise<boolean>
export const policyMinute = (time: number) => {
  const date = new Date(time)
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
