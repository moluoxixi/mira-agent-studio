import { routeServer } from '@mira/domain/mcp-servers'
import { recordChange } from './job-events.ts'
import type { ActionSummary } from '@mira/contracts/execution'
import { environment } from '../execution/public.ts'
import { expireApprovals, businessRule, eligibleForTool } from '../operations/public.ts'
import { queueTerminal } from './terminal-notices.ts'
import { jobSourcesVisible, jobSourcesCurrent, sourcesAvailable } from '../knowledge/public.ts'
import { approvalRequestId, assignReviewer, mayProcess } from './approvals.ts'
import type { ApprovalLedger } from './approval-commands.ts'
import type { Staff } from '../staff/public.ts'
import type { Action, Space } from '@mira/domain/types'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { Member } from '@mira/contracts/identity'
import { pendingJob, type WorkItem } from '@mira/domain/web'
import type { Conversation } from '@mira/contracts/jobs'
import { allow, check, fingerprint, bindingStamp, required, text, canUse } from '../../domain/core.ts'
import type { Runtime } from '../runtime/public.ts'
import type { Store } from '../../infrastructure/storage/store.ts'

// Manual operations are approved before a sandbox is allocated. Keep the request
// out of overview lists, and bind the decision to this exact immutable submission.
function manualReview(team: Space, j: WorkItem): ActionSummary {
  const op = required(j.operation)
  const service = required(
    team.services.find((s) => s.id === op.service),
    '操作连接已变更',
  )
  const cap = required(
    service.capabilities.find((c) => c.id === op.cap && c.kind === 'tool'),
    '操作已变更',
  )
  const link = team.agents
    .find((a) => a.id === j.agent)
    ?.releases.find((r) => r.v === j.v)
    ?.config.services.find((b) => b.id === op.service)
  const route = link && routeServer(team, link, op.cap)
  return {
    id: j.id,
    kind: 'operation',
    service: service.id,
    tool: cap.id,
    label: (route?.name ?? service.name) + ' · ' + cap.name,
    at: j.created,
    updated: j.updated,
    status: 'review',
    arguments: op.args,
    proof: fingerprint([
      j.id,
      j.agent,
      j.v,
      j.owner,
      j.due,
      j.created,
      bindingStamp(team, service, cap.id, link),
      businessRule(team, op)?.revision,
      j.replaces,
      op,
    ]),
  }
}
export type Grant = { caller: string; valid: () => void; context?: { traceId: string; parentSpan: string } }
export const parse = <T>(r: Record<string, unknown>) => JSON.parse(r.body as string) as T
export type StoredJob = WorkItem & ApprovalLedger & { submissionStamp?: string }
export type StoredConversation = Conversation & { access: string; owner: string; team: string }
export const stamp = (m: Member) => fingerprint([m.id, m.access, m.role])
export function request(j: WorkItem): ChatRequest {
  return { team: j.team, id: j.agent, mode: 'live', text: j.text, rev: j.v, operation: j.operation }
}

