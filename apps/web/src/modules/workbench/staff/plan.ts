export type Assignment = {
  assignmentId: string
  agentId: string
  version: number
  mode: 'position' | 'delegated'
  expiresMs: number
  inventory?: { id: string; sku: string }[]
  purchase?: boolean
}
export type PlanKind = 'daily' | 'weekdays' | 'weekly' | 'event'
export type PlanForm = {
  planId: string
  kind: PlanKind
  assignmentId: string
  text: string
  hours: number
  source: string
  time: string
  weekday: number
  catchup: boolean
  useMemory: boolean
  inventoryId?: string
}
export type Plan = Partial<PlanForm> &
  Pick<PlanForm, 'planId' | 'kind'> & {
    revision: number
    enabled: boolean
    nextDue?: number
    lastSlot?: number
    lastDecision?: string
    skippedCount?: number
    lastSkippedMs?: number
  }
type Brief = { caseId: string; revision: number; trial: boolean; state: string }
export type CaseFile = Brief & {
  staffId: string
  personal: boolean
  jobId: string
  jobState?: string
  purchase?: { state: string; jobId: string; purchaseStep?: string; retryable?: boolean }
  answer?: string
  answerDigest?: string
  dueMs: number
  rounds: { jobId: string; round: number; createdMs: number }[]
  actions: { jobId: string; action: string; actor: string; createdMs: number; evidence?: string }[]
}
export type Memory = { memoryId: string; text: string; pinned: boolean; evidence: string; revision: number }
export type Employee = {
  staffId: string
  title: string
  supervisor: string
  state: string
  revision: number
  verifiedCaseId?: string
  assignments: Assignment[]
  cases: Brief[]
  plans: Plan[]
}
export type Options = {
  staffIds: string[]
  supervisors: string[]
  sources: string[]
  releases: { basisId: string; agentId: string; version: number; title: string; expiresMs: number }[]
}
export type Tab = 'cases' | 'plans' | 'memories' | 'baseline' | 'profile'
export const tabLabels: Record<Tab, string> = {
  cases: '事项',
  plans: '计划与事件',
  memories: '人工记忆',
  baseline: '人工基准',
  profile: '档案与派工',
}
export const statuses: Record<string, string> = {
  active: '在岗',
  trial: '试岗',
  paused: '已停用',
  retired: '已离岗',
  working: '办理中',
  review: '待核验',
  closed: '已结案',
  human: '待人工接管',
  failed: '需处理',
  waiting: '待填写办理内容',
  confirm: '待本人确认',
  ready: '待提交',
  interaction_required: '待本人授权',
  enterprise_pending: '等待企业处理',
  unknown: '结果待核对',
  receipt: '已收到回执，待办结',
  cancelled: '已取消',
}
export const formatTime = (time: number) =>
  new Date(time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
export const roleLabel = (role: Assignment) =>
  role.agentId + ' · 第 ' + role.version + ' 版 · ' + (role.mode === 'position' ? '岗位身份' : '本人委托')
export const needsAttention = (state: string) =>
  [
    'human',
    'review',
    'failed',
    'waiting',
    'confirm',
    'ready',
    'interaction_required',
    'enterprise_pending',
    'unknown',
    'receipt',
  ].includes(state)
export function attention(employee: Pick<Employee, 'state' | 'plans' | 'cases'>) {
  const cases = employee.cases.filter(
    (item) =>
      item.state === 'human' || (['active', 'trial'].includes(employee.state) && needsAttention(item.state)),
  ).length
  const plans =
    employee.state === 'active'
      ? employee.plans.filter(
          (item) =>
            !item.enabled && (item.lastDecision === 'review_required' || item.lastDecision === 'revoked'),
        ).length
      : 0
  return { cases, plans }
}
export function availableTabs(state: string, plan: boolean, memory: boolean, baseline = false): Tab[] {
  const items: Tab[] = ['cases']
  if (state === 'active' && plan) items.push('plans')
  if (state === 'active' && memory) items.push('memories')
  if (baseline) items.push('baseline')
  items.push('profile')
  return items
}
export function checkedPlan(input: PlanForm) {
  const { kind, planId, assignmentId, text, hours, source, time, weekday, catchup, useMemory } = input
  if (
    !/^[A-Za-z0-9_-]{1,96}$/.test(planId) ||
    !assignmentId ||
    !text.trim() ||
    !Number.isInteger(hours) ||
    hours < 1 ||
    hours > 744
  )
    return
  if (input.inventoryId && useMemory) return
  const base = {
    kind,
    planId,
    assignmentId,
    text: text.trim(),
    hours,
    useMemory,
    ...(input.inventoryId ? { inventoryId: input.inventoryId } : {}),
  }
  if (kind === 'event') return source ? { ...base, source } : undefined
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return
  if (kind === 'weekly' && (!Number.isInteger(weekday) || weekday < 1 || weekday > 7)) return
  return { ...base, time, catchup, ...(kind === 'weekly' ? { weekday } : {}) }
}
export function memoryWarning(text: string, evidence: string, pinned: boolean, otherPinned: number) {
  if (!text.trim() || Array.from(text.trim()).length > 500) return '请填写不超过 500 字的记忆内容'
  if (!evidence.trim()) return '请填写人工核实依据'
  if (pinned && otherPinned >= 3) return '每个范围最多置顶 3 条，请先取消其他置顶'
  return ''
}
