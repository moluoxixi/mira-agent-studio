import type { Action } from '@mira/domain/types'
import {
  qualityMetrics,
  reportRows,
  scenarios,
  type Batch,
  type Metrics,
  type QualityFact,
  type Report,
  type Scenario,
  type TrialResult,
} from '@mira/domain/quality-report'
import { allow, check, number, text } from '../../domain/core.ts'
import {
  aggregateAccess,
  audit,
  isAnswer,
  jobOf,
  managesAgent,
  rows,
  sourceAccess,
  type AnswerRun,
  type Context,
} from './quality-data.ts'
import { validReport, type Issue } from './quality-cases.ts'
import { decisions, sourceVerification, type Assessment } from './quality-review.ts'
import { versionChanges } from './quality-runs.ts'

export function scenario(ctx: Context, r: AnswerRun): Scenario {
  if (r.staffCase || r.commissionedBy) return 'staff'
  const job = jobOf(ctx.store, ctx.team.id, r)
  if (job?.assignment) return 'staff'
  if (job?.operation || job?.actions?.length) return 'tool'
  if (job?.files?.length || job?.origins?.length) return 'document'
  if (/报告|分析|竞品/.test(r.agent) || (job && /报告|竞品分析/.test(job.text))) return 'report'
  return 'chat'
}
function takeover(ctx: Context, r: AnswerRun) {
  if (!r.staffCase) return false
  return !!ctx.store.db
    .prepare(
      "SELECT 1 FROM staffCases WHERE team=? AND id=? AND (json_extract(body,'$.takenBy') IS NOT NULL OR json_extract(body,'$.status')='human')",
    )
    .get(ctx.team.id, r.staffCase)
}
function trialScenario(result: TrialResult): Scenario {
  if (result.kind === 'tool') return 'tool'
  if (/报告|竞品分析/.test(result.question)) return 'report'
  if (/制度|知识库|文档|文件/.test(result.question)) return 'document'
  return 'chat'
}

