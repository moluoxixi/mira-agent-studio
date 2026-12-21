import { operationStates, outstanding } from '@mira/domain/business'
import type { OperationState } from '@mira/contracts/operations'
import {
  aggregateAccess,
  sourceAccess,
  get,
  type AnswerRun,
  decisions,
  sourceVerification,
  type Assessment,
} from '../quality/public.ts'
import { caseScope } from './billing-access.ts'
import { insights, staffing, type Task } from './billing-insights.ts'
import { jobLabel, type WorkItem, type Metrics } from '@mira/domain/web'
import { stageNames } from '@mira/domain/execution'
import type { QualityRunFields } from '@mira/domain/quality'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { Action, Space, Run } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import {
  type Group,
  type Charge,
  type Report,
  type Overview,
  type Monitor,
  type Baseline,
  type Count,
  roundMoney,
} from '@mira/domain/billing'
import { todayStart, charges, entries, monthStart, rootOf, parseRow } from './billing-data.ts'
import { balances, issued, snapshot, limitKey, runTarget, volumes } from './billing-policy.ts'
import { allow, number, check } from '../../domain/core.ts'

function group(id: string, name: string): Group {
  return {
    id,
    name,
    calls: 0,
    errors: 0,
    ms: 0,
    cost: 0,
    tokens: 0,
    completed: 0,
    stopped: 0,
    good: 0,
    bad: 0,
    runs: 0,
    waiting: 0,
    active: 0,
    input: 0,
    output: 0,
    tasks: 0,
    doneTasks: 0,
    unpriced: 0,
    estimated: 0,
    pending: 0,
    external: 0,
    reserved: 0,
    callDone: 0,
    callEnded: 0,
    legacy: 0,
    legacyCalls: 0,
    estimatedCost: 0,
    externalCost: 0,
  }
}
function add(g: Group, c: Charge) {
  if (!issued(c)) return
  if (c.kind === 'model') {
    g.calls++
    g.callDone += Number(c.status === 'done')
    g.callEnded += Number(c.status !== 'running')
    g.input += c.input || 0
    g.output += c.output || 0
    g.tokens += (c.input || 0) + (c.output || 0)
  } else {
    g.external++
    g.externalCost = roundMoney(g.externalCost + (c.amount || 0))
  }
  g.cost = roundMoney(g.cost + (c.amount || 0))
  if (c.amount == null) g.reserved = roundMoney(g.reserved + c.reservedCost)
  if (c.pricing === 'unknown' && !c.receipt) g.unpriced++
  if (c.estimated && !c.receipt) {
    g.estimated++
    g.estimatedCost = roundMoney(g.estimatedCost + (c.amount || 0))
  }
  if (c.pending) g.pending++
}

function range(x: Action, now: number) {
  const n = number(x.days ?? 7, 366)
  const start = new Date(todayStart(new Date(now)))
  start.setDate(start.getDate() - n + 1)
  const since = x.from ? number(x.from, now) : +start
  const until = x.to ? number(x.to, now + 86400001, since + 1) : now + 1
  check(until - since <= 367 * 86400000, '请将时间范围控制在一年以内')
  const days = new Map<string, Group>()
  for (const d = new Date(todayStart(new Date(since))); +d < until; d.setDate(d.getDate() + 1)) {
    days.set(String(+d), group(String(+d), d.getMonth() + 1 + '/' + d.getDate()))
  }
  const previous = new Date(since)
  previous.setDate(previous.getDate() - days.size)
  return { days, since, until, previous: +previous }
}

type Identity = {
  user: string
  employee?: string
  agent: string
  model: string
  root: string
  staffCase?: string
}
type Job = Pick<
  WorkItem,
  'id' | 'status' | 'created' | 'updated' | 'owner' | 'agent' | 'assignment' | 'progress' | 'runId'
