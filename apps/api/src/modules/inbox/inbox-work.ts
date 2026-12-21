import { canPublish, isEditor } from '@mira/domain/types'
import { caseLabels, finalCase, type StaffDelivery } from '@mira/domain/staff'
import { jobLabel, reviewLabel, type WorkItem } from '@mira/domain/web'
import { progressLabel } from '@mira/domain/business'
import { mayProcess, qualified, subject } from '../jobs/public.ts'
import { catalogRows } from '../catalog/public.ts'
import { AppError, canUse, credential, fingerprint } from '../../domain/core.ts'
import { day, daysAhead, type Feed } from './inbox-data.ts'
import { jobSourcesVisible } from '../knowledge/public.ts'
import { businessView, getOperation } from '../operations/public.ts'
import { availableForReview, reviewers } from '../agents/public.ts'
import { Runtime } from '../runtime/public.ts'
import {
  Staff,
  type CaseFile,
  current,
  manages,
  postVisible,
  privateScope,
  visible,
} from '../staff/public.ts'

function permitted<T>(fn: () => T) {
  try {
    return fn()
  } catch (e) {
    if (!(e instanceof AppError)) throw e
    return undefined
  }
}
function approvals({ team, me, store, add, countOnly }: Feed) {
  if (!isEditor(me.role)) return
  for (const r of team.reviews || []) {
    const a = team.agents.find((a) => a.id === r.agent)
    if (!a) continue
    const path = 'reviews/' + r.id
    const info = { key: 'release/' + r.id, at: r.decided || r.at, path, category: 'approval' as const }
    const config = r.restore ? a.releases.find((v) => v.v === r.restore)?.config : a.draft
    if (!config) continue
    if (r.status !== 'pending') {
      if (r.user === me.id && r.status !== 'withdrawn')
        add({
          ...info,
          status: 'notice',
          title: '发布申请' + reviewLabel[r.status],
          action: '查看审核结果',
          revision: r.status,
        })
      else if (
        r.assigned === me.id &&
        canPublish(me.role) &&
        reviewers(team, r.user, config).some((m) => m.id === me.id)
      )
        add({ ...info, status: 'done', title: '发布审核' + reviewLabel[r.status], action: '查看审核记录' })
      continue
    }
    const eligible = reviewers(team, r.user, config)
    const assigned = eligible.find((m) => m.id === r.assigned)
    if (!assigned && me.role === 'owner') {
      add({ ...info, title: '发布申请缺少合格审核人', action: '分配发布人', path: 'team' })
    } else if (assigned?.id === me.id) {
      const timeout = r.transfers?.at(-1)?.reason === '超时提醒'
      add({
        ...info,
        title: (timeout ? '超时转交 · ' : '') + '助手发布申请',
        action: '核对测试与发布',
        due: r.deadline,
        revision: r.transfers?.length,
      })
    } else if (r.user === me.id && !countOnly) {
      add({
        ...info,
        status: 'progress',
        title: '已提交发布申请',
        action: '查看申请',
        owner: assigned?.name || '待分配',
        due: r.deadline,
      })
    }
  }
  if (
    !availableForReview(team, me) ||
    !store.db.prepare("SELECT 1 FROM catalog WHERE team=? AND status='pending' LIMIT 1").get(team.id)
  )
    return
  for (const c of catalogRows(store, team, me)) {
    if (
      c.historyOnly ||
      c.team !== team.id ||
      c.status !== 'pending' ||
      (team.requireReview && c.user === me.id)
    )
      continue
    add({
      key: 'catalog/' + c.id,
      category: 'approval',
      title: '资源共享申请',
      at: c.at,
      action: '审核共享范围',
      path: 'catalog/review/' + c.id,
      revision: c.revision,
    })
  }
}

