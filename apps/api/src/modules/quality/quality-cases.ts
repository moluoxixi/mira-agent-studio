import { isEditor, type Action } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import { feedbackReasons, type Question } from '@mira/domain/quality'
import type { Batch, CaseEvent, CaseStatus, CaseView, Notice } from '@mira/domain/quality-report'
import { allow, check, fingerprint, required, text, uid } from '@mira/runner/guards'
import { privateScope } from '../staff/public.ts'
import { batchHistory } from './quality-runs.ts'
import {
  audit,
  cleanQuestion,
  findRun,
  get,
  jobOf,
  managesAgent,
  ownAnswer,
  put,
  rows,
  safe,
  sourceAccess,
  type AnswerIndex,
  type AnswerRun,
  type Context,
} from './quality-data.ts'

type Reporter = {
  user: string
  access: string
  run: string
  approved: boolean
  suggestion?: string
  at: number
}
export type Issue = {
  id: string
  agent: string
  version: number
  key: string
  rev: number
  at: number
  status: CaseStatus
  reason: string
  reports: Reporter[]
  private: boolean
  reviewer?: string
  assignee?: string
  history: CaseEvent[]
  sample?: string
  stamp?: string
  fixedVersion?: number
  previous?: string
  fixed?: string
}
type Delivery = Notice & { recipient: string; access?: string; run?: string }

export function isDelegated(ctx: Context, r: AnswerRun) {
  return !!(r.staffCase || r.commissionedBy || jobOf(ctx.store, ctx.team.id, r)?.assignment)
}
export function validReport(ctx: Context, report: Reporter) {
  const me = ctx.team.members.find((m) => m.id === report.user && privateScope(m) === report.access)
  const run = findRun(ctx.store, ctx.team.id, report.run)
  return !!(me && run && sourceAccess({ ...ctx, me }, run))
}
export function submitFeedback(ctx: Context, x: Action) {
  const { store, team, me } = ctx
  const run = ownAnswer(ctx, x.runId)
  check(feedbackReasons.includes(x.reason), '请选择纠错原因')
  const personal = isDelegated(ctx, run)
  allow(!personal || (!x.share && !x.suggestion), '委托反馈只记录分类，不能附带或转交私人正文')
  const idx = get<AnswerIndex>(store, team.id, 'answer', run.id)
  const job = jobOf(store, team.id, run)
  const topic = personal
    ? run.id
    : idx?.topic ||
      (job ? fingerprint([team.id, run.agentId, run.v, job.text.normalize('NFKC').trim()]) : run.id)
  const key = fingerprint([team.id, run.agentId, run.v, topic, x.reason, personal ? privateScope(me) : ''])
  const at = Date.now()
  const existing = rows<Issue>(store, team.id, 'case', run.agentId).find((issue) => issue.key === key)
  const issue: Issue = existing || {
    id: uid(),
    agent: run.agentId,
    version: run.v!,
    key,
    rev: 0,
    at,
    status: 'open',
    reason: x.reason,
    reports: [],
    private: personal,
    history: [],
  }
  const report: Reporter = {
    user: me.id,
    access: privateScope(me),
    run: run.id,
    at,
    approved: x.share === true && !personal,
    suggestion: x.suggestion ? safe(x.suggestion, 500) : undefined,
  }
  const index = issue.reports.findIndex((r) => r.user === me.id && r.run === run.id)
  if (index >= 0) issue.reports[index] = report
  else issue.reports.push(report)
  issue.rev++
  put(store, team.id, 'case', issue.id, issue.agent, issue)
  audit(ctx, '提交质量反馈', issue.id, '仅站内 · ' + (report.approved ? '已授权脱敏案例' : '未授权入库'))
  return { id: issue.id, status: issue.status }
}
const assignedTo = (issue: Issue, me: Member) =>
  issue.assignee === me.id && isEditor(me.role) && issue.reviewer === privateScope(me)
export function caseView(ctx: Context, issue: Issue): CaseView | undefined {
  const { team, me } = ctx
  const agent = team.agents.find((a) => a.id === issue.agent)
  if (!agent) return
  const reports = issue.reports.filter((r) => validReport(ctx, r))
  const mine = reports.some((r) => r.user === me.id)
  const manage = !issue.private && (managesAgent(me, agent) || assignedTo(issue, me))
  if (!reports.length || (!manage && !mine)) return
  const approved = reports.filter((r) => r.approved)
  const suggestions = reports
    .filter((r) => r.user === me.id || (manage && r.approved))
    .flatMap((r) => (r.suggestion ? [r.suggestion] : []))
  return {
    id: issue.id,
    rev: issue.rev,
    agent: issue.agent,
    at: issue.at,
    reason: issue.reason,
    status: issue.status,
    version: issue.version,
    count: manage ? new Set(reports.map((r) => r.user)).size : 1,
    assignee: manage ? issue.assignee : undefined,
    history: issue.history.map((h) => (manage ? h : { ...h, by: '', reason: '' })),
    suggestions: [...new Set(suggestions)],
    mine,
    manage,
    private: issue.private,
    canAdopt: manage && !!approved.length,
    sample: manage ? issue.sample : undefined,
    fixedVersion: issue.fixedVersion,
    previous: manage ? issue.previous : undefined,
    fixed: manage ? issue.fixed : undefined,
  }
}