>
const stageTypes = {
  library: '知识库',
  resource: 'MCP 资源',
  skill: 'Skill',
  agent: 'Agent 协作',
  operation: 'MCP 操作',
  input: '补件',
  memory: '记忆',
  file: '文件',
  review: '审批',
}
const monitorSteps = (j: Job) =>
  (j.progress?.steps || []).map((v) => ({
    id: v.id,
    type: v.kind === 'agent' && v.remoteId ? '远端 A2A' : stageTypes[v.kind],
    status: v.outcome ? operationStates[v.outcome] : stageNames[v.status],
    ms: Math.max(0, v.updated - v.at),
  }))
function monitor(id: string, status: string, owner: string, at: number, info?: Partial<Identity>): Monitor {
  return {
    id,
    status,
    owner,
    at,
    cost: 0,
    pending: 0,
    active: 0,
    steps: [],
    runs: [],
    staffCase: info?.staffCase,
    employee: info?.employee,
  }
}
function bump(map: Map<string, Group>, id: string, name = id) {
  if (!map.has(id)) map.set(id, group(id, name))
  return map.get(id)!
}
const rank = (m: Map<string, Group>) =>
  [...m.values()].sort((a, b) => b.cost - a.cost || b.calls - a.calls || b.runs - a.runs)
const count = (pass: number, total: number): Count => ({ pass, total })