// The only write path for a job and its conversation, event log and terminal notice.
// Request handlers and the scheduler share these checks and transaction boundaries.
export class JobRepository {
  readonly store: Store
  readonly runtime: Runtime
  readonly staff: Staff
  constructor(runtime: Runtime, staff: Staff) {
    this.runtime = runtime
    this.store = runtime.store
    this.staff = staff
  }
  // Only a one-way reference to the submitting login lives in memory. No
  // tokens are stored in a job. A retry after a restart binds a new login.
  readonly logins = new Map<string, string>()
  // Only a derived caller ID is persisted. A delegated job needs its original
  // unexpired grant throughout execution, including time waiting for review.
  readonly peers = new Map<string, Grant>()
  activeLogin(item: WorkItem, login = this.logins.get(item.id)) {
    const identity = item.assignment?.lane === 'personal' ? item.assignment.by : item.owner
    return (
      !item.requiresLogin ||
      !!(
        login &&
        this.store.db
          .prepare('SELECT 1 FROM sessions WHERE digest=? AND user=? AND expires>?')
          .get(login, identity, Date.now())
      )
    )
  }
  checkPeer(item: WorkItem) {
    if (!item.caller) return
    const valid = this.peers.get(item.id)
    allow(valid, '协作授权已失效，请由调用方重新提交')
    valid.valid()
  }
  record(id: string) {
    return parse<StoredJob>(
      required(this.store.db.prepare('SELECT body FROM jobs WHERE id=?').get(text(id)), '任务已删除或不存在'),
    )
  }
  session(id: string) {
    const row = required(
      this.store.db.prepare('SELECT scope,body FROM conversations WHERE id=?').get(text(id)),
      '对话不存在或已删除',
    )
    return { scope: String(row.scope), value: parse<StoredConversation>(row) }
  }
  setSession(c: StoredConversation, scope: string) {
    this.store.db
      .prepare(
        'INSERT INTO conversations VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,body=excluded.body',
      )
      .run(c.id, c.team, c.owner, c.agent, scope, c.updated, JSON.stringify(c))
  }
  items(session: string) {
    return this.store.db
      .prepare('SELECT body FROM jobs WHERE session=? ORDER BY rowid')
      .all(session)
      .map((r) => parse<StoredJob>(r))
  }
  canRead(team: Space, me: Member, c: StoredConversation) {
    const a = team.agents.find((a) => a.id === c.agent)
    return c.team === team.id && c.owner === me.id && c.access === stamp(me) && !!a && canUse(a, me)
  }
  savedScope(j: WorkItem) {
    this.checkPeer(j)
    const staff = j.assignment && this.staff.context(j)
    const s = this.session(j.session)
    const r = this.runtime.resolve(j.owner, request(j), { environments: j.environments, staff })
    environment(r.team, r.config.environment, j.environments)
    allow(jobSourcesCurrent(r.team, j), '引用的资料已撤权，请重新发起')
    allow(s.value.access === stamp(r.me) && s.scope === r.scope, '权限、版本或资料已变更，请新建对话')
    return r
  }
  read(user: string, teamId: string, id: string) {
    const { team, me } = this.store.space(user, teamId)
    const row = this.store.db
      .prepare('SELECT body FROM jobs WHERE team=? AND user=? AND id=?')
      .get(team.id, user, text(id))
    allow(row, '该任务已删除或不在你的授权范围')
    const j = parse<WorkItem>(row)
    allow(j.team === team.id && j.owner === user)
    allow(this.canRead(team, me, this.session(j.session).value), '对话已不可访问')
    allow(jobSourcesVisible(team, j), '引用的资料已撤权')
    return j
  }
  viewJob(user: string, x: Action) {
    const { team, me } = this.store.space(user, x.team)
    const j = this.record(x.id)
    allow(j.team === team.id)
    if (j.assignment) {
      const output = this.staff
        .detail(team, me, { op: 'detail', staff: j.owner, id: j.assignment.caseId })
        .outputs.find((o) => o.id === j.id)
      allow(output && !output.hidden, '事项的权限或版本已变更')
    } else this.read(user, team.id, j.id)
    return j
  }
  inspect(user: string, x: Action) {
    const { team, me } = this.store.space(user, x.team)
    const j = this.record(x.id)
    allow(j.team === team.id)
    check(
      j.status === 'approval' && j.operation && !j.progress?.steps.some((s) => s.status === 'review'),
      '该操作已处理，请刷新',
      409,
    )
    this.savedScope(j)
    allow(mayProcess(team, me, j), '无权审核本次操作')
    const id = approvalRequestId(j)
    check(x.approvalRequestId === undefined || x.approvalRequestId === id, '申请已更新，请刷新后核对', 409)
    return { ...manualReview(team, j), approvalRequestId: id, expectedRevision: j.updated }
  }
  save(item: StoredJob, event?: string, runId?: string, fresh = false): void {
    // Keep the job, conversation and staff timeline at the same durable revision.
    if (!this.store.db.isTransaction) return this.store.atomic(() => this.save(item, event, runId, fresh))
    const previous = fresh ? undefined : this.record(item.id)
    if (!pendingJob(item.status)) {
      this.logins.delete(item.id)
      this.peers.delete(item.id)
    }
    item.updated = Math.max(Date.now(), item.updated + 1)
    delete item.legacyReview
    if (item.status === 'approval') {
      assignReviewer(this.store.space(item.owner, item.team).team, item)
      // A legacy client can safely decide only an unambiguous first request.
      // Never infer a missing request ID for a reissued or pre-upgrade approval.
      if (fresh || (previous?.status === 'running' && item.attempt === 1))
        item.legacyReview = approvalRequestId(item)
    }
    if (item.status === 'error') expireApprovals(item.progress, item.updated)
    if (item.needsApproval && event && item.status !== 'running') this.store.touch(item.team)
    if (event) item.history.push({ at: item.updated, text: event, runId })
    const s = this.session(item.session)
    const c = s.value
    if (fresh) c.count++
    const latest =
      fresh ||
      this.store.db
        .prepare('SELECT id FROM jobs WHERE session=? ORDER BY rowid DESC LIMIT 1')
        .get(item.session)?.id === item.id
    if (latest) {
      c.status = item.status
      c.updated = item.updated
    }
    this.store.db
      .prepare(
        'INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,due=excluded.due,updated=excluded.updated,body=excluded.body',
      )
      .run(
        item.id,
        item.team,
        item.owner,
        item.session,
        item.status,
        item.due,
        item.updated,
        JSON.stringify(item),
      )
    recordChange(this.store.db, item, previous)
    queueTerminal(this.store, item, previous)
    if (latest) this.setSession(c, s.scope)
    if (latest && item.assignment && !fresh && item.status !== 'cancelled' && event) this.staff.changed(item)
  }
  checkPendingLimit(user: string) {
    const count = Number(
      this.store.db
        .prepare(
          "SELECT count(*) AS n FROM jobs WHERE user=? AND status IN ('scheduled','approval','running','queued')",
        )
        .get(user)?.n,
    )
    check(count < 50, '当前已有 50 项未完成任务，请先处理', 429)
  }
  authorized(item: WorkItem, team: Space, required: boolean) {
    if (required || item.needsApproval) {
      allow(
        item.approvedBy &&
          (!(item.assignment || required || team.requireReview) ||
            (item.approvedBy !== item.owner && item.approvedBy !== item.assignment?.by)),
        '请重新提交审批',
      )
      if (item.operation && (required || item.approvalSeal)) {
        const seal = item.approvalSeal
        allow(
          seal &&
            seal.by !== item.owner &&
            seal.by !== item.assignment?.by &&
            seal.proof === manualReview(team, item).proof &&
            team.members.some((m) => m.id === seal.by && eligibleForTool(team, m, item.operation)) &&
            sourcesAvailable(team, item.origins || [], [seal.by]) &&
            Date.now() < seal.at + 86400000,
          '原操作审批已过期或失效，请重新提交',
        )
      }
      allow(
        team.members.some((m) => {
          const last = item.progress?.steps.findLast(
            (s) => s.approvedBy === item.approvedBy && s.tool && s.service,
          )
          const op = last ? { service: last.service!, cap: last.tool! } : item.operation
          return m.id === item.approvedBy && eligibleForTool(team, m, op)
        }),
        '审批人权限已变更',
      )
    }
  }
}
