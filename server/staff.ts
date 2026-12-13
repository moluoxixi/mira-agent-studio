import { randomBytes, timingSafeEqual } from 'node:crypto'
import { sourcesAvailable, mergeOrigins } from './library-access.ts'
import { type Action, type Space, type Member } from '../shared/types.ts'
import { type WorkItem, pendingJob, jobLabel } from '../shared/web.ts'
import {
  finalCase,
  type Assignment,
  type Employee,
  type StaffPlan,
  type StaffMemory,
  employeeLabels,
  repeatLabels,
} from '../shared/staff.ts'
import { allow, check, AppError, required, number, text, uid, fingerprint, digest } from './core.ts'
import type { Runtime } from './runtime.ts'
import { StaffData, nextShift, day, type CaseFile, type StoredPlan } from './staff-data.ts'
import {
  capability,
  current,
  laneFor,
  manages,
  person,
  permitTool,
  privateScope,
  saveProfile,
  staffOf,
  version,
} from './staff-policy.ts'

type Hooks = {
  enqueue: (user: string, action: Action, assignment: Assignment, login?: string) => WorkItem
  cancel: (item: WorkItem) => void
}
function useMemory(x: Action) {
  check(x.useMemory === undefined || typeof x.useMemory === 'boolean', '请选择是否参考长期记忆')
  return x.useMemory !== false
}
function recall(all: StaffMemory[], message: string) {
  const keys = new Set(
    message
      .toLowerCase()
      .match(/[a-z0-9]{2,}/g)
      ?.filter(Boolean),
  )
  for (let i = 1; i < message.length; i++) {
    const word = message.slice(i - 1, i + 1)
    if (/^[\u4e00-\u9fff]{2}$/.test(word)) keys.add(word)
  }
  const rank = (m: StaffMemory) =>
    [...keys].reduce((n, t) => n + Number(m.text.toLowerCase().includes(t)), m.pinned ? 10000 : 0)
  return all
    .map((m) => ({ m, n: rank(m) }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 5)
    .map(({ m }) => ({ id: m.id, rev: m.rev }))
}

export class Staff extends StaffData {
  runtime: Runtime
  private hooks: Hooks
  private nextExpiry = 0
  constructor(runtime: Runtime, hooks: Hooks) {
    super(runtime.store)
    this.runtime = runtime
    this.hooks = hooks
  }
  // Only the server creates assignments. Every worker entry and every runtime check
  // must still be able to reconstruct the same principal and private memory scope.
  context(j: WorkItem) {
    const a = required(j.assignment)
    const { team, me } = this.store.space(j.owner, j.team)
    const e = staffOf(team, j.owner)
    const actor = person(team, a.by)
    const c = this.caseFile(team.id, a.caseId)
    allow(
      me.digital &&
        c.staff === e.id &&
        c.lane === a.lane &&
        c.status === 'working' &&
        c.job === j.id &&
        a.rev === e.rev &&
        a.access === privateScope(actor) &&
        c.scope === laneFor(actor, e, a.lane),
      '岗位、委托或事项已变化，请重新确认',
    )
    if (c.event && a.eventEpoch) {
      const rule = this.plans(team.id, e.id).find((p) => p.id === c.plan)
      allow(
        rule?.active &&
          rule.repeat === 'event' &&
          rule.epoch === a.eventEpoch &&
          actor.role === 'owner' &&
          actor.id === rule.by,
        '业务事件来源已停用或规则已变更',
      )
    }
    const pin = capability(team, e, actor, j.agent, a.lane, this.store.providers(team.id))
    allow(pin.v === j.v)
    permitTool(e, j.operation)
    const delegated = a.lane === 'personal' ? actor.id : undefined
    if (delegated)
      this.runtime.resolve(delegated, {
        id: j.agent,
        team: j.team,
        rev: j.v,
        mode: 'live',
        text: j.text,
        operation: j.operation,
      })
    const memories = a.memories.length ? this.memories(team.id, e.id, c.scope) : []
    const facts = a.memories.map(
      (p) =>
        required(
          memories.find((m) => m.id === p.id && m.rev === p.rev),
          '记忆有变化，请重新确认本次任务',
        ).text,
    )
    const origins = mergeOrigins(
      ...memories.filter((m) => a.memories.some((p) => p.id === m.id)).map((m) => m.origins),
      a.previous ? this.job(c, a.previous).origins : undefined,
    )
    allow(sourcesAvailable(team, origins, delegated ? [e.id, delegated] : [e.id]), '引用的资料已撤权')
    const previous = a.previous ? this.previous(c, e, j.agent, a.previous) : undefined
    return {
      delegated,
      origins,
      caseId: c.id,
      by: a.by,
      notes: {
        name: e.name,
        department: e.department,
        title: e.title,
        duties: e.duties,
        subject: c.title,
        facts,
        previous,
      },
    }
  }
  private audit(team: string, by: string, action: string, e: Employee, id = '') {
    this.store.audit(team, {
      at: Date.now(),
      by,
      action,
      target: e.name,
      detail: [e.code, id].filter(Boolean).join(' · '),
    })
  }
  private newFile(team: Space, e: Employee, me: Member, x: Action): CaseFile {
    const now = Date.now()
    const scope = laneFor(me, e, x.lane)
    const nonce = text(x.nonce, 120)
    const deadline = number(x.deadline, now + 366 * day, now + 1000)
    const c: CaseFile = {
      id: uid(),
      team: team.id,
      staff: e.id,
      nonce,
      scope,
      lane: x.lane,
      agent: '',
      title: text(x.title, 80),
      instruction: text(x.text, 5000),
      status: 'review',
      events: [],
      created: now,
      updated: now,
      deadline,
      rev: 0,
    }
    return c
  }
  private execute(
    team: Space,
    me: Member,
    e: Employee,
    c: CaseFile,
    x: Action,
    login?: string,
    eventEpoch?: string,
  ) {
    const agent = text(x.agent)
    const pin = capability(team, e, me, agent, c.lane, this.store.providers(team.id))
    const content = text(x.text, 5000)
    if (x.due) check(x.due < c.deadline, '开始执行时间必须早于截止时间')
    permitTool(e, x.operation)
    if (c.lane === 'personal')
      this.runtime.resolve(me.id, {
        id: agent,
        team: team.id,
        rev: pin.v,
        mode: 'live',
        text: content,
        operation: x.operation,
      })
    if (x.previous) {
      check(x.op === 'run' && c.job === x.previous, '仅可引用当前事项刚完成的上一轮结果')
      this.previous(c, e, agent, x.previous)
    }
    const remember = useMemory(x)
    const assignment: Assignment = {
      caseId: c.id,
      eventEpoch,
      lane: c.lane,
      by: me.id,
      access: privateScope(me),
      rev: e.rev,
      previous: x.previous || undefined,
      useMemory: remember,
      memories: remember
        ? recall(
            this.memories(team.id, e.id, c.scope).filter(
              (m) =>
                !m.origins ||
                sourcesAvailable(team, m.origins, c.lane === 'personal' ? [e.id, me.id] : [e.id]),
            ),
            c.title + ' ' + content,
          )
        : [],
    }
    const j = this.hooks.enqueue(
      e.id,
      {
        op: 'send',
        team: team.id,
        agent,
        v: pin.v,
        text: content,
        files: x.files,
        operation: x.operation,
        confirmed: x.confirmed,
        due: x.due,
        approval: x.approval === true,
        reason: x.reason || e.name + ' · ' + (c.lane === 'post' ? '岗位工作' : '个人委托'),
      },
      assignment,
      c.lane === 'personal' ? login : undefined,
    )
    c.status = 'working'
    c.job = j.id
    c.agent = agent
    c.jobStatus = j.status
    delete c.takenBy
    delete c.remindAt
    this.log(c, me.name, jobLabel[j.status] + ' · ' + j.name, c.events.length ? content : undefined, j.id)
    this.audit(team.id, me.name, '交办数字员工任务', e, c.id)
  }
  private dispatch(
    team: Space,
    me: Member,
    e: Employee,
    x: Action,
    login?: string,
    plan?: string,
    event?: CaseFile['event'],
    epoch?: string,
  ) {
    const scope = laneFor(me, e, x.lane)
    const found = this.db
      .prepare('SELECT id FROM staffCases WHERE team=? AND employee=? AND lane=? AND nonce=?')
      .get(team.id, e.id, scope, text(x.nonce, 120))
    const hash = fingerprint([
      me.id,
      x.title,
      x.text,
      x.agent,
      x.operation,
      x.files,
      x.deadline,
      x.due,
      x.approval,
      x.confirmed,
      x.reason,
      useMemory(x),
    ])
    if (found) {
      const old = this.caseFile(team.id, String(found.id))
      check(old.requestHash === hash, '此请求已受理，不能更改后重复提交', 409)
      return old.id
    }
    const c = this.newFile(team, e, me, x)
    c.plan = plan
    c.event = event
    c.requestHash = hash
    this.execute(team, me, e, c, x, login, epoch)
    return c.id
  }
  private stop(c: CaseFile) {
    if (c.job && c.status === 'working') {
      const j = this.job(c, c.job)
      if (pendingJob(j.status) || j.status === 'paused') {
        this.hooks.cancel(j)
        c.jobStatus = 'cancelled'
      }
    }
    delete c.remindAt
  }
  private suspend(team: Space, e: Employee, by: string, note: string, all: boolean) {
    for (const p of this.plans(team.id, e.id)) {
      if (!p.active) continue
      p.active = false
      p.error = note
      p.rev++
      this.savePlan(team.id, e.id, p)
    }
    for (const c of this.open(team.id, e.id)) {
      if (!all && c.status !== 'working') continue
      this.stop(c)
      if (c.child && !c.accepted) this.withdraw(c, by)
      if (c.status === 'offered') {
        c.status = 'cancelled'
        c.ended = Date.now()
        this.receipt(c, by, '对方岗位已停用，未接单')
      } else {
        c.status = 'human'
        c.takenBy = c.lane === 'post' ? e.manager : undefined
      }
      this.log(c, by, note, c.lane === 'post' ? '已转人工，请核对已执行的操作。' : '请本人核对已执行的操作。')
    }
  }
  private status(team: Space, me: Member, e: Employee, x: Action) {
    allow(me.role === 'owner')
    version(e.rev, x)
    check(
      e.status !== 'retired' && ['active', 'paused', 'retired'].includes(x.status) && e.status !== x.status,
      '岗位状态已变化',
    )
    if (x.status === 'active') {
      check(!e.until || e.until > Date.now(), '请先更新授权期限')
      check(e.agents.length, '请先分配至少一个已发布的 Agent')
      e.status = 'active'
      e.activated = true
      for (const a of e.agents) capability(team, e, me, a.id, 'post', this.store.providers(team.id))
    } else e.status = x.status
    if (e.status !== 'active') e.sealedThrough = e.rev
    const msg = '数字员工' + employeeLabels[e.status]
    e.rev++
    required(team.members.find((m) => m.id === e.id && m.digital)).access = uid()
    this.suspend(team, e, me.name, msg, e.status !== 'active')
    this.store.write(team)
    this.audit(team.id, me.name, msg, e)
    this.nextExpiry = 0
  }
  private plan(team: Space, me: Member, e: Employee, x: Action) {
    allow(manages(me, e))
    const plans = this.plans(team.id, e.id)
    const prev = x.id ? required(plans.find((p) => p.id === x.id)) : undefined
    if (prev) version(prev.rev, x)
    const event = x.repeat === 'event'
    if (prev?.repeat === 'event' || event) allow(me.role === 'owner', '业务事件只能由管理员配置')
    if (x.op === 'removePlan') {
      const p = required(prev)
      this.db.prepare('DELETE FROM staffPlans WHERE id=?').run(p.id)
      this.audit(team.id, me.name, '删除工作计划', e, p.id)
      return p.id
    }
    if (x.op === 'pausePlan') {
      const p = required(prev)
      p.active = false
      p.rev++
      this.savePlan(team.id, e.id, p)
      this.audit(team.id, me.name, '暂停工作计划', e, p.id)
      return p.id
    }
    allow(e.status === 'active' && current(e), '上岗后才能启用周期计划')
    check(plans.length < 24 || prev, '单个员工最多保留 24 个计划')
    check(typeof x.repeat === 'string' && Object.hasOwn(repeatLabels, x.repeat))
    const time = event ? '00:00' : text(x.time, 5)
    check(/^([01]\d|2[0-3]):[0-5]\d$/.test(time), '请指定有效的北京时间')
    const agent = text(x.agent)
    capability(team, e, me, agent, 'post', this.store.providers(team.id))
    const p: StoredPlan = {
      id: prev?.id || uid(),
      by: me.id,
      access: privateScope(me),
      title: text(x.title, 80),
      instruction: text(x.text, event ? 4600 : 5000),
      source: event ? text(x.source, 60) : undefined,
      agent,
      repeat: x.repeat as StaffPlan['repeat'],
      useMemory: useMemory(x),
      time,
      day: number(x.day ?? 1, 6, 0),
      hours: number(x.hours, 24 * 31),
      next: 0,
      active: true,
      last: prev?.last,
      rev: (prev?.rev || 0) + 1,
    }
    if (!event) p.next = nextShift(p, Date.now())
    else {
      const token = randomBytes(32).toString('base64url')
      p.eventKey = digest(token)
      p.epoch = uid()
      this.savePlan(team.id, e.id, p)
      this.audit(team.id, me.name, prev ? '更新业务事件并轮换凭据' : '授权业务事件', e, p.id)
      return { id: p.id, token, path: '/api/events/' + [team.id, e.id, p.id].join('/') }
    }
    this.savePlan(team.id, e.id, p)
    this.audit(team.id, me.name, prev ? '更新工作计划' : '创建工作计划', e, p.id)
    return p.id
  }

  // One unguessable credential per rule. The sender provides a reference, never
  // a prompt, target, operation, role or callback URL. A receipt conveys no result data.
  event(teamId: string, employeeId: string, ruleId: string, auth: string, input: Record<string, unknown>) {
    const match = /^Bearer ([\w-]{43})$/.exec(auth)
    allow(match, '事件凭据无效')
    return this.store.atomic(() => {
      const p = this.plans(teamId, employeeId).find((p) => p.id === ruleId)
      allow(
        p?.eventKey &&
          p.epoch &&
          p.repeat === 'event' &&
          p.active &&
          timingSafeEqual(Buffer.from(p.eventKey), Buffer.from(digest(match[1]))),
        '事件凭据无效或已停用',
      )
      const { team, me } = this.store.space(p.by, teamId)
      const e = staffOf(team, employeeId)
      allow(
        me.role === 'owner' && p.access === privateScope(me) && e.status === 'active' && current(e),
        '请重新确认事件规则和岗位授权',
      )
      const identifier = (value: unknown) => {
        const result = text(value, 96)
        check(
          /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(result),
          '事件编号和业务单号仅支持字母、数字、点、横线和下划线',
        )
        return result
      }
      check(Object.keys(input).length === 2, '仅接受事件编号和业务单号')
      const id = identifier(input.eventId),
        reference = identifier(input.reference)
      const nonce = 'event-' + fingerprint([p.id, id])
      const found = this.db
        .prepare("SELECT id FROM staffCases WHERE team=? AND employee=? AND lane='post' AND nonce=?")
        .get(teamId, e.id, nonce)
      if (found) {
        const prev = this.caseFile(team.id, String(found.id))
        check(prev.plan === p.id && prev.event?.reference === reference, '该事件编号已用于其他单号', 409)
        return { receipt: prev.id, duplicate: true }
      }
      const event = { id, reference, source: required(p.source) }
      const last = this.dispatch(
        team,
        me,
        e,
        {
          op: 'create',
          lane: 'post',
          title: p.title,
          text: p.instruction + '\n业务单号 ' + reference,
          agent: p.agent,
          useMemory: p.useMemory,
          nonce,
          deadline: Date.now() + p.hours * 3600000,
        },
        undefined,
        p.id,
        event,
        p.epoch,
      )
      this.savePlan(team.id, e.id, { ...p, last })
      this.audit(team.id, event.source, '收到业务事件', e, last)
      return { receipt: last, duplicate: false }
    })
  }

  // A handoff carries only the text deliberately shared by the originating supervisor.
  // The other employee never reads the original job, memory, files or responses.
  private offer(team: Space, me: Member, e: Employee, c: CaseFile, x: Action) {
    allow(c.lane === 'post' && e.status === 'active' && current(e) && manages(me, e))
    check(
      !c.from && !c.parent && !c.child && c.status !== 'working' && !finalCase(c.status),
      '请先处理当前协办或等待执行完成',
    )
    const dest = staffOf(team, text(x.target))
    allow(dest.id !== e.id && dest.status === 'active' && current(dest), '请选择另一位在岗员工')
    const child = this.newFile(team, dest, person(team, dest.manager), {
      op: 'offer',
      lane: 'post',
      title: x.title,
      text: x.text,
      deadline: x.deadline,
      nonce: uid(),
    })
    child.parent = c.id
    child.from = e.name
    child.status = 'offered'
    this.log(child, me.name, '收到 ' + e.name + ' 的协办邀请')
    delete c.takenBy
    c.child = child.id
    c.status = 'waiting'
    delete c.remindAt
    this.log(c, me.name, '已邀请 ' + dest.name + ' 协办', child.title)
  }
  private withdraw(c: CaseFile, by: string) {
    const child = this.caseFile(c.team, required(c.child))
    check(child.parent === c.id && !finalCase(child.status), '协办状态已更新，请刷新后再试')
    delete c.child
    if (c.status === 'waiting') c.status = 'review'
    if (child.status === 'offered') {
      child.status = 'cancelled'
      child.ended = Date.now()
      this.log(child, by, '发起方已撤回邀请')
      this.log(c, by, '已撤回协办')
    } else {
      // After acceptance the other supervisor controls their own work.
      delete child.parent
      delete c.accepted
      this.log(child, by, '发起方已结束等待，转为独立事项，不再回传结果')
      this.log(c, by, '已结束等待，不再接收回执，对方保留独立事项')
    }
  }
  private receipt(c: CaseFile, by: string, note: string) {
    if (!c.parent) return
    const parent = this.caseFile(c.team, c.parent)
    if (parent.child !== c.id) return
    delete parent.accepted
    delete parent.child
    if (parent.status === 'waiting') parent.status = 'review'
    this.log(parent, by, '收到协办回执', note)
  }
  private actCase(team: Space, me: Member, x: Action, login?: string) {
    const { e, c } = this.read(team, me, x)
    version(c.rev, x)
    if (x.op === 'reopen') {
      check(finalCase(c.status) && !c.parent, '只能重开已结束的独立事项')
      check(current(e), '请先恢复岗位')
      c.status = 'review'
      c.deadline = number(x.deadline, Date.now() + 366 * day, Date.now() + 1000)
      delete c.ended
      delete c.escalated
      delete c.takenBy
      this.log(c, me.name, '重新开启', text(x.note, 500))
    } else {
      check(!finalCase(c.status), '事项已经结束')
      if (x.op === 'offer') this.offer(team, me, e, c, x)
      else if (c.status === 'offered') {
        if (x.op === 'accept') {
          const source = this.caseFile(team.id, required(c.parent))
          const origin = staffOf(team, source.staff)
          allow(
            source.child === c.id &&
              source.status === 'waiting' &&
              origin.status === 'active' &&
              current(origin),
            '发起方已停用或撤回协办',
          )
          this.execute(team, me, e, c, { op: 'run', agent: x.agent, text: c.instruction }, login)
          source.accepted = true
          this.log(source, me.name, e.name + ' 已接单')
        } else {
          check(x.op === 'decline', '请先接受或退回协办邀请')
          const note = text(x.note, 500)
          c.status = 'cancelled'
          c.ended = Date.now()
          this.log(c, me.name, '退回协办', note)
          this.receipt(c, e.name, '已退回 · ' + note)
        }
      } else if (x.op === 'take') {
        check(!c.child, '请先撤回协办或结束等待')
        this.stop(c)
        c.status = 'human'
        c.takenBy = me.id
        this.log(c, me.name, '已人工接管', text(x.note || '自动执行已停止，外部操作需人工核对。', 500))
      } else if (x.op === 'run') {
        check(!c.child && c.status !== 'working', '请等待本轮执行或协办结束')
        this.execute(team, me, e, c, x, login)
      } else if (x.op === 'wait') {
        check(!c.child && c.status !== 'working', '请先结束当前执行或协办')
        c.remindAt = number(x.remindAt, Date.now() + 366 * day, Date.now() + 1000)
        c.status = 'waiting'
        delete c.takenBy
        this.log(c, me.name, '设置跟进提醒', text(x.note, 500))
      } else if (x.op === 'note') {
        this.log(c, me.name, '补充记录', text(x.note, 1000))
      } else if (x.op === 'close' || x.op === 'cancel') {
        const close = x.op === 'close'
        check(!c.child, '请等待协办回执或先撤回协办')
        check(!close || ['human', 'review'].includes(c.status), '请先核对结果或人工接管，再提交结案依据')
        const note = text(x.note, 1000)
        const receipt = c.parent ? text(x.receipt, 500) : ''
        this.stop(c)
        c.status = close ? 'closed' : 'cancelled'
        c.ended = Date.now()
        this.log(c, me.name, close ? '核对结案' : '已取消', note)
        this.receipt(c, e.name, receipt)
        if (receipt) this.log(c, me.name, '已向发起岗位回执', receipt)
      } else if (x.op === 'withdraw') {
        this.withdraw(c, me.name)
      } else check(false, '未知的事项操作')
    }
    this.audit(team.id, me.name, c.events.at(-1)!.action, e, c.id)
    return c.id
  }
  handle(user: string, x: Action, login?: string) {
    const { team, me } = this.store.space(user, x.team)
    allow(!me.digital)
    if (x.op === 'board') return this.board(team, me, x)
    if (x.op === 'detail') return this.detail(team, me, x)
    return this.store.atomic(() => {
      if (x.op === 'profile') {
        const prior = x.id ? staffOf(team, text(x.id)).manager : undefined
        const e = saveProfile(team, me, x, this.store.providers(team.id))
        if (x.id) this.suspend(team, e, me.name, '岗位配置已更改，请核对后重新发起', false)
        if (prior && prior !== e.manager) {
          for (const c of this.open(team.id, e.id)) {
            if (c.lane !== 'post') continue
            if (c.status === 'human') c.takenBy = e.manager
            this.log(c, me.name, '岗位工作已移交给新主管', person(team, e.manager).name)
          }
        }
        this.store.write(team)
        this.audit(team.id, me.name, x.id ? '更新数字员工档案' : '创建数字员工', e)
        this.nextExpiry = 0
        return { id: e.id }
      }
      const e = staffOf(team, text(x.staff))
      if (x.staffRev !== undefined) check(e.rev === x.staffRev, '岗位已变动，请刷新后重新核对授权', 409)
      if (x.op === 'status') {
        this.status(team, me, e, x)
        return { id: e.id }
      }
      if (x.op === 'remember' || x.op === 'forget') {
        const id = this.memory(team, me, e, x)
        if (x.id) this.store.revision++
        this.audit(team.id, me.name, x.op === 'forget' ? '删除员工记忆' : '更新员工记忆', e, id)
        return { id }
      }
      if (['plan', 'pausePlan', 'removePlan'].includes(x.op)) {
        const result = this.plan(team, me, e, x)
        return typeof result === 'string' ? { id: result } : result
      }
      if (x.op === 'create') return { id: this.dispatch(team, me, e, x, login) }
      return { id: this.actCase(team, me, x, login) }
    })
  }
  // The existing job pump owns these alarms. A suspended case holds no sandbox or model.
  tick(now = Date.now()) {
    let dirty = false
    if (now >= this.nextExpiry) {
      this.nextExpiry = now + 30000
      const rows = this.db
        .prepare(
          "SELECT id FROM spaces WHERE EXISTS (SELECT 1 FROM json_each(spaces.body,'$.employees') WHERE json_extract(value,'$.until')<=? AND json_extract(value,'$.status') IN ('active','trial'))",
        )
        .all(now)
      for (const row of rows) {
        this.store.atomic(() => {
          const team = JSON.parse(
            String(this.db.prepare('SELECT body FROM spaces WHERE id=?').get(String(row.id))!.body),
          ) as Space
          const owner = required(team.members.find((m) => m.role === 'owner'))
          for (const e of team.employees || []) {
            if (!e.until || e.until > now || !['active', 'trial'].includes(e.status)) continue
            this.status(team, { ...owner, name: '授权到期' }, e, {
              op: 'status',
              status: 'paused',
              rev: e.rev,
            })
            dirty = true
          }
        })
      }
    }
    for (const row of this.db
      .prepare('SELECT team,id FROM staffCases WHERE alarm<=? ORDER BY alarm LIMIT 100')
      .all(now)) {
      this.store.atomic(() => {
        const c = this.caseFile(String(row.team), String(row.id))
        if (c.remindAt && c.remindAt <= now) {
          delete c.remindAt
          if (c.status === 'waiting') c.status = 'review'
          this.log(c, '系统', '提醒时间已到，请继续跟进')
        }
        if (!c.escalated && c.deadline <= now && !c.takenBy && !finalCase(c.status)) {
          c.escalated = now
          this.log(c, '系统', c.lane === 'post' ? '已超时，列入主管待处理' : '已超时，提醒委托人')
        }
        dirty = true
      })
    }
    for (const row of this.db
      .prepare('SELECT team,employee,body FROM staffPlans WHERE due<=? ORDER BY due LIMIT 30')
      .all(now)) {
      const p = JSON.parse(String(row.body)) as StoredPlan
      const t = String(row.team),
        id = String(row.employee)
      try {
        this.store.atomic(() => {
          const { team } = this.store.space(id, t)
          const e = staffOf(team, id),
            me = person(team, p.by)
          allow(manages(me, e) && p.access === privateScope(me), '计划创建人或权限已变化，请主管重新核对')
          allow(e.status === 'active' && current(e, now))
          const last = this.dispatch(
            team,
            me,
            e,
            {
              op: 'create',
              lane: 'post',
              title: p.title,
              text: p.instruction,
              agent: p.agent,
              useMemory: p.useMemory,
              nonce: 'shift-' + p.id + '-' + p.next,
              deadline: now + p.hours * 3600000,
            },
            undefined,
            p.id,
          )
          // Coalesce missed intervals after downtime. Do not flood the team with old jobs.
          this.savePlan(t, id, { ...p, last, next: nextShift(p, now), rev: p.rev + 1 })
        })
      } catch (err) {
        if (!(err instanceof AppError)) throw err
        this.savePlan(t, id, { ...p, active: false, error: err.message, rev: p.rev + 1 })
      }
      dirty = true
    }
    return dirty
  }
}