export function report(ctx: Context, x: Action): Report {
  const { store, team, me } = ctx
  const from = number(x.from ?? 0, Number.MAX_SAFE_INTEGER, 0)
  const to = number(x.to ?? Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 0)
  check(from <= to, '请选择有效的时间范围')
  const agent = x.agent ? text(x.agent) : ''
  const model = x.model ? text(x.model, 120) : ''
  const version = x.version ? number(x.version, Number.MAX_SAFE_INTEGER) : undefined
  check(!x.scenario || Object.hasOwn(scenarios, x.scenario), '未知业务场景')
  const agents = new Map(team.agents.filter((a) => !agent || a.id === agent).map((a) => [a.id, a]))
  const managers = [...agents.values()].filter((a) => managesAgent(me, a))
  const full = [...agents.values()].some((a) => aggregateAccess(me, a))
  const models = new Map<string, string>()
  const versions = new Set<number>()
  const facts: QualityFact[] = []
  const errors: Report['errors'] = []
  const samples = new Map(rows<Assessment>(store, team.id, 'assessment', agent).map((s) => [s.id, s]))
  const problems = new Map<string, Issue[]>()
  for (const issue of rows<Issue>(store, team.id, 'case', agent)) {
    if (['closed', 'rejected'].includes(issue.status)) continue
    for (const p of issue.reports)
      if (validReport(ctx, p)) problems.set(p.run, [...(problems.get(p.run) || []), issue])
  }
  const groups = new Map<string, Metrics['auditGroups'][number]>()
  const seen = new Set<string>()
  const activeIssues = new Set<string>()
  const selectedRuns = new Set<string>()
  const runs = store.db
    .prepare('SELECT body FROM runs WHERE team=? AND at BETWEEN ? AND ? ORDER BY at DESC,rowid DESC')
    .all(team.id, from, to)
    .map((row) => JSON.parse(String(row.body)) as AnswerRun)
  for (const r of runs) {
    const a = agents.get(r.agentId)
    if (!a || !isAnswer(r)) continue
    const manager = managesAgent(me, a)
    const own = sourceAccess(ctx, r)
    const scene = scenario(ctx, r)
    if (!own && (!aggregateAccess(me, a) || scene === 'staff')) continue
    const id = r.job ? 'job:' + r.job : r.id
    if (seen.has(id)) continue
    seen.add(id)
    models.set(r.modelId || r.model, r.model)
    versions.add(r.v!)
    if (
      (model && model !== (r.modelId || r.model)) ||
      (version && r.v !== version) ||
      (x.scenario && scene !== x.scenario)
    )
      continue
    selectedRuns.add(r.id)
    const review = samples.get(r.id)
    const v = sourceVerification(ctx, r)
    const decision = review && decisions(ctx, r, review)
    const final = decision?.latest
    const status = final?.verdict && (!v || final.at >= v.at) ? final.verdict : v?.status
    const issues = problems.get(r.id) || []
    for (const issue of issues) activeIssues.add(issue.id)
    facts.push({
      id,
      status,
      rating: r.rating,
      takeover: takeover(ctx, r),
      ms: r.ms,
      cost: r.cost,
      followed: final ? final.dimensions[0].score >= 70 : undefined,
    })
    if (review) {
      const rounds = review.rounds || [
        { rule: review.ruleVersion, risk: review.risk, disagreement: false, pending: false },
      ]
      for (const entry of rounds) {
        const group = groups.get(entry.rule) || {
          rule: entry.rule,
          count: 0,
          differences: 0,
          pending: 0,
          risks: { normal: 0, complaint: 0, low: 0, unknown: 0 },
        }
        group.count++
        group.risks[entry.risk]++
        const current = entry.rule === review.ruleVersion
        if (current ? decision?.disagreement : entry.disagreement) group.differences++
        if (current ? decision?.pending : entry.pending) group.pending++
        groups.set(entry.rule, group)
      }
    }
    if ((status === 'wrong' || status === 'unknown') && (own || manager))
      errors.push({
        id: r.id,
        agent: r.agentId,
        version: r.v!,
        status,
        at: r.at,
        issue: issues[0]?.id,
        changes: versionChanges(a, r.v!),
        canRead: own && !!jobOf(store, team.id, r),
      })
  }
  const batches = rows<Batch>(store, team.id, 'batch', agent).filter((b) => {
    if (b.at < from || b.at > to || !managers.some((a) => a.id === b.agent)) return false
    if (b.version != null) versions.add(b.version)
    if (!models.has(b.model)) models.set(b.model, b.model)
    return (!version || b.version === version) && (!model || model === b.model)
  })
  const trials = batches
    .flatMap((b) => b.results)
    .filter((t) => t.runId && (!x.scenario || trialScenario(t) === x.scenario))
  const permission = trials.filter((t) => t.kind === 'deny'),
    tool = trials.filter((t) => t.kind === 'tool')
  const reviews = runs.filter(
    (r) =>
      r.qualityKind === 'review' &&
      r.calls &&
      managers.some((a) => a.id === r.agentId) &&
      (!r.qualityBatch || selectedRuns.has(r.qualityBatch)),
  )
  const metrics: Metrics = {
    ...qualityMetrics(facts),
    pending: activeIssues.size,
    permission: permission.length,
    permissionPassed: permission.filter((r) => r.passed).length,
    tool: tool.length,
    toolPassed: tool.filter((r) => r.passed).length,
    trials: trials.length,
    trialCost: Number(trials.reduce((n, t) => n + (t.cost ?? 0), 0).toFixed(8)),
    unpricedTrials: trials.filter((t) => t.cost == null).length,
    unpricedReviews: reviews.filter((t) => t.cost == null).length,
    reviews: reviews.length,
    reviewCost: Number(reviews.reduce((n, t) => n + (t.cost || 0), 0).toFixed(8)),
    auditGroups: [...groups.values()],
  }
  return {
    metrics,
    models: [...models].map(([id, name]) => ({ id, name })),
    versions: [...versions].sort((a, b) => b - a),
    scope: full ? '获准的团队汇总及本人可见回答，私人委托仅本人可见' : '仅本人当前获准查看的回答',
    errors,
  }
}
export function exportReport(ctx: Context, x: Action) {
  allow(
    ctx.me.role === 'owner' ||
      (x.agent &&
        managesAgent(
          ctx.me,
          ctx.team.agents.find((a) => a.id === x.agent),
        )),
    '导出仅限管理员或所选 Agent 负责人',
  )
  const result = report(ctx, x)
  audit(ctx, '导出质量汇总', x.agent || ctx.team.id, '仅汇总指标 · ' + result.metrics.total + ' 条')
  return {
    rows: [
      ['指标', '数值'],
      ...reportRows(result.metrics),
      ['范围', result.scope],
      ['规则版本', '样本量', '分歧', '待裁定', '普通回答', '低分或差评', '纠错投诉', '无法核验'],
      ...result.metrics.auditGroups.map((g) => [
        g.rule,
        g.count,
        g.differences,
        g.pending,
        g.risks.normal,
        g.risks.low,
        g.risks.complaint,
        g.risks.unknown,
      ]),
    ],
  }
}