// Consult the same receipt authorizations as the business page. Only expose
// the need to reconcile, never counterparties, parameters or receipt bodies.
function receipts({ store, team, me, add, now }: Feed) {
  const handled = new Set<string>()
  if (!store.db.prepare('SELECT 1 FROM operations WHERE team=? LIMIT 1').get(team.id)) return handled
  for (const r of businessView(store, me.id, team.id).receipts) {
    const open = r.state === 'accepted' || r.state === 'unknown'
    if (!open && (!r.checkedBy || r.updated < now - 30 * day)) continue
    const record = getOperation(store, team.id, r.id)
    if (record.lane === 'personal') {
      // Generic approval rights never subscribe a supervisor to a private case.
      if (r.approver !== me.id || !record.staffCase || !record.delegate) continue
      const m = team.members.find((m) => m.id === record.delegate && !m.digital)
      const e = team.employees?.find((e) => e.id === r.owner)
      if (
        !m ||
        !e ||
        !current(e) ||
        !visible(m, e) ||
        !store.db
          .prepare(
            `SELECT 1 FROM staffCases WHERE team=? AND employee=? AND id=?
           AND lane=? AND coalesce(json_extract(body,'$.delegatedUntil'),json_extract(body,'$.deadline'))>?`,
          )
          .get(team.id, e.id, record.staffCase, privateScope(m), now)
      )
        continue
    }
    if (r.owner === me.id) handled.add(r.job)
    const path = 'business/receipts/' + r.id
    if (!open && r.owner !== me.id && r.checkedBy !== me.id) continue
    if (open && !r.canCheck && !r.canLookup && r.owner !== me.id) continue
    add({
      key: 'receipt/' + r.id,
      category: 'receipt',
      path,
      at: r.updated,
      revision: r.state,
      status: !open ? 'done' : r.canCheck || r.canLookup ? undefined : 'notice',
      title: !open
        ? '业务回执已核对'
        : r.state === 'unknown'
          ? '业务结果未知，请勿重发'
          : '对方已受理，等待确认',
      action: !open ? '查看回执' : r.canCheck ? '登记核对结论' : r.canLookup ? '查询回执' : '查看核对进度',
    })
  }
  return handled
}

