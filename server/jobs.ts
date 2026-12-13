import { childSnapshot, delegate } from './a2a.ts'
import { environmentsOf, type ActionSummary } from '../shared/execution.ts'
import { environment } from './environments.ts'
import { canReview, actions, expireApprovals, proof, publicProgress, unsafeRetry } from './program.ts'
import { jobSourcesVisible, mergeOrigins } from './library-access.ts'
import { permitted } from './access.ts'
import { Staff } from './staff.ts'
import type { Assignment } from '../shared/staff.ts'
import {
  canPublish,
  type Action,
  type Turn,
  type ChatRequest,
  type Space,
  type Member,
} from '../shared/types.ts'
import {
  pendingJob,
  itemRevision,
  type WorkList,
  type Conversation,
  type WorkItem,
  type WorkSummary,
  type ResourceFile,
} from '../shared/web.ts'
import { allow, check, AppError, fingerprint, number, required, text, uid, canUse, list } from './core.ts'
import { validateOperation } from './mcp.ts'
import type { Runtime } from './runtime.ts'
import type { Dispatcher } from './dispatch.ts'
import type { Store } from './store.ts'

const withheldReason = '相关资料的访问权限已变化，本轮内容已隐藏。'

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
  return {
    id: j.id,
    kind: 'operation',
    label: service.name + ' · ' + cap.name,
    at: j.created,
    updated: j.updated,
    status: 'review',
    arguments: op.args,
    proof: fingerprint([j.id, j.agent, j.v, j.owner, j.due, j.created, service.at, op]),
  }
}
type Grant = { caller: string; valid: () => void; context?: { traceId: string; parentSpan: string } }
const parse = <T>(r: Record<string, unknown>) => JSON.parse(r.body as string) as T
type StoredConversation = Conversation & { access: string; owner: string; team: string }
const stamp = (m: Member) => fingerprint([m.id, m.access, m.role])
const meta = (j: WorkItem, title: string): WorkSummary => ({
  id: j.id,
  by: j.by,
  owner: j.owner,
  agent: j.agent,
  name: j.name,
  icon: j.icon,
  v: j.v,
  session: j.session,
  created: j.created,
  updated: j.updated,
  due: j.due,
  status: j.status,
  attempt: j.attempt,
  reason: j.reason,
  operationName: j.operationName,
  error: j.error,
  needsApproval: j.needsApproval,
  requiredApproval: j.requiredApproval,
  via: j.via,
  requestedBy: j.assignment?.by,
  title,
})
function cleanFiles(files: unknown) {
  let size = 0
  const safe = list(
    files || [],
    (f: any): ResourceFile => {
      const name = text(f.name, 120)
      check(
        !/[\\/\0]/.test(name) && /\.(pdf|docx|xlsx|md|txt|csv|json|log|tsv)$/i.test(name),
        '只支持 PDF、DOCX、XLSX 和纯文本文件',
      )
      const content = text(f.text, 100000)
      size += content.length
      return { name, text: content }
    },
    4,
  )
  check(size <= 120000, '附件提取的文字合计最多 12 万字')
  return safe
}
function request(j: WorkItem): ChatRequest {
  return { team: j.team, id: j.agent, mode: 'live', text: j.text, rev: j.v, operation: j.operation }
}
export class Jobs {
  store: Store
  runtime: Runtime
  staff: Staff
  private active = new Map<string, AbortController>()
  // Only a one-way reference to the submitting login lives in memory. No
  // tokens are stored in a job. A retry after a restart binds a new login.
  private logins = new Map<string, string>()
  // Only a derived caller ID is persisted. A delegated job needs its original
  // unexpired grant throughout execution, including time waiting for review.
  private peers = new Map<string, Grant>()
  private checkPeer(item: WorkItem) {
    if (!item.caller) return
    const valid = this.peers.get(item.id)
    allow(valid, '协作授权已失效，请由调用方重新提交')
    valid.valid()
  }
  private clock?: ReturnType<typeof setInterval>
  private closing = false
  private seenRevision = -1
  private inFlight = new Set<Promise<void>>()
  private dispatcher?: Dispatcher
  private drained?: Promise<void>
  constructor(runtime: Runtime, dispatcher?: Dispatcher) {
    this.dispatcher = dispatcher
    this.runtime = runtime
    this.store = runtime.store
    this.staff = new Staff(runtime, {
      enqueue: (user, x, assignment, login) =>
        this.record(this.enqueue(user, x, undefined, login, undefined, assignment).id),
      cancel: (j) => {
        this.stopChildren(j)
        this.active.get(j.id)?.abort()
        j.status = 'cancelled'
        j.error = j.operation ? '已停止，请核对外部操作状态' : '已停止'
        this.save(j, j.error)
      },
    })
  }
  startWorker() {
    if (this.clock) return
    this.closing = false
    // No automatic replay of an in-flight request after an unclean stop.
    this.store.atomic(() => {
      for (const row of this.store.db.prepare("SELECT body FROM jobs WHERE status='running'").all()) {
        const item = parse<WorkItem>(row)
        item.status = 'paused'
        item.error = item.operation
          ? '服务重启，操作可能已生效。请核对后发起新任务。'
          : '服务重启，请确认后从原输入重新运行。'
        this.save(item, item.error)
      }
    })
    this.dispatcher?.start(async (id, attempt) => {
      if (this.closing || (this.store.control && !this.store.control.info().online)) return
      const row = this.store.db
        .prepare("SELECT body FROM jobs WHERE id=? AND status IN ('scheduled','queued') AND due<=?")
        .get(id, Date.now())
      if (!row) return
      const item = parse<WorkItem>(row)
      if (item.attempt === attempt) await this.take(item)
    })
    this.clock = setInterval(() => {
      try {
        this.pump()
      } catch {
        console.error('任务队列检查失败，请检查数据库和磁盘空间')
      }
    }, 500)
    this.clock.unref()
    this.pump()
  }
  close() {
    return (this.drained ??= this.drain())
  }
  private async drain() {
    this.closing = true
    clearInterval(this.clock)
    this.clock = undefined
    for (const ctl of this.active.values()) ctl.abort()
    await Promise.allSettled(this.inFlight)
    await this.dispatcher?.close()
  }
  private record(id: string) {
    return parse<WorkItem>(
      required(this.store.db.prepare('SELECT body FROM jobs WHERE id=?').get(text(id)), '任务已删除或不存在'),
    )
  }
  private session(id: string) {
    const row = required(
      this.store.db.prepare('SELECT scope,body FROM conversations WHERE id=?').get(text(id)),
      '对话不存在或已删除',
    )
    return { scope: String(row.scope), value: parse<StoredConversation>(row) }
  }
  private setSession(c: StoredConversation, scope: string) {
    this.store.db
      .prepare(
        'INSERT INTO conversations VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,body=excluded.body',
      )
      .run(c.id, c.team, c.owner, c.agent, scope, c.updated, JSON.stringify(c))
  }
  private items(session: string) {
    return this.store.db
      .prepare('SELECT body FROM jobs WHERE session=? ORDER BY rowid')
      .all(session)
      .map((r) => parse<WorkItem>(r))
  }
  private canRead(team: Space, me: Member, c: StoredConversation) {
    const a = team.agents.find((a) => a.id === c.agent)
    return c.team === team.id && c.owner === me.id && c.access === stamp(me) && !!a && canUse(a, me)
  }
  private savedScope(j: WorkItem) {
    this.checkPeer(j)
    if (j.assignment) this.staff.context(j)
    const s = this.session(j.session)
    const r = this.runtime.resolve(j.owner, request(j))
    environment(r.team, r.config.environment, j.environments)
    allow(jobSourcesVisible(r.team, j), '引用的资料已撤权，请重新发起')
    allow(s.value.access === stamp(r.me) && s.scope === r.scope, '权限、版本或资料已变更，请新建对话')
    return r
  }
  read(user: string, teamId: string, id: string) {
    const j = this.record(id)
    allow(j.team === teamId && j.owner === user)
    const { team, me } = this.store.space(user, teamId)
    allow(this.canRead(team, me, this.session(j.session).value), '对话已不可访问')
    allow(jobSourcesVisible(team, j), '引用的资料已撤权')
    return j
  }
  private viewJob(user: string, x: Action) {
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
    allow(j.team === team.id && permitted(me, team.id, 'job', 'approve', true, j.team))
    check(
      j.status === 'approval' && j.operation && !j.progress?.steps.some((s) => s.status === 'review'),
      '该操作已处理，请刷新',
      409,
    )
    this.savedScope(j)
    allow(jobSourcesVisible(team, j, user) && canReview(team, user, j.origins || []), '无权审核本次操作')
    return manualReview(team, j)
  }
  task(user: string, x: Action) {
    const j = this.viewJob(user, x)
    return childSnapshot(
      j,
      required(
        j.progress?.steps.find((s) => s.id === x.task),
        '子任务不存在',
      ),
    )
  }
  private stopChildren(item: WorkItem, only?: string) {
    const active = this.active.has(item.id)
    const branch = new Set([only])
    for (const step of item.progress?.steps || []) {
      if (only && step.parent && branch.has(step.parent)) branch.add(step.id)
      if (only && !branch.has(step.id)) continue
      if (step.kind === 'operation' && step.status === 'running') {
        step.status = 'uncertain'
        step.detail = '操作回执需人工核对'
      }
      if (!['running', 'input', 'ready', 'review', 'pending'].includes(step.status)) continue
      if (step.kind !== 'agent' || !step.peerId) {
        step.status = 'cancelled'
        step.updated = Date.now()
        continue
      }
      step.status = 'pending'
      step.detail = '取消待确认，请核对远端记录'
      if (active || !step.remoteId) continue
      const login = this.logins.get(item.id)
      const task = Promise.resolve()
        .then(async () => {
          const { team } = this.store.space(item.owner, item.team)
          const ep = required(this.store.registry.get(item.team, step.peerId!))
          const valid = () => {
            allow(step.peerVersion === ep.at && this.store.registry.get(item.team, ep.id)?.at === ep.at)
            if (item.caller) this.checkPeer(item)
          }
          valid()
          const actor = this.store.identity(
            item.assignment?.lane === 'personal' ? item.assignment.by : item.owner,
            item.team,
            item.progress?.trace,
            login,
          )
          if (item.assignment?.lane === 'post') {
            actor.employee = {
              caseId: item.assignment.caseId,
              code: required(team.employees?.find((e) => e.id === item.owner)).code,
            }
          }
          await delegate(ep, actor, undefined, AbortSignal.timeout(7000), valid, undefined, {
            step,
            save: async () => {},
            resume: true,
            canPause: false,
            cancel: true,
          })
          const current = this.record(item.id)
          const saved = current.progress?.steps.find((s) => s.id === step.id)
          if (saved?.status === 'pending') {
            Object.assign(saved, {
              status: step.status,
              remoteStatus: step.remoteStatus,
              detail: step.detail,
              updated: Date.now(),
            })
            this.save(current, step.detail)
            if (this.store.control) await this.store.control.flush()
          }
        })
        .catch(() => {
          /* Keep the persisted pending state when the peer cannot be verified. */
        })
        .finally(() => {
          this.inFlight.delete(task)
        })
      this.inFlight.add(task)
    }
  }
  artifact(user: string, x: Action) {
    const { team, me } = this.store.space(user, x.team)
    const j = this.record(x.id)
    allow(j.team === team.id && j.status === 'done')
    const files = j.assignment
      ? this.staff
          .detail(team, me, { op: 'detail', staff: j.owner, id: j.assignment.caseId })
          .outputs.find((o) => o.id === j.id)?.artifacts
      : publicProgress(this.read(user, team.id, j.id).progress, true).artifacts
    return required(files?.[number(x.index, 45, 0)], '文稿已不可用，请刷新')
  }
  agentTasks(user: string, teamId: string, agent: string) {
    const { team, me } = this.store.space(user, teamId)
    return this.store.db
      .prepare(
        "SELECT body FROM jobs WHERE team=? AND user=? AND json_extract(body,'$.agent')=? AND json_extract(body,'$.via')='a2a' ORDER BY updated DESC",
      )
      .all(teamId, user, agent)
      .map((r) => parse<WorkItem>(r))
      .filter((j) => this.canRead(team, me, this.session(j.session).value) && jobSourcesVisible(team, j))
  }
  list(user: string, x: Action): WorkList {
    const { team, me } = this.store.space(user, x.team)
    const rows = this.store.db
      .prepare('SELECT scope,body FROM conversations WHERE team=? AND user=? ORDER BY updated DESC')
      .all(team.id, user)
    const visible = new Map<string, Conversation>()
    const scopeCache = new Map<string, string>()
    for (const row of rows) {
      const c = parse<StoredConversation>(row)
      if (!this.canRead(team, me, c)) continue
      const key = c.agent + '@' + c.v
      if (!scopeCache.has(key)) {
        try {
          scopeCache.set(
            key,
            this.runtime.resolve(user, { id: c.agent, team: team.id, mode: 'live', rev: c.v, text: '查询' })
              .scope,
          )
        } catch {
          scopeCache.set(key, '')
        }
      }
      const { access, owner, team: source, ...publicView } = c
      visible.set(c.id, { ...publicView, current: scopeCache.get(key) === row.scope })
    }
    // Search only private text of this user's accessible conversations. Never return other hits.
    const term = x.search ? text(x.search, 100, 0).toLowerCase() : ''
    if (term) {
      const matches = this.store.db
        .prepare(
          "SELECT id,session,json_extract(body,'$.text') AS question,json_extract(body,'$.answer') AS answer FROM jobs WHERE team=? AND user=? AND (instr(lower(json_extract(body,'$.text')),?) OR instr(lower(json_extract(body,'$.answer')),?)) ORDER BY rowid DESC",
        )
        .all(team.id, user, term, term)
      for (const row of matches) {
        const c = visible.get(String(row.session))
        if (!c || c.match || !jobSourcesVisible(team, this.record(String(row.id)))) continue
        const content = [row.question, row.answer].map(String).find((v) => v.toLowerCase().includes(term))
        if (!content) continue
        const at = content.toLowerCase().indexOf(term)
        c.match =
          (at > 16 ? '…' : '') +
          content.slice(Math.max(0, at - 16), at + term.length + 48).replace(/\s+/g, ' ') +
          (content.length > at + term.length + 48 ? '…' : '')
      }
    }
    const conversations = [...visible.values()].sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated,
    )
    const jobs: WorkSummary[] = [],
      approvals: WorkSummary[] = []
    const tasks = this.store.db
      .prepare(
        "SELECT json_remove(body,'$.files','$.text','$.evidence','$.collaborators','$.answer','$.operation','$.history') AS body FROM jobs WHERE team=? AND (user=? OR (status='approval' AND ?=1)) ORDER BY updated DESC,rowid DESC",
      )
      .all(team.id, user, Number(canPublish(me.role)))
    for (const row of tasks) {
      const j = parse<WorkItem>(row)
      const readable = jobSourcesVisible(team, j)
      if (j.owner === user && visible.has(j.session)) {
        const summary = meta(j, visible.get(j.session)!.title)
        if (readable) summary.actions = actions(j.progress)
        else {
          // Model follow-up questions and review notes can quote a withdrawn source.
          summary.withheld = true
          summary.error = withheldReason
          summary.reason = undefined
          summary.operationName = undefined
        }
        jobs.push(summary)
      }
      if (canPublish(me.role) && j.status === 'approval') {
        if (!readable || !canReview(team, me.id, j.origins || [])) continue
        const steps = actions(j.progress, true)
        approvals.push({
          ...meta(j, j.name + (steps?.length ? ' · 操作审批' : ' · 运行申请')),
          actions: steps,
        })
      }
    }
    const session = x.session ? text(x.session) : ''
    const items =
      session && visible.has(session)
        ? this.items(session).map((j) => {
            const { progress, environments: _, ...visible } = j
            if (jobSourcesVisible(team, j))
              return { ...visible, ...publicProgress(progress, j.status === 'done') }
            return {
              ...visible,
              withheld: true,
              text: '',
              files: [],
              operation: undefined,
              answer: '',
              origins: undefined,
              sources: [],
              evidence: [],
              collaborators: [],
              history: [],
              reason: undefined,
              operationName: undefined,
              error: withheldReason,
            }
          })
        : []
    if (items.length) {
      const rating = this.store.db.prepare(
        "SELECT json_extract(body,'$.rating') AS rating FROM runs WHERE team=? AND id=? AND json_extract(body,'$.user')=?",
      )
      for (const item of items)
        if (item.runId) item.rating = rating.get(team.id, item.runId, user)?.rating as WorkItem['rating']
    }
    // The browser may keep unchanged answers and extracted files between polls.
    // Only send identifiers after rechecking the conversation owner's access.
    const known = x.known
    if (known && typeof known === 'object' && !Array.isArray(known)) {
      const order = items.map((j) => j.id)
      return {
        conversations,
        jobs,
        approvals,
        order,
        items: items.filter((j) => !Object.hasOwn(known, j.id) || known[j.id] !== itemRevision(j)),
      }
    }
    return { conversations, jobs, approvals, items }
  }
  private save(item: WorkItem, event?: string, runId?: string, fresh = false): void {
    // Keep the job, conversation and staff timeline at the same durable revision.
    if (item.assignment && !this.store.db.isTransaction)
      return this.store.atomic(() => this.save(item, event, runId, fresh))
    if (!pendingJob(item.status)) {
      this.logins.delete(item.id)
      this.peers.delete(item.id)
    }
    item.updated = Math.max(Date.now(), item.updated + 1)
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
    if (latest) this.setSession(c, s.scope)
    if (latest && item.assignment && !fresh && item.status !== 'cancelled' && event) this.staff.changed(item)
  }
  private checkPendingLimit(user: string) {
    const count = Number(
      this.store.db
        .prepare(
          "SELECT count(*) AS n FROM jobs WHERE user=? AND status IN ('scheduled','approval','running','queued')",
        )
        .get(user)?.n,
    )
    check(count < 50, '当前已有 50 项未完成任务，请先处理', 429)
  }
  start(user: string, x: Action, messageId?: string, login?: string, peer?: Grant) {
    return this.store.atomic(() => this.enqueue(user, x, messageId, login, peer))
  }
  private enqueue(
    user: string,
    x: Action,
    messageId?: string,
    login?: string,
    peer?: Grant,
    assignment?: Assignment,
  ) {
    const team = text(x.team),
      agent = text(x.agent),
      v = number(x.v, 1000000)
    const content = text(x.text, 5000)
    const now = Date.now()
    if (peer) {
      allow(messageId)
      peer.valid()
    }
    const messageKey = messageId || (x.nonce ? text(x.nonce, 128) : undefined)
    if (messageKey) {
      const existing = this.store.db
        .prepare(
          "SELECT body FROM jobs WHERE user=? AND team=? AND json_extract(body,'$.messageId')=? AND json_extract(body,'$.via')=? AND coalesce(json_extract(body,'$.caller'),'')=?",
        )
        .get(user, team, messageKey, messageId ? 'a2a' : 'web', peer?.caller || '')
      if (existing) {
        const prev = parse<WorkItem>(existing)
        allow(prev.agent === agent && prev.text === content)
        this.read(user, team, prev.id)
        return { id: prev.id, session: prev.session }
      }
    }
    const files = cleanFiles(x.files)
    let operation: ChatRequest['operation']
    if (x.operation) {
      check(
        x.confirmed === true &&
          x.operation.args &&
          typeof x.operation.args === 'object' &&
          !Array.isArray(x.operation.args) &&
          JSON.stringify(x.operation.args).length <= 12000,
        '请核对并确认 MCP 操作及参数',
      )
      operation = {
        service: text(x.operation.service),
        cap: text(x.operation.cap, 300),
        args: x.operation.args,
      }
    }
    const r = this.runtime.resolve(user, {
      team,
      id: agent,
      mode: 'live',
      rev: v,
      text: content,
      operation,
    })
    allow(Boolean(r.me.digital) === Boolean(assignment), '数字员工只能从已授权的工作事项执行')
    const cap = r.deps.bindings
      .find((b) => b.service.id === operation?.service)
      ?.caps.find((c) => c.id === operation?.cap)
    if (operation) validateOperation(required(cap), operation.args)
    const due = x.due ? number(x.due, now + 365 * 86400000, now - 60000) : now
    const needsApproval = !!(r.needsApproval || x.approval)
    const reason = needsApproval ? text(x.reason || '请求运行 ' + r.config.name, 240) : undefined
    const status = needsApproval ? 'approval' : due > now ? 'scheduled' : 'queued'
    const session = x.session ? text(x.session) : uid()
    this.checkPendingLimit(user)
    if (x.session) {
      const s = this.session(session)
      allow(
        this.canRead(r.team, r.me, s.value) && s.scope === r.scope && s.value.agent === agent,
        '权限、版本或资料已变更，请新建对话',
      )
      const prev = this.items(session).at(-1)
      allow(prev?.via === (messageId ? 'a2a' : 'web') && prev.caller === peer?.caller, '请在原渠道继续对话')
      check(!pendingJob(s.value.status) && s.value.status !== 'paused', '请等待本轮任务完成或先取消')
      check(s.value.count < 100, '每个对话最多 100 轮，请新建对话')
    } else {
      const conversation: StoredConversation = {
        id: session,
        team,
        owner: user,
        access: stamp(r.me),
        agent,
        name: r.config.name,
        icon: r.config.icon,
        v,
        created: now,
        updated: now,
        title: content.replace(/\s+/g, ' ').slice(0, 38),
        pinned: false,
        count: 0,
        status,
        current: true,
      }
      this.setSession(conversation, r.scope)
    }
    const item: WorkItem = {
      id: uid(),
      team,
      owner: user,
      by: r.me.name,
      agent,
      name: r.config.name,
      icon: r.config.icon,
      v,
      session,
      created: now,
      updated: now,
      due,
      status,
      attempt: 1,
      text: content,
      files,
      operation,
      operationName: cap?.name,
      answer: '',
      origins: [],
      environments: environmentsOf(r.team),
      progress: { steps: [] },
      history: [],
      sources: [],
      skills: [],
      needsApproval,
      requiredApproval: r.needsApproval,
      reason,
      via: assignment ? 'staff' : messageId ? 'a2a' : 'web',
      assignment,
      messageId: messageKey,
      caller: peer?.caller,
    }
    this.save(
      item,
      status === 'approval' ? '已提交审批' : status === 'scheduled' ? '定时任务已创建' : '已加入运行队列',
      undefined,
      true,
    )
    if (needsApproval)
      this.store.audit(team, {
        at: now,
        by: r.me.name,
        action: '提交任务审批',
        target: item.name,
        detail: item.id,
      })
    if (login) this.logins.set(item.id, login)
    if (peer) this.peers.set(item.id, peer)
    return { id: item.id, session }
  }
  update(user: string, x: Action, login?: string) {
    return this.store.atomic(() => {
      const { team, me } = this.store.space(user, x.team)
      if (['rename', 'pin', 'delete'].includes(x.op)) {
        const s = this.session(x.session)
        allow(s.value.team === team.id && s.value.owner === user)
        if (x.op === 'delete') {
          check(!this.items(x.session).some((j) => pendingJob(j.status)), '请先取消未完成的任务')
          this.store.db.prepare('DELETE FROM jobs WHERE session=?').run(x.session)
          this.store.db.prepare('DELETE FROM conversations WHERE id=?').run(x.session)
          return
        }
        allow(this.canRead(team, me, s.value))
        if (x.op === 'rename') s.value.title = text(x.title, 64)
        if (x.op === 'pin') s.value.pinned = !s.value.pinned
        this.setSession(s.value, s.scope)
        return
      }
      const item = this.record(x.id)
      allow(item.team === team.id)
      const now = Date.now()
      if (['approve', 'reject'].includes(x.op)) {
        allow(permitted(me, team.id, 'job', 'approve', true, item.team))
        check(item.status === 'approval', '该审批已处理', 409)
        const waiting = item.progress?.steps.find((s) => s.status === 'review')
        check(
          !['args', 'operation', 'files', 'text'].some((k) => Object.hasOwn(x, k)),
          '审批不可更改操作内容，请驳回后重新申请',
          409,
        )
        if (waiting) {
          allow(user !== item.owner && user !== item.assignment?.by, '该操作需要另一位发布人或管理员审批')
          allow(
            jobSourcesVisible(team, item, user) && canReview(team, user, item.origins || []),
            '无权审核本次操作的依据',
          )
          check(
            x.proof === waiting.proof && waiting.proof === proof(item.id, waiting),
            '审批内容已变更，请刷新后重试',
            409,
          )
        }
        if (item.operation && !waiting) {
          allow(user !== item.owner && user !== item.assignment?.by, '该操作需要另一位发布人或管理员审批')
          const inspection = this.inspect(user, x)
          check(x.proof && x.proof === inspection.proof, '请重新查看并确认本次操作参数', 409)
          if (x.op === 'approve') item.approvalSeal = { by: me.id, at: now, proof: inspection.proof! }
        }
        if (x.op === 'approve') {
          const r = this.savedScope(item)
          if (waiting) {
            waiting.status = 'ready'
            waiting.approvedBy = me.id
            waiting.approvedAt = waiting.updated = now
            item.attempt++
          }
          if (item.assignment || r.needsApproval || team.requireReview)
            allow(user !== item.owner && user !== item.assignment?.by, '该操作需要另一位发布人或管理员审批')
          item.status = item.due > now ? 'scheduled' : 'queued'
          item.approvedBy = me.id
          this.save(item, me.name + ' 已批准运行')
        } else {
          if (waiting) {
            waiting.status = 'declined'
            waiting.updated = now
            this.stopChildren(item)
          }
          item.status = 'rejected'
          item.error = text(x.reason, 240)
          this.save(item, me.name + ' 已驳回')
        }
        this.store.audit(team.id, {
          at: now,
          by: me.name,
          action: x.op === 'approve' ? '批准执行' : '驳回执行',
          target: item.name,
          detail: waiting
            ? [item.id, waiting.id, waiting.proof].join(' · ')
            : item.operation
              ? [item.id, x.proof].join(' · ')
              : item.id,
        })
        return
      }
      if (item.assignment) {
        allow(['pause', 'resume', 'cancelChild', 'verifyCancel'].includes(x.op))
        const { c } = this.staff.read(team, me, { op: 'read', staff: item.owner, id: item.assignment.caseId })
        allow(
          ((c.status === 'working' && c.job === item.id) || x.op === 'verifyCancel') &&
            jobSourcesVisible(team, item, me.id),
          '此事项已不可办理',
        )
      } else {
        allow(item.owner === user)
        allow(this.canRead(team, me, this.session(item.session).value), '此任务已不可访问')
      }
      if (x.op === 'verifyCancel') {
        this.viewJob(user, x)
        const target = required(
          item.progress?.steps.find((s) => s.kind === 'agent' && s.id === x.task && s.status === 'pending'),
        )
        check(!this.active.has(item.id) && target.remoteId, '正在回收或没有远端编号，请稍后核对')
        this.stopChildren(item, target.id)
        this.save(item, '重新核对远端取消状态')
        return
      }
      if (x.op === 'cancelChild') {
        const child = required(item.progress?.steps.find((s) => s.id === x.task && s.kind === 'agent'))
        if (item.status === 'paused') {
          check(
            !this.active.has(item.id) && ['running', 'input'].includes(child.status),
            '正在回收或已结束，请刷新状态',
          )
          this.stopChildren(item, child.automatic ? child.id : undefined)
          if (!child.automatic) {
            item.status = 'error'
            item.error = '必经协作已中止，未继续执行后续步骤'
          } else {
            item.pauseReason = 'manual'
            item.error = '已停止这项协作，确认取消后可继续办理'
          }
          this.save(item, item.error)
        } else {
          check(item.status === 'running' && child.status === 'running', '子任务已结束或正在暂停')
          this.runtime.cancelChild(child.id)
        }
        this.store.audit(team.id, {
          at: now,
          by: me.name,
          action: '取消子任务',
          target: item.name,
          detail: child.id,
        })
        return
      }
      if (x.op === 'pause') {
        check(
          item.status === 'running' && !item.operation && !unsafeRetry(item.progress),
          '当前不便暂停，请等待操作回执',
        )
        check(
          !item.progress?.steps.some((s) => s.kind === 'agent' && s.status === 'running' && s.remoteId),
          '外部协作中，请等待结果或取消',
        )
        item.status = 'paused'
        item.pauseReason = 'manual'
        item.error = '已暂停，继续时将重新核对权限和已完成步骤'
        this.active.get(item.id)?.abort()
        this.save(item, me.name + ' 已暂停')
        return
      }
      if (x.op === 'cancel') {
        check(pendingJob(item.status) || item.status === 'paused', '任务已结束')
        this.stopChildren(item)
        item.status = 'cancelled'
        item.error =
          item.operation && this.active.has(item.id) ? '已停止，外部操作可能已生效，请核实。' : '已取消'
        this.active.get(item.id)?.abort()
        this.save(item, '用户已取消')
        return
      }
      if (x.op === 'reschedule') {
        check(
          ['approval', 'scheduled', 'queued'].includes(item.status) && !item.progress?.steps.length,
          '任务已开始',
        )
        this.savedScope(item)
        item.due = number(x.due, now + 365 * 86400000, now)
        item.approvedBy = undefined
        item.approvalSeal = undefined
        item.status = item.needsApproval ? 'approval' : 'scheduled'
        this.save(item, item.needsApproval ? '已修改执行时间，等待重新审批' : '已更改执行时间')
        return
      }
      check(
        ['retry', 'resume'].includes(x.op) &&
          ['error', 'cancelled', 'paused', 'rejected'].includes(item.status),
        '当前状态不可重试',
      )
      check(!this.active.has(item.id), '原请求尚未完全停止，请稍后再试')
      check(!item.operation, '为防止重复操作，请核对原执行结果后重新发起并确认')
      check(this.items(item.session).at(-1)?.id === item.id, '已有新消息，请在对话末尾再次提问')
      this.checkPendingLimit(item.owner)
      this.savedScope(item)
      check(!unsafeRetry(item.progress), '该操作需人工核对，不能自动重试。请核对后重新发起')
      const pending = item.progress?.steps.find((s) => s.status === 'input')
      if (pending?.kind === 'input' || x.feedback) {
        const feedback = text(x.feedback, 1600)
        const progress = (item.progress ??= { steps: [] })
        ;(progress.feedback ??= []).push(feedback)
      }
      if (pending) {
        pending.status = 'ready'
        pending.updated = now
      }
      const continuing = item.status === 'paused'
      item.status = item.needsApproval && (!continuing || !item.approvedBy) ? 'approval' : 'queued'
      if (login && (!item.assignment || item.assignment.lane === 'personal')) this.logins.set(item.id, login)
      item.attempt++
      if (item.status === 'approval') item.approvedBy = undefined
      item.answer = ''
      item.error = undefined
      item.ms = undefined
      item.tokens = undefined
      item.runId = undefined
      item.sources = []
      item.skills = []
      item.evidence = undefined
      item.collaborators = undefined
      item.due = now
      this.save(item, '第 ' + item.attempt + ' 次提交')
    })
  }
  // Do not leave revoked or stale future tasks waiting for approval indefinitely.
  private invalidate() {
    if (this.store.revision === this.seenRevision) {
      for (const [id, grant] of this.peers) {
        try {
          grant.valid()
        } catch {
          const item = this.record(id)
          if (item.status !== 'running') {
            item.status = 'error'
            item.error = '协作授权已失效，请由调用方重新提交'
            this.save(item, item.error)
            if (this.store.control) void this.store.control.flush().catch(() => {})
          }
        }
      }
      return
    }
    const tasks = this.store.db
      .prepare("SELECT body FROM jobs WHERE status IN ('scheduled','approval','queued')")
      .all()
    for (const row of tasks) {
      const j = parse<WorkItem>(row)
      try {
        const r = this.savedScope(j)
        if (j.status !== 'approval') this.authorized(j, r.team, r.needsApproval)
      } catch (e) {
        if (!(e instanceof AppError)) throw e
        j.status = 'error'
        j.error = j.progress?.steps.length
          ? '权限、版本或服务已变更，后续步骤已停止。请核对已完成的操作后重新发起。'
          : '权限、版本或服务已变更，任务未执行。请重新确认后发起。'
        this.save(j, j.error)
      }
    }
    this.seenRevision = this.store.revision
  }
  private authorized(item: WorkItem, team: Space, required: boolean) {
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
            canReview(team, seal.by, item.origins || []) &&
            Date.now() < seal.at + 86400000,
          '原操作审批已过期或失效，请重新提交',
        )
      }
      allow(
        team.members.some((m) => m.id === item.approvedBy && canPublish(m.role)),
        '审批人权限已变更',
      )
    }
  }
  pump() {
    if (this.closing || (this.store.control && !this.store.control.info().online)) return
    const changed = this.store.revision !== this.seenRevision
    const staffChanged = this.staff.tick()
    this.invalidate()
    if ((changed || staffChanged) && this.store.control) void this.store.control.flush().catch(() => {})
    const rows = this.store.db
      .prepare(
        "SELECT body FROM jobs WHERE status IN ('scheduled','queued') AND due<=? ORDER BY due,rowid LIMIT 80",
      )
      .all(Date.now())
    for (const row of rows) {
      if (this.active.size >= 10) break
      const item = parse<WorkItem>(row)
      if (this.dispatcher) {
        if (!this.runtime.busy(item.owner, item.team)) this.dispatcher.offer(item.id, item.attempt)
      } else this.take(item)
    }
  }
  private take(item: WorkItem) {
    if (
      this.closing ||
      this.active.size >= 10 ||
      this.active.has(item.id) ||
      !this.runtime.canStart(item.owner, request(item))
    )
      return
    const ctl = new AbortController()
    this.active.set(item.id, ctl)
    const task = this.execute(item, ctl)
      .finally(async () => {
        if (this.store.control) await this.store.control.flush()
      })
      .catch(() => {
        console.error('任务状态写入失败，请检查数据库与磁盘空间')
      })
      .finally(() => {
        this.active.delete(item.id)
        this.inFlight.delete(task)
      })
    this.inFlight.add(task)
    return task
  }
  private async execute(item: WorkItem, ctl: AbortController) {
    try {
      const resolved = this.savedScope(item)
      this.authorized(item, resolved.team, resolved.needsApproval)
      const history: Turn[] = []
      const staff = item.assignment ? this.staff.context(item) : undefined
      item.origins = mergeOrigins(item.origins, staff?.origins)
      for (const prev of this.items(item.session)
        .filter((j) => j.status === 'done')
        .slice(-6)) {
        if (!jobSourcesVisible(resolved.team, prev)) continue
        item.origins = mergeOrigins(item.origins, prev.origins)
        history.push({ role: 'user', text: prev.text }, { role: 'assistant', text: prev.answer })
      }
      while (history.length && history.reduce((n, t) => n + t.text.length, 0) > 5500) history.splice(0, 2)
      item.status = 'running'
      item.pauseReason = undefined
      this.save(item, '开始运行')
      const progress = (item.progress ??= { steps: [] })
      let hold = '',
        flush = 0,
        completed = false
      await this.runtime.run(
        item.owner,
        request(item),
        ctl.signal,
        (e) => {
          if (ctl.signal.aborted) return
          if (e.type === 'start') {
            item.runId = String(e.id)
            this.save(item, '已创建运行记录', item.runId)
          }
          if (e.type === 'queued') this.save(item, '等待本机模型，前面还有 ' + String(e.ahead) + ' 个请求')
          if (e.type === 'delegate') this.save(item, '委派给 ' + String(e.name), String(e.id))
          if (e.type === 'context') {
            item.sources = e.sources as string[]
            item.origins = mergeOrigins(item.origins, e.origins as WorkItem['origins'])
            item.evidence = e.evidence as ResourceFile[]
            item.collaborators = e.collaborators as ResourceFile[]
            item.skills = e.skills as string[]
            this.save(item, '已加载本轮上下文')
          }
          if (e.type === 'text') {
            item.answer += String(e.text)
            if (Date.now() - flush > 180) {
              this.save(item)
              flush = Date.now()
            }
          }
          if (e.type === 'hold') hold = String(e.reason)
          if (e.type === 'error') item.error = String(e.message)
          if (e.type === 'done') {
            item.answer = String(e.text)
            item.ms = Number(e.ms)
            item.tokens = Number(e.tokens)
            completed = true
          }
        },
        () => {
          this.checkPeer(item)
          allow(
            jobSourcesVisible(this.store.space(item.owner, item.team).team, item),
            '任务关联资料的访问权限已发生变化',
          )
          if (item.assignment) this.staff.context(item)
          if (item.needsApproval)
            this.authorized(item, this.store.space(item.owner, item.team).team, resolved.needsApproval)
        },
        {
          staff,
          origins: item.origins,
          environments: item.environments,
          journal: {
            progress,
            save: async (label, origins) => {
              if (ctl.signal.aborted) {
                const saved = this.record(item.id)
                if (['cancelled', 'paused'].includes(saved.status)) {
                  // Never overwrite a concurrent stop. Only merge final receipts.
                  for (const s of saved.progress?.steps || []) {
                    const receipt = progress.steps.find((p) => p.id === s.id)
                    if (
                      receipt &&
                      ['pending', 'cancelled', 'uncertain', 'done'].includes(receipt.status) &&
                      ['running', 'pending', 'cancelled', 'uncertain'].includes(s.status)
                    ) {
                      Object.assign(s, receipt)
                    }
                  }
                  saved.origins = mergeOrigins(saved.origins, origins)
                  this.save(saved)
                }
                return
              }
              item.origins = mergeOrigins(item.origins, origins)
              this.save(item, label)
              if (this.store.control) await this.store.control.flush()
            },
          },
          login: this.logins.get(item.id),
          remote: this.peers.get(item.id)?.context,
          history,
          files: item.files,
          job: item.id,
          approval: !!item.approvedBy,
        },
      )
      ctl.signal.throwIfAborted()
      if (hold) {
        this.savedScope(item)
        const waiting = required(
          progress.steps.find((s) => s.status === (hold === 'review' ? 'review' : 'input')),
        )
        if (hold === 'review') {
          item.status = 'approval'
          item.needsApproval = true
          item.requiredApproval = true
          item.approvedBy = undefined
          item.reason =
            waiting.kind === 'review'
              ? '请根据协作意见决定是否继续办理。'
              : '请核对目标和具体参数，批准后只执行本次申请'
          this.store.audit(item.team, {
            at: Date.now(),
            by: item.by,
            action: '请求操作审批',
            target: item.name,
            detail: waiting.id,
          })
        } else {
          item.status = 'paused'
          item.pauseReason = 'input'
          item.error = waiting.detail || '请补充信息'
        }
        this.save(item, hold === 'review' ? '工作区已释放，等待操作审批' : '工作区已释放，等待补充')
        return
      }
      check(completed, item.error || '任务没有完成')
      if (item.assignment) this.staff.context(item)
      item.status = 'done'
      this.save(item, '已完成')
    } catch (error) {
      if (ctl.signal.aborted) {
        if (this.closing && this.record(item.id).status === 'running') {
          item.status = 'paused'
          item.error = '服务停止，任务已暂停'
          this.save(item, item.error)
        }
        return
      }
      item.status = 'error'
      item.error = error instanceof AppError ? error.message : '任务运行失败，请稍后重试'
      this.save(item, '未完成 · ' + item.error)
    }
  }
}
