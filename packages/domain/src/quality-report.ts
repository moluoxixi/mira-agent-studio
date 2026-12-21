import type { Verification } from '@mira/contracts/quality'
import type { Receipt, RuleResult } from './quality.ts'
export type QualityStatus = Verification['status']
export const verdictNames = { verified: '已核验', wrong: '发现错误', unknown: '无法核验' }
export const scenarios = {
  chat: '普通问答',
  tool: '工具操作',
  staff: '岗位与委托',
  document: '资料与文件',
  report: '开放式报告',
}
export type Scenario = keyof typeof scenarios
export const caseNames = {
  open: '待核实',
  assigned: '核实中',
  rejected: '已驳回',
  accepted: '待回归',
  closed: '已结案',
}
export type CaseStatus = keyof typeof caseNames
export type CaseEvent = { at: number; action: string; reason: string; by: string }
export type CaseView = {
  id: string
  rev: number
  agent: string
  version: number
  status: CaseStatus
  reason: string
  at: number
  count: number
  assignee?: string
  history: CaseEvent[]
  mine: boolean
  manage: boolean
  suggestions: string[]
  sample?: string
  fixedVersion?: number
  previous?: string
  fixed?: string
  canAdopt: boolean
  private: boolean
}
export type TrialResult = RuleResult & {
  id: string
  runId?: string
  question: string
  data?: string
  expected: string
  actual: string
  cost?: number
  status: 'passed' | 'failed' | 'unknown'
  required: boolean
  receipt?: Receipt
  kind: string
  stamp: string
}
export type TrialProgress = { total: number; completed: number; passed: number }
export type ReviewQuestion = {
  id: string
  runId?: string
  question?: string
  expected?: string
  actual?: string
  misses?: string[]
  hits?: string[]
  unavailable?: boolean
}
export type Batch = {
  id: string
  at: number
  agent: string
  version: number | null
  rev: number
  checkRev: number
  model: string
  hash: string
  suite: string
  data: string
  rubric: string
  ruleVersion: string
  results: TrialResult[]
  scheduled: boolean
  stale?: boolean
  changed?: string[]
  alert?: string
}
export function compareBatches(a: Batch, b: Batch) {
  const differences: string[] = []
  if (a.agent !== b.agent) differences.push('Agent')
  if (a.suite !== b.suite) differences.push('题集')
  if (a.data !== b.data) differences.push('数据快照')
  if (a.rubric !== b.rubric || a.ruleVersion !== b.ruleVersion) differences.push('评分规则')
  const ids = [...new Set([...a.results, ...b.results].map((t) => t.id))]
  const results = ids.map((id) => {
    const left = a.results.find((t) => t.id === id)
    const right = b.results.find((t) => t.id === id)
    const comparable = !differences.length && left && right
    return {
      id,
      left,
      right,
      addedError: !!comparable && left?.passed === true && right?.status === 'failed',
      costChange:
        comparable && left?.cost != null && right?.cost != null
          ? Number((right.cost - left.cost).toFixed(8))
          : undefined,
      lostCoverage: !!comparable && left?.passed === true && right?.status === 'unknown',
    }
  })
  return { differences, results }
}
export const dimensions = ['要求符合度', '完整性', '数据依据', '逻辑', '表达'] as const
export const risks = { normal: '普通回答', low: '低分或差评', complaint: '纠错投诉', unknown: '无法核验' }
export type Risk = keyof typeof risks
export type Policy = Record<Risk, number> & {
  rev: number
  reviewHours: number
  retestHours: number
  model: string
  reviewer: string
  nextReview?: number
  nextTest?: number
  warning?: string
}
export const defaultPolicy = (): Policy => ({
  rev: 0,
  normal: 10,
  low: 100,
  complaint: 100,
  unknown: 100,
  reviewHours: 0,
  retestHours: 0,
  model: '',
  reviewer: '',
})
export type ScoreItem = { score: number; reason: string }
export type Opinion = {
  kind: 'human' | 'ai' | 'final'
  by: string
  at: number
  dimensions: ScoreItem[]
  score: number
  verdict?: QualityStatus
  evidence?: string
  ruleVersion: string
  model?: string
  runId?: string
  cost?: number
}
export type AssessmentView = {
  id: string
  at: number
  agent: string
  version: number
  risk: Risk
  ruleVersion: string
  history: Opinion[]
  verdict?: QualityStatus
  disagreement: boolean
  pending: boolean
  error?: string
  allowed: boolean
  canRead: boolean
  canReview: boolean
  canDecide: boolean
  canAI: boolean
  grant?: boolean
  accessStamp?: string
}
export type Notice = { id: string; at: number; text: string; agent: string; read?: boolean }
export type QualityFact = {
  id: string
  status?: QualityStatus
  rating?: 'good' | 'bad'
  takeover?: boolean
  ms: number
  cost?: number
  followed?: boolean
  issue?: string
}
export function qualityMetrics(facts: QualityFact[]) {
  const answers = [...new Map(facts.map((f) => [f.id, f])).values()]
  const count = (predicate: (f: QualityFact) => boolean) => answers.filter(predicate).length
  const correct = count((a) => a.status === 'verified'),
    wrong = count((a) => a.status === 'wrong'),
    unknown = count((a) => a.status === 'unknown'),
    verified = correct + wrong,
    total = answers.length
  return {
    total,
    correct,
    wrong,
    unknown,
    unchecked: total - verified - unknown,
    verified,
    unresolved: total - verified,
    accuracy: verified ? correct / verified : null,
    coverage: total ? verified / total : null,
    good: count((a) => a.rating === 'good'),
    bad: count((a) => a.rating === 'bad'),
    takeover: count((a) => !!a.takeover),
    instructions: count((a) => a.followed !== undefined),
    followed: count((a) => a.followed === true),
    pending: new Set(answers.map((a) => a.issue).filter(Boolean)).size,
    ms: total ? Math.round(answers.reduce((n, a) => n + a.ms, 0) / total) : null,
    cost: Number(answers.reduce((n, a) => n + (a.cost ?? 0), 0).toFixed(8)),
    unpriced: count((a) => a.cost == null),
  }
}
export type Metrics = ReturnType<typeof qualityMetrics> & {
  permission: number
  permissionPassed: number
  tool: number
  toolPassed: number
  trials: number
  reviews: number
  reviewCost: number
  trialCost: number
  unpricedReviews: number
  unpricedTrials: number
  auditGroups: {
    rule: string
    count: number
    differences: number
    pending: number
    risks: Record<Risk, number>
  }[]
}
export const percentage = (n: number | null) => (n == null ? '暂无数据' : Number((100 * n).toFixed(2)) + '%')
export const costLabel = (cost?: number) => (cost == null ? '未计价' : cost + ' 元')
const subtotal = (amount: number, unpriced: number, total: number) =>
  !unpriced ? amount : unpriced === total ? '未计价' : amount + '（另有 ' + unpriced + ' 条未计价）'