function tasks(feed: Feed, staff: Staff | undefined, receiptJobs: Set<string>) {
  const { store, team, me, add, now, countOnly } = feed
  const canReview = canPublish(me.role) || !!team.business?.rules.some((r) => r.approvers.includes(me.id))
  const agents = new Map(team.agents.map((a) => [a.id, a]))
  // Skip historical results entirely on badge requests. Preserve provenance
  // fields (including nested evidence) for the current authorization check.
  const rows = store.db
    .prepare(
      `SELECT j.status,j.body,json_extract(c.body,'$.access') AS access,c.agent
    FROM jobs j JOIN conversations c ON c.id=j.session AND c.user=j.user AND c.team=j.team
    WHERE j.team=? AND ((j.user=? AND (j.status IN ('paused','error','rejected') OR
        (?=0 AND (j.status NOT IN ('done','cancelled') OR j.updated>?)) OR
        (j.status='cancelled' AND EXISTS(SELECT 1 FROM json_each(j.body,'$.progress.steps') s WHERE json_extract(s.value,'$.status')='pending'))))
      OR (? AND j.status='approval' AND (json_extract(j.body,'$.assignedReviewer')=? OR
          (? AND json_extract(j.body,'$.assignedReviewer') IS NULL)))) ORDER BY j.updated DESC`,
    )
    .iterate(
      team.id,
      me.id,
      Number(countOnly),
      now - 30 * day,
      Number(canReview),
      me.id,
      Number(me.role === 'owner'),
    )
  let done = 0
  for (const row of rows) {
    if (row.status === 'done' && done >= 30) continue
    const j = JSON.parse(String(row.body)) as WorkItem
    const agent = agents.get(j.agent)
    const owner = team.members.find((m) => m.id === j.owner)
    if (
      !agent ||
      !owner ||
      j.withheld ||
      row.agent !== agent.id ||
      !canUse(agent, owner) ||
      row.access !== fingerprint([owner.id, owner.access, owner.role]) ||
      !jobSourcesVisible(team, j)
    )
      continue
    if (j.status === 'approval') {
      if (j.assignment && (!staff || !permitted(() => staff.context(j)))) continue
      if (mayProcess(team, me, j)) {
        add({
          key: 'approval/' + j.id,
          category: 'approval',
          title:
            (j.error?.startsWith('审批超时') ? '超时提醒 · ' : '') +
            (subject(j) ? '业务操作待审批' : '任务待审批'),
          at: j.updated,
          due: j.deadline,
          revision: j.attempt,
          path: 'tasks/review/' + j.id,
          action: '核对申请',
        })
        continue
      }
      if (
        !j.assignedReviewer &&
        me.role === 'owner' &&
        j.assignment?.lane !== 'personal' &&
        !team.members.some((m) => qualified(team, m, j))
      ) {
        const business = !!subject(j)
        add({
          key: 'unassigned/' + j.id,
          category: 'access',
          title: '任务缺少合格审批人',
          at: j.updated,
          path: business ? 'business/rules' : 'team',
          action: business ? '核对业务授权' : '分配发布人',
        })
        continue
      }
    }
    if (j.owner !== me.id || j.assignment || !jobSourcesVisible(team, j, me.id)) continue
    const info = {
      key: 'job/' + j.id,
      at: j.updated,
      revision: j.attempt + '/' + j.status + '/' + (j.pauseReason || ''),
    }
    const task = 'tasks/item/' + j.id,
      chat = 'chat/' + j.agent + '/' + team.id + '/' + j.session
    const name = credential.test(j.name) ? '任务' : j.name
    const status = progressLabel({ status: j.status, actions: j.progress?.steps })
    const cancel = status === '取消待确认'
    const input =
      j.status === 'paused' &&
      (j.pauseReason === 'input' || j.progress?.steps.some((s) => s.status === 'input'))
    if (input) {
      add({ ...info, category: 'input', title: name + ' · 等待补充', action: '补充材料', path: chat })
    } else if (cancel || ['error', 'paused', 'rejected'].includes(j.status)) {
      if (receiptJobs.has(j.id) && !cancel) continue
      const label = status || (j.pauseReason === 'login' ? '需要重新登录' : jobLabel[j.status])
      add({
        ...info,
        category: 'failure',
        title: name + ' · ' + label,
        path: task,
        action: cancel ? '核对取消状态' : '查看原因与下一步',
      })
    } else if (!countOnly) {
      const closed = j.status === 'done' || j.status === 'cancelled'
      if (closed && ++done > 30) continue
      const reviewer =
        j.status === 'approval'
          ? team.members.find((m) => m.id === j.assignedReviewer && mayProcess(team, m, j))
          : undefined
      add({
        ...info,
        category: 'task',
        status: closed ? 'done' : 'progress',
        title: name + ' · ' + jobLabel[j.status],
        owner: j.status === 'approval' ? reviewer?.name || '待重新分配' : me.name,
        due: reviewer ? j.deadline : undefined,
        path: j.status === 'done' ? chat : task,
        action: j.status === 'done' ? '查看结果' : '查看任务',
      })
    }
  }
}