function evidence(batches: Batch[], issue: Issue, version: number) {
  return batches
    .find(
      (b) =>
        !b.stale &&
        b.version === version &&
        b.results.some((t) => t.id === issue.sample && t.stamp === issue.stamp),
    )
    ?.results.find((t) => t.id === issue.sample)
}
export function handleCase(ctx: Context, x: Action) {
  const { store, team, me } = ctx
  const issue = get<Issue>(store, team.id, 'case', text(x.id))
  allow(issue, '该反馈不可访问')
  const view = caseView(ctx, issue)
  allow(view && (view.manage || (view.mine && issue.private)), '没有该反馈的处理权限')
  check(issue.rev === x.rev, '反馈已变化，请刷新后重试', 409)
  const agent = required(team.agents.find((a) => a.id === issue.agent))
  const reason = safe(x.reason, 400)
  const event = (action: string, status: CaseStatus) => {
    issue.status = status
    issue.rev++
    issue.history.push({ at: Date.now(), action, reason, by: me.name })
    put(store, team.id, 'case', issue.id, issue.agent, issue)
    audit(ctx, action, issue.id, status)
  }
  check(issue.status !== 'closed' && issue.status !== 'rejected', '反馈已经处理')
  if (x.action === 'assign') {
    allow(view.manage && managesAgent(me, agent), '仅负责人或管理员可指派')
    const member = team.members.find((m) => m.id === x.assignee && !m.digital && isEditor(m.role))
    allow(member, '请指定本团队有编辑权限的复核人')
    issue.assignee = member.id
    issue.reviewer = privateScope(member)
    event('指派核实', issue.status === 'accepted' ? 'accepted' : 'assigned')
  } else if (x.action === 'reject') {
    check(issue.status !== 'accepted', '已采纳的案例请完成回归验证')
    event(issue.private ? '本人撤回反馈' : '驳回纠错', 'rejected')
  } else if (x.action === 'accept') {
    allow(view.canAdopt && x.confirm === true, '需要反馈人授权，并由负责人确认脱敏与用途')
    check(!issue.sample && issue.status !== 'accepted', '该反馈已生成回归题', 409)
    check(x.checkRev === (agent.checkRev || 0), '测试集已更新，请刷新后重试', 409)
    const sample = cleanQuestion({ ...x.sample, id: 'qa-' + issue.id, required: true } as Question)
    check(sample.rule, '请指定可核对的业务规则')
    agent.checks ??= []
    check(
      agent.checks.length < 100 && !agent.checks.some((c) => c.id === sample.id),
      '题库已满或回归题已存在',
    )
    agent.checks.push(sample)
    agent.checkRev = (agent.checkRev || 0) + 1
    issue.sample = sample.id
    issue.stamp = fingerprint(sample)
    store.write(team)
    event('采纳并生成回归题', 'accepted')
  } else {
    check(x.action === 'close' && issue.status === 'accepted' && issue.sample, '请先采纳并验证回归题')
    allow(view.canAdopt)
    check(agent.live && agent.live > issue.version, '修复版本必须已上线且晚于原版本')
    const batches = batchHistory(ctx, agent)
    const before = evidence(batches, issue, issue.version)
    const after = evidence(batches, issue, agent.live)
    check(before?.status === 'failed' && before.runId, '请先用同一题集复现原版本错误')
    check(after?.status === 'passed' && after.runId, '当前上线版本尚未通过同一回归题')
    issue.previous = before.runId
    issue.fixed = after.runId
    issue.fixedVersion = agent.live
    event('回归通过并结案', 'closed')
  }
  if (x.action === 'close' || x.action === 'reject') {
    const notified = new Set<string>()
    for (const r of issue.reports) {
      if (notified.has(r.user) || !validReport(ctx, r)) continue
      notified.add(r.user)
      const id = uid()
      const note: Delivery = {
        id,
        at: Date.now(),
        agent: issue.agent,
        recipient: r.user,
        access: r.access,
        run: r.run,
        text:
          x.action === 'close'
            ? '你反馈的问题已在 v' + issue.fixedVersion + ' 通过回归验证并结案。'
            : '你提交的纠错已处理，请查看反馈进度。',
      }
      put(store, team.id, 'notice', id, issue.agent, note)
    }
  }
  return { id: issue.id, status: issue.status, rev: issue.rev }
}
export function notifications(ctx: Context, read?: string) {
  const list: Notice[] = []
  for (const n of rows<Delivery>(ctx.store, ctx.team.id, 'notice')) {
    if (n.recipient !== ctx.me.id) continue
    if (n.run) {
      const r = findRun(ctx.store, ctx.team.id, n.run)
      if (n.access !== privateScope(ctx.me) || !r || !sourceAccess(ctx, r)) continue
    } else if (
      !managesAgent(
        ctx.me,
        ctx.team.agents.find((a) => a.id === n.agent),
      )
    )
      continue
    if (read === n.id && !n.read) {
      n.read = true
      put(ctx.store, ctx.team.id, 'notice', n.id, n.agent, n)
      ctx.store.touch(ctx.team.id)
    }
    list.push({ id: n.id, at: n.at, agent: n.agent, text: n.text, read: n.read })
  }
  return list
}