export function reportRows(m: Metrics): [string, number | string][] {
  return [
    ['已核验准确率', percentage(m.accuracy)],
    ['核验覆盖率', percentage(m.coverage)],
    ['正式回答', m.total],
    ['已核验数', m.verified],
    ['正确', m.correct],
    ['错误', m.wrong],
    ['无法核验', m.unknown],
    ['未抽检', m.unchecked],
    ['尚未核实', m.unresolved],
    ['指令遵循（通过 / 人工评审）', m.followed + ' / ' + m.instructions],
    ['权限测试（通过 / 总数）', m.permissionPassed + ' / ' + m.permission],
    ['工具测试（通过 / 总数）', m.toolPassed + ' / ' + m.tool],
    ['用户好评', m.good],
    ['用户差评', m.bad],
    ['人工接管', m.takeover],
    ['待处理问题', m.pending],
    ['平均耗时（毫秒）', m.ms ?? '暂无数据'],
    ['正式回答费用（元）', subtotal(m.cost, m.unpriced, m.total)],
    ['样例试跑数', m.trials],
    ['样例费用（元）', subtotal(m.trialCost, m.unpricedTrials, m.trials)],
    ['AI 评审调用数', m.reviews],
    ['AI 评审费用（元）', subtotal(m.reviewCost, m.unpricedReviews, m.reviews)],
  ]
}
export type Report = {
  metrics: Metrics
  models: { id: string; name: string }[]
  versions: number[]
  scope: string
  errors: {
    id: string
    agent: string
    version: number
    status: QualityStatus
    at: number
    issue?: string
    changes: string[]
    canRead: boolean
  }[]
}
export type QualityBoard = {
  report: Report
  manage: boolean
  canExport: boolean
  issues: CaseView[]
  reviews: AssessmentView[]
  notices: Notice[]
  policy: Policy
}
export type Evidence = {
  runId: string
  accessStamp: string
  question: string
  answer: string
  details: string[]
  history?: Pick<Verification, 'at' | 'status'>[]
  redacted: boolean
  session?: string
  jobId?: string
}