function employees(feed: Feed, staff: Staff) {
  const { team, store, me, add, scope, now, countOnly } = feed
  if (!team.employees?.length) return
  const roster = new Map(team.employees.filter((e) => visible(me, e)).map((e) => [e.id, e]))
  for (const e of roster.values()) {
    if (
      !manages(me, e) ||
      (e.manager !== me.id && team.members.some((m) => m.id === e.manager && !m.digital))
    )
      continue
    const path = 'staff/' + e.id + '/' + team.id
    if (e.status !== 'retired' && e.until && e.until <= now + daysAhead)
      add({
        key: 'staffExpiry/' + e.id,
        category: 'access',
        title: '岗位授权' + (e.until > now ? '即将到期' : '已到期'),
        due: e.until,
        revision: e.rev,
        path,
        action: '核对岗位授权',
      })
    for (const plan of staff.plans(team.id, e.id)) {
      if (plan.active || !postVisible(me, e, plan)) continue
      add({
        key: 'plan/' + plan.id,
        category: 'plan',
        title: plan.error ? '工作计划异常暂停' : '工作计划已暂停',
        revision: plan.rev,
        path: path + '/plan/' + plan.id,
        action: '核对计划与授权',
      })
    }
  }
  const rows = store.db
    .prepare(
      `SELECT body FROM staffCases WHERE team=? AND (lane=? OR lane='post') AND
      (json_extract(body,'$.status') NOT IN ('closed','cancelled') OR updated>?) ORDER BY updated DESC`,
    )
    .iterate(team.id, scope, now - 30 * day)
  let completed = 0
  for (const row of rows) {
    const c = JSON.parse(String(row.body)) as CaseFile
    const e = roster.get(c.staff)
    if (c.lane === 'post' && c.recipients?.some((r) => r.id === me.id)) {
      const d = permitted(() => staff.handle(me.id, { op: 'delivery', id: c.id, team: team.id })) as
        StaffDelivery | undefined
      // Changes to internal notes or evidence never generate another
      // notification for someone who can only see the released status.
      if (d)
        add({
          key: 'delivery/' + d.id,
          category: 'delivery',
          status: 'notice',
          at: c.ended || c.created,
          revision: [d.level, d.status, d.conclusion].join('/'),
          title: '岗位交付 · ' + caseLabels[d.status],
          action: d.level === 'progress' ? '查看进度' : '查看交付',
          path: 'staff//' + team.id + '/delivery/' + d.id,
        })
    }
    if (!e) continue
    const personal = c.lane === 'personal'
    const closed = finalCase(c.status)
    if (personal) {
      if (
        c.scope !== scope ||
        !current(e) ||
        e.status !== 'active' ||
        (c.delegatedUntil ?? c.deadline) <= now
      )
        continue
    } else {
      if (!postVisible(me, e, c)) continue
      // An administrator's visibility is not a standing reminder subscription.
      const responsible = c.takenBy || e.manager
      const assignee = team.members.find((m) => !m.digital && m.id === responsible && postVisible(m, e, c))
      if (assignee ? assignee.id !== me.id : me.role !== 'owner') continue
    }
    const due = Math.min(c.deadline, personal ? c.delegatedUntil || Infinity : Infinity)
    const overdue = due <= now || !!c.escalated
    const needs =
      overdue ||
      !!(c.remindAt && c.remindAt <= now) ||
      ['offered', 'review', 'failed', 'human'].includes(c.status) ||
      c.jobStatus === 'paused'
    if (countOnly && (closed || !needs)) continue
    if (closed && completed >= 20) continue
    let sealed = false
    if (c.job) {
      const detail = permitted(() => staff.detail(team, me, { op: 'detail', id: c.id, staff: e.id }))
      const output = detail?.outputs.find((o) => o.id === c.job)
      if (!output || (personal && output.hidden)) continue
      // Handover transfers the case independently of the old output.
      // Prompt for a fresh check without restoring that output or its link.
      sealed = !!output.hidden
    }
    if (closed) completed++
    const failed = !closed && (sealed || c.status === 'failed' || c.status === 'human')
    const paused = c.jobStatus === 'paused'
    const label = personal ? '个人委托' : c.trial ? '试岗交付' : e.code + ' · 岗位工作'
    const action = closed
      ? '查看记录'
      : sealed
        ? '按当前授权重新核对'
        : c.status === 'offered'
          ? '核对协办'
          : paused
            ? '继续办理'
            : failed
              ? '人工处理'
              : c.status === 'review'
                ? '验收交付'
                : overdue
                  ? '跟进超时'
                  : '查看进度'
    add({
      key: 'case/' + c.id,
      path: 'staff/' + e.id + '/' + team.id + '/case/' + c.id,
      category: failed ? 'failure' : paused ? 'input' : 'delivery',
      title: label + ' · ' + (sealed && !closed ? '原结果已封存' : caseLabels[c.status]),
      action,
      at: c.updated,
      due,
      revision: c.rev + '/' + sealed,
      status: closed ? 'done' : overdue ? 'overdue' : needs ? 'todo' : 'progress',
    })
  }
}

export function workTodos(feed: Feed) {
  approvals(feed)
  // Staff.detail, context and delivery share the same revocation checks as
  // the original page. This projection never starts a worker or dispatches.
  const readOnly = (): never => {
    throw new AppError('请回到原事项办理', 403)
  }
  const staff = feed.team.employees?.length
    ? new Staff(new Runtime(feed.store, readOnly), { enqueue: readOnly, cancel: readOnly })
    : undefined
  tasks(feed, staff, receipts(feed))
  if (staff) employees(feed, staff)
}