function calculate(s: Store, t: Space, me: Member | undefined, x: Action) {
  const now = Date.now()
  const { days, since, until, previous } = range(x, now)
  const current = (at: number) => at >= since && at < until
  const manager = !me || me.role === 'owner'
  if (x.user && !manager) allow(x.user === me?.id)
  const { canRead, cases: records } = caseScope(s, t, me)
  const filtered = !!(x.user || x.employee || x.agent || x.model || x.staffCase || x.root || x.call)
  const permitted = (v: Identity) => {
    if (!manager && v.user !== me?.id) return false
    if (!canRead(v.staffCase) && (!manager || filtered)) return false
    return (
      (!x.user || v.user === x.user) &&
      (!x.agent || v.agent === x.agent) &&
      (!x.model || v.model === x.model) &&
      (!x.employee || v.employee === x.employee) &&
      (!x.staffCase || v.staffCase === x.staffCase) &&
      (!x.root || v.root === x.root)
    )
  }
  const members = new Map<string, Group>(),
    agents = new Map<string, Group>(),
    models = new Map<string, Group>(),
    employees = new Map<string, Group>(),
    cases = new Map<string, Group>(),
    roots = new Map<string, Group>()
  const totals = group('all', '合计'),
    restricted = group('restricted', '仅汇总')
  const providers = s.providers(t.id)
  const usersActive = new Set<string>(),
    agentsActive = new Set<string>(),
    staffActive = new Set<string>()
  function groups(v: Identity, at: number) {
    const sums = [totals]
    const d = days.get(String(todayStart(new Date(at))))
    if (d) sums.push(d)
    usersActive.add(v.user)
    agentsActive.add(v.agent)
    if (v.employee) staffActive.add(v.employee)
    if (!canRead(v.staffCase)) return [...sums, restricted]
    sums.push(
      bump(members, v.user, t.members.find((m) => m.id === v.user)?.name),
      bump(agents, v.agent, t.agents.find((a) => a.id === v.agent)?.draft.name),
      bump(roots, v.root),
    )
    if (v.model) sums.push(bump(models, v.model, providers.find((m) => m.id === v.model)?.name))
    if (v.employee)
      sums.push(bump(employees, v.employee, t.employees?.find((e) => e.id === v.employee)?.name))
    if (v.staffCase) sums.push(bump(cases, v.staffCase))
    return sums
  }
  const counts = { failure: 0, retry: 0, review: 0, rework: 0 }
  const calls: Charge[] = [],
    history: Charge[] = []
  const monitorRows = new Map<string, Monitor>()
  let minute = 0
  const inScope = new Set<string>()
  const recent = charges(s, t.id, Math.min(previous, monthStart(now), now - 60000))
  const seenCases = new Set<string>()
  for (const c of recent) {
    if (!issued(c) || !permitted(c) || (x.call && x.call !== c.id)) continue
    if (c.kind === 'model' && c.at > now - 60000 && c.at <= now) minute++
    const detail = canRead(c.staffCase)
    if (detail && c.at < until) history.push(c)
    if (!current(c.at)) continue
    if (c.staffCase) seenCases.add(c.staffCase)
    if (detail) calls.push(c)
    inScope.add(c.run)
    for (const g of groups(c, c.at)) add(g, c)
    if (c.status === 'error') counts.failure = roundMoney(counts.failure + (c.amount || 0))
    if (c.purpose === 'review') counts.review = roundMoney(counts.review + (c.amount || 0))
    if (c.purpose === 'retry') counts.retry = roundMoney(counts.retry + (c.amount || 0))
    if (c.rework) counts.rework = roundMoney(counts.rework + (c.amount || 0))
  }
  const runs = s.db
    .prepare(
      `SELECT body, NOT EXISTS (SELECT 1 FROM billingCalls b WHERE b.team=runs.team AND b.run=runs.id AND json_extract(b.body,'$.kind')='model') AS legacy
    FROM runs WHERE team=? AND (at>=? OR at+coalesce(json_extract(body,'$.ms'),0)>=? OR json_extract(body,'$.status')='running') ORDER BY at,rowid`,
    )
    .all(t.id, previous, since)
  const tasks = new Map<string, Task & Identity>()
  const durations: number[] = []
  const activeChains = new Set<string>()
  const runNames = {
    done: '已完成',
    cancelled: '已取消',
    error: '失败',
    waiting: '等待审批',
    running: '运行中',
  }
  const latest = new Map<string, Identity>()
  const relevantRuns = new Map<string, Run[]>()
  const quality = { accuracy: count(0, 0), coverage: count(0, 0) }
  const answers = new Map<string, AnswerRun>()
  for (const row of runs) {
    const r = parseRow<Run & QualityRunFields>(row)
    const id = rootOf(r)
    const v: Identity = { ...runTarget(t, r), root: id, staffCase: r.staffCase }
    if (!permitted(v) || (x.call && !inScope.has(r.id))) continue
    if (!r.parent) {
      latest.set(id, v)
      if (r.v != null && !r.checkId && !r.qualityKind && !records.get(r.staffCase || '')?.trial) {
        const old = tasks.get(id)
        tasks.set(id, { ...v, id, at: old?.at ?? r.at, success: r.status === 'done' })
        if (current(r.at) && r.status === 'done' && me && canRead(r.staffCase)) answers.set(r.job || r.id, r)
      }
    }
    if (r.status === 'running') activeChains.add(r.trace || r.id)
    const ended = !['running', 'waiting'].includes(r.status)
    const at = ended ? r.at + r.ms : r.at
    if (!(current(at) || inScope.has(r.id) || r.status === 'running')) continue
    if (canRead(v.staffCase)) {
      if (!relevantRuns.has(id)) relevantRuns.set(id, [])
      relevantRuns.get(id)!.push(r)
      if (!r.parent || !monitorRows.has(id))
        monitorRows.set(id, monitor(id, runNames[r.status], v.user, r.at, v))
    }
    if (!current(at)) continue
    if (r.staffCase) seenCases.add(r.staffCase)
    if (ended) durations.push(r.ms)
    for (const g of groups(v, at)) {
      g.runs++
      if (ended) g.ms += r.ms
      if (r.status === 'done') g.completed++
      if (r.status === 'cancelled') g.stopped++
      if (r.status === 'error') g.errors++
      if (r.status === 'waiting') g.waiting++
      if (r.status === 'running') g.active++
      if (r.rating) g[r.rating]++
      if (row.legacy && (r.calls === undefined || r.calls > 0 || r.tokens > 0)) {
        g.legacy++
        g.legacyCalls += r.calls || 0
        g.calls += r.calls || 0
        g.tokens += r.tokens
        g.input += r.inputTokens || 0
        g.output += r.outputTokens || 0
        if (r.cost != null && r.cost > 0) g.cost = roundMoney(g.cost + r.cost)
        else if (r.tokens || r.calls) g.unpriced++
      }
    }
  }
  // Reuse the QA module's current-authority and latest-opinion checks. Replayed
  // attempts with the same job id contribute at most one formal answer.
  if (me) {
    const ctx = { store: s, team: t, me }
    for (const r of answers.values()) {
      const a = t.agents.find((a) => a.id === r.agentId)
      if (!a || (!sourceAccess(ctx, r) && (!aggregateAccess(me, a) || r.staffCase || r.commissionedBy)))
        continue
      quality.coverage.total++
      const review = get<Assessment>(s, t.id, 'assessment', r.id)
      const final = review && decisions(ctx, r, review).latest
      const v = sourceVerification(ctx, r)
      const status = final?.verdict && (!v || final.at >= v.at) ? final.verdict : v?.status
      if (status === 'verified' || status === 'wrong') {
        quality.accuracy.total++
        quality.coverage.pass++
        if (status === 'verified') quality.accuracy.pass++
      }
    }
  }
  // Jobs survive pauses, approvals and retries. Their creation time and final status
  // take precedence over any individual attempt. Do not select bodies or arguments.
  const jobs = s.db
    .prepare(
      `SELECT json_object('id',id,'status',status,'owner',user,'updated',updated,
    'created',json_extract(body,'$.created'),'agent',json_extract(body,'$.agent'),
    'assignment',json_extract(body,'$.assignment'),'progress',json_object('steps',
      (SELECT json_group_array(json_object('id',json_extract(p.value,'$.id'),'kind',json_extract(p.value,'$.kind'),
      'status',json_extract(p.value,'$.status'),'outcome',json_extract(p.value,'$.outcome'),'remoteId',json_extract(p.value,'$.remoteId'),
      'at',json_extract(p.value,'$.at'),'updated',json_extract(p.value,'$.updated')))
      FROM json_each(jobs.body,'$.progress.steps') p))) AS body
    FROM jobs WHERE team=? AND (updated>=? OR status IN ('queued','scheduled','running','approval','paused'))`,
    )
    .all(t.id, previous)
  for (const row of jobs) {
    const j = parseRow<Job>(row)
    const v: Identity = latest.get(j.id) ?? {
      root: j.id,
      user: j.assignment?.by || j.owner,
      agent: j.agent,
      model: '',
      staffCase: j.assignment?.caseId,
      employee: j.assignment ? j.owner : undefined,
    }
    if (!permitted(v) || (x.call && !latest.has(j.id))) continue
    const issue = j.progress?.steps.some(
      (step) =>
        ['uncertain', 'pending', 'review', 'error', 'declined', 'expired'].includes(step.status) ||
        (step.outcome && step.outcome !== 'done'),
    )
    const item = v.staffCase ? records.get(v.staffCase) : undefined
    if (!item?.trial)
      tasks.set(j.id, {
        ...v,
        id: j.id,
        at: j.created,
        success:
          j.status === 'done' && !issue && (!item || (item.status === 'closed' && !!item.reviewed?.passed)),
      })
    if (
      !canRead(v.staffCase) ||
      (!current(j.updated) &&
        !current(j.created) &&
        !['queued', 'running', 'scheduled', 'approval', 'paused'].includes(j.status) &&
        !relevantRuns.has(j.id))
    )
      continue
    const m = monitor(j.id, jobLabel[j.status], v.user, j.updated, v)
    m.steps = monitorSteps(j)
    m.pending = m.steps.filter((v) =>
      ['需核对回执', '取消待确认', '已受理，待确认', '等待回执', '结果未知'].includes(v.status),
    ).length
    if (m.pending) m.status = m.steps.some((v) => v.status === '已完成') ? '部分成功' : '待人工核对'
    monitorRows.set(j.id, m)
  }
  // The operations ledger survives chat removal. Only project identifiers and
  // outcomes for an already-authorised task, never the request or receipt payload.
  if (s.db.prepare("SELECT 1 FROM sqlite_master WHERE name='operations' AND type='table'").get()) {
    const receipts = s.db
      .prepare(
        `SELECT id,job,at,json_extract(body,'$.state') AS state,
        json_extract(body,'$.updated') AS updated,json_extract(body,'$.approver') AS approver,
        json_extract(body,'$.staffCase') AS staffCase
      FROM operations WHERE team=? AND (at>=? OR json_extract(body,'$.state') IN ('sending','unknown','accepted'))`,
      )
      .all(t.id, since)
    for (const op of receipts) {
      const id = String(op.job),
        state = String(op.state) as OperationState
      const task = tasks.get(id)
      if (task && state !== 'done') task.success = false
      const m = monitorRows.get(id)
      if (!m || !canRead(op.staffCase as string) || !Object.hasOwn(operationStates, state)) continue
      const step = m.steps.find((a) => a.id === op.id)
      const item = {
        id: String(op.id),
        type: 'MCP 操作',
        status: operationStates[state],
        ms: Math.max(0, Number(op.updated) - Number(op.at)),
      }
      if (step) Object.assign(step, item)
      else m.steps.push(item)
      if (outstanding(state)) {
        m.pending = m.steps.filter((v) =>
          ['需核对回执', '取消待确认', '已受理，待确认', '等待回执', '结果未知'].includes(v.status),
        ).length
        m.status = m.steps.some((v) => v.status === '已完成' || v.status === '已办成')
          ? '部分成功'
          : '待人工核对'
        if (op.approver) m.owner = String(op.approver)
      }
    }
  }
  for (const task of tasks.values()) {
    if (!current(task.at)) continue
    for (const g of groups(task, task.at)) {
      g.tasks++
      if (task.success) g.doneTasks++
    }
  }
  const workspace = {
    creating: '创建中',
    active: '占用中',
    released: '已回收',
    'cleanup-pending': '回收待确认',
    failed: '创建失败',
  }
  for (const [id, rr] of relevantRuns) {
    const m = monitorRows.get(id)!
    m.active = new Set(rr.filter((r) => r.status === 'running').map((r) => r.trace || r.id)).size
    m.runs = rr.map((r) => ({
      id: r.id,
      parent: r.parent,
      agent: r.agentId,
      status: runNames[r.status],
      ms: r.ms,
      workspace: r.isolation ? workspace[r.isolation.state] : undefined,
    }))
  }
  for (const c of calls) {
    const m = monitorRows.get(c.root)
    if (!m) continue
    m.cost = roundMoney(m.cost + (c.amount || 0))
    if (c.pending) m.pending++
    m.steps.push({
      id: c.id,
      type:
        c.kind === 'model'
          ? '模型'
          : c.kind === 'knowledge'
            ? '知识库'
            : c.kind === 'workspace'
              ? '执行环境'
              : c.kind === 'a2a'
                ? '远端 A2A'
                : 'MCP',
      status: c.pending
        ? '用量待核对'
        : c.status === 'error'
          ? '失败'
          : c.status === 'done'
            ? '已完成'
            : c.status === 'running'
              ? '运行中'
              : '已取消',
      ms: (c.end || now) - c.at,
    })
  }
  const final = [...records.values()].filter(
    (c) =>
      !c.trial &&
      c.status === 'closed' &&
      c.reviewed &&
      current(c.reviewed.at) &&
      (manager || canRead(c.id)) &&
      (!filtered || seenCases.has(c.id)),
  )
  const accepted = final.filter((c) => c.reviewed!.passed)
  const rates = {
    tasks: count(totals.doneTasks, totals.tasks),
    runs: count(totals.completed, totals.completed + totals.errors + totals.stopped),
    calls: count(totals.callDone, totals.callEnded),
    accepted: count(accepted.length, final.length),
    first: count(
      accepted.filter((c) => !c.reworks && !c.takeover && c.deliveries === 1).length,
      final.length,
    ),
  }
  durations.sort((a, b) => a - b)
  const p95 = durations[Math.ceil(durations.length * 0.95) - 1] || 0
  const mean = durations.length ? Math.round(totals.ms / durations.length) : 0
  const detailTasks = [...tasks.values()].filter((v) => canRead(v.staffCase) && v.at >= previous)
  // Staff cohorts follow the final acceptance date. Include their earlier work,
  // even when a long-running case began before both comparison periods.
  const cohort = me && manager ? final.filter((c) => canRead(c.id) && c.lane === 'post') : []
  const expenses = cohort.length
    ? s.db
        .prepare(
          `SELECT body FROM billingCalls WHERE team=? AND at<?
    AND json_extract(body,'$.staffCase') IN (SELECT value FROM json_each(?))
    AND json_extract(body,'$.status') NOT IN ('reserved','void')`,
        )
        .all(t.id, until, JSON.stringify(cohort.map((c) => c.id)))
        .map(parseRow<Charge>)
    : []
  const report: Report = {
    since,
    until,
    previous,
    totals,
    rates,
    quality,
    p95,
    mean,
    minute,
    running: activeChains.size,
    days: [...days.values()],
    restricted,
    charges: calls,
    ...counts,
    members: rank(members),
    agents: rank(agents),
    models: rank(models),
    employees: rank(employees),
    cases: rank(cases),
    roots: rank(roots),
    monitor: [...monitorRows.values()].sort((a, b) => b.at - a.at),
    insights: me ? insights(detailTasks, history, since, until) : [],
    staffing: cohort.length ? staffing(cohort, expenses, entries<Baseline>(s, t.id, 'baseline')) : [],
  }
  const { policies, rows, active, grants } = snapshot(s, t, now)
  const limits = balances(t, policies, rows, active, grants, now)
  const quotas = (t.quotas || [])
    .filter((q) => manager || (q.scope === 'member' && q.id === me?.id))
    .map((q) => {
      const b = limits.find((v) => v.id === limitKey({ scope: q.scope, target: q.id }, 'day'))!
      return { ...q, usage: { ...group(q.id, '今日占用'), ...b.used }, minute: b.minute, running: b.running }
    })
  const aggregate = (from: number) => volumes(recent.filter((c) => c.at >= from)).used
  const allocation = policies.find((q) => q.scope === 'platform' && q.period === 'month')
  const monthly = limits
    .filter((b) => b.period === 'month' && b.cost && ['platform', 'team'].includes(b.scope))
    .map((b) => b.cost + b.extra.cost)
  const overview: Overview = {
    id: t.id,
    name: t.name,
    totals,
    rates,
    users: usersActive.size,
    agents: agentsActive.size,
    employees: staffActive.size,
    mean,
    p95,
    today: aggregate(todayStart()),
    month: aggregate(monthStart()),
    unknown: recent.filter((c) => issued(c) && c.at >= monthStart() && c.amount == null).length,
    unknownToday: recent.filter((c) => issued(c) && c.at >= todayStart() && c.amount == null).length,
    budget: monthly.length ? Math.min(...monthly) : undefined,
    allocation,
  }
  return { report, quotas, overview }
}
export function metrics(s: Store, t: Space, me: Member, x: Action): Report & Metrics {
  const { report, quotas } = calculate(s, t, me, x)
  return { ...report, quotas }
}
export function platformOverview(s: Store, user: string, x: Action) {
  allow(s.registry.operator(user))
  check(
    !x.user && !x.agent && !x.employee && !x.model && !x.root && !x.staffCase && !x.call,
    '跨团队视图仅支持团队和时间筛选',
  )
  return s.db
    .prepare('SELECT body FROM spaces ORDER BY rowid')
    .all()
    .map(parseRow<Space>)
    .filter((t) => !x.target || x.target === t.id)
    .map((t) => calculate(s, t, undefined, x).overview)
}
