import { staffQueries } from './repository.generated.ts'
import type { Baseline } from '@mira/domain/billing'
import { entry as billingEntry } from '../billing/public.ts'
import { sourcesAvailable } from '../library-access/public.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import { type WorkItem, pendingJob, jobLabel } from '@mira/domain/web'
import { pendingReceipt } from '@mira/domain/business'
import { checkPlanGrant } from '../gateway/public.ts'
import { finalCase, type Assignment, type Employee, staffConclusions } from '@mira/domain/staff'
import type { StaffMemory } from '@mira/contracts/staff'
import { privateScope, allow, check, required, number, text, uid, fingerprint } from '../../domain/core.ts'
import { claim, verifyOriginalsOnReplay } from '../files/public.ts'
import type { CaseFile } from '../../domain/staff-records.ts'
import { day } from './staff-data.ts'
import { capability } from './staff-policy.ts'
import {
  current,
  laneFor,
  manages,
  person,
  permitTool,
  postVisible,
  staffOf,
  trialGrant,
  version,
} from '../../domain/staff-access.ts'
import { bindRecipients, stalePersonal, useMemory } from './recipients.ts'
import type { StaffRecords } from './records.ts'

export type Hooks = {
  enqueue: (user: string, action: Action, assignment: Assignment, login?: string) => WorkItem
  cancel: (item: WorkItem) => void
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

export class StaffCases {
  private readonly records: StaffRecords
  private readonly hooks: Hooks
  constructor(records: StaffRecords, hooks: Hooks) {
    this.records = records
    this.hooks = hooks
  }
  private newFile(team: Space, e: Employee, me: Member, x: Action): CaseFile {
    const now = Date.now()
    const scope = laneFor(me, e, x.lane)
    const nonce = text(x.nonce, 120)
    const deadline = number(x.deadline, now + 366 * day, now + 1000)
    const trial = e.status === 'trial'
    allow(!trial || (x.lane === 'post' && manages(me, e)), '试岗仅允许主管或管理员交办岗位任务')
    const delegatedUntil =
      x.lane === 'personal' ? number(x.delegatedUntil ?? deadline, deadline, now + 1000) : undefined
    const c: CaseFile = {
      id: uid(),
      team: team.id,
      staff: e.id,
      nonce,
      scope,
      lane: x.lane,
      trial,
      delegatedUntil,
      postGrant: x.lane === 'post' ? e.postGrant : undefined,
      baselineMinutes:
        x.lane === 'post' && !trial
          ? billingEntry<Baseline>(this.records.store, team.id, 'baseline', e.id)?.minutes
          : undefined,
      recipients: bindRecipients(team, e, x.recipients, x.lane, me),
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
    const pin = capability(team, e, me, agent, c.lane, this.records.store.providers(team.id))
    const content = text(x.text, 5000)
    let until = Math.min(c.delegatedUntil ?? c.deadline, e.until ?? Infinity)
    allow(!!c.trial === (e.status === 'trial'), '岗位状态已变化，请重新交办')
    if (c.plan) {
      const rule = this.records.plans(team.id, e.id).find((p) => p.id === c.plan)
      allow(
        rule?.active &&
          rule.epoch &&
          rule.epoch === (eventEpoch || (c.job && this.records.job(c, c.job).assignment?.eventEpoch)) &&
          rule.agent === agent &&
          rule.by === me.id &&
          rule.access === privateScope(me) &&
          postVisible(me, e, rule),
        '计划或业务事件已停用、授权变化或规则已变更，请重新交办',
      )
      checkPlanGrant(this.records.store, team, e, rule.gatewayGrant)
      until = Math.min(until, rule.gatewayGrant?.expires ?? Infinity)
      eventEpoch = rule.epoch
    }
    allow(
      until > Date.now() && (!x.due || x.due < until),
      '开始执行时间必须早于岗位授权、委托和事项的截止时间',
    )
    permitTool(e, x.operation)
    if (c.lane === 'personal')
      this.records.runtime.resolve(me.id, {
        id: agent,
        team: team.id,
        rev: pin.v,
        mode: 'live',
        text: content,
        operation: x.operation,
      })
    if (x.previous) {
      check(x.op === 'run' && c.job === x.previous, '仅可引用当前事项刚完成的上一轮结果')
      this.records.previous(c, e, agent, x.previous)
    }
    const remember = useMemory(x)
    const assignment: Assignment = {
      caseId: c.id,
      grant: trialGrant(e),
      trial: !!c.trial,
      until,
      eventEpoch,
      lane: c.lane,
      by: me.id,
      access: privateScope(me),
      rev: e.rev,
      previous: x.previous || undefined,
      useMemory: remember,
      memories: remember
        ? recall(
            this.records
              .memories(team.id, e.id, c.scope)
              .filter(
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
    j.files.forEach((file, index) =>
      claim(
        this.records.store,
        x.files[index].upload,
        team.id,
        me.id,
        login,
        'attachment',
        j.id,
        '',
        index,
        file,
      ),
    )
    if (c.job && c.jobStatus === 'done') {
      c.reworks = (c.reworks || 0) + 1
      c.reviewed = { by: me.id, at: Date.now(), passed: false }
    }
    c.status = 'working'
    delete c.conclusion
    c.job = j.id
    c.agent = agent
    c.jobStatus = j.status
    delete c.takenBy
    delete c.remindAt
    this.records.log(
      c,
      me.name,
      jobLabel[j.status] + ' · ' + j.name,
      c.events.length ? content : undefined,
      j.id,
    )
    this.records.audit(team.id, me.name, '交办数字员工任务', e, c.id)
  }
  dispatch(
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
    const found = staffQueries(this.records.db).getStaffCasesIdByTeamEmployeeLane({
      team: team.id,
      employee: e.id,
      lane: scope,
      nonce: text(x.nonce, 120),
    })
    const hash = fingerprint([
      me.id,
      x.title,
      x.text,
      x.agent,
      x.operation,
      Array.isArray(x.files) ? x.files.map((f) => ({ name: f.name, text: f.text })) : x.files,
      x.deadline,
      x.delegatedUntil,
      x.recipients,
      x.due,
      x.approval,
      x.confirmed,
      x.reason,
      useMemory(x),
    ])
    if (found) {
      const old = this.records.caseFile(team.id, String(found.id))
      allow(
        old.lane === 'post' ? postVisible(me, e, old) : !stalePersonal(old, e),
        '旧派单已封存，请按当前权限新建事项',
      )
      check(old.requestHash === hash, '此请求已受理，不能更改后重复提交', 409)
      verifyOriginalsOnReplay(
        this.records.store,
        team.id,
        me.id,
        login,
        old.events.find((ev) => ev.job)?.job,
        x.files,
      )
      return old.id
    }
    const c = this.newFile(team, e, me, x)
    c.plan = plan
    c.event = event
    c.requestHash = hash
    this.execute(team, me, e, c, x, login, epoch)
    return c.id
  }
  stop(c: CaseFile) {
    if (c.job && c.status === 'working') {
      const j = this.records.job(c, c.job)
      if (pendingJob(j.status) || j.status === 'paused') {
        this.hooks.cancel(j)
        c.jobStatus = 'cancelled'
      }
    }
    delete c.remindAt
  }
  // A handoff carries only the text deliberately shared by the originating supervisor.
  // The other employee never reads the original job, memory, files or responses.
  private offer(team: Space, me: Member, e: Employee, c: CaseFile, x: Action) {
    allow(!c.trial && c.lane === 'post' && e.status === 'active' && current(e) && manages(me, e))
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
    this.records.log(child, me.name, '收到 ' + e.name + ' 的协办邀请')
    delete c.takenBy
    c.child = child.id
    c.status = 'waiting'
    delete c.remindAt
    this.records.log(c, me.name, '已邀请 ' + dest.name + ' 协办', child.title)
  }
  withdraw(c: CaseFile, by: string) {
    const child = this.records.caseFile(c.team, required(c.child))
    check(child.parent === c.id && !finalCase(child.status), '协办状态已更新，请刷新后再试')
    delete c.child
    if (c.status === 'waiting') c.status = 'review'
    if (child.status === 'offered') {
      child.status = 'cancelled'
      child.ended = Date.now()
      this.records.log(child, by, '发起方已撤回邀请')
      this.records.log(c, by, '已撤回协办')
    } else {
      // After acceptance the other supervisor controls their own work.
      delete child.parent
      delete c.accepted
      this.records.log(child, by, '发起方已结束等待，转为独立事项，不再回传结果')
      this.records.log(c, by, '已结束等待，不再接收回执，对方保留独立事项')
    }
  }
  receipt(c: CaseFile, by: string, note: string) {
    if (!c.parent) return
    const parent = this.records.caseFile(c.team, c.parent)
    if (parent.child !== c.id) return
    delete parent.accepted
    delete parent.child
    if (parent.status === 'waiting') parent.status = 'review'
    this.records.log(parent, by, '收到协办回执', note)
  }
  actCase(team: Space, me: Member, x: Action, login?: string) {
    const { e, c } = this.records.read(team, me, x)
    allow(x.lane === undefined || x.lane === c.lane, '个人委托与岗位工作不可转换，请按原范围办理')
    version(c.rev, x)
    if (stalePersonal(c, e))
      allow(['take', 'close', 'cancel'].includes(x.op), '委托已封存，仅原委托人可核对收尾')
    if (x.op === 'confirmTrial') return this.records.confirmTrial(team, me, e, c, x)
    if (x.op === 'deliver') {
      allow(
        c.lane === 'post' &&
          !c.trial &&
          c.postGrant === e.postGrant &&
          current(e) &&
          e.status === 'active' &&
          manages(me, e),
        '仅在岗的岗位工作可以调整交付范围',
      )
      check(!['working', 'cancelled', 'offered'].includes(c.status), '请等待当前执行完成后再调整交付范围')
      const recipients = bindRecipients(team, e, x.recipients, 'post', me, c.recipients)
      if (recipients.length) {
        this.records.verifyOutput(team, e, me, c, this.records.job(c, required(c.job)))
      }
      if (x.conclusion) {
        check(
          c.status === 'closed' &&
            recipients.some((r) => r.level === 'conclusion') &&
            staffConclusions.some((v) => v === x.conclusion),
          '请在结案后选择可交付的核对结论',
        )
      }
      c.recipients = recipients
      c.conclusion = x.conclusion || undefined
      this.records.log(
        c,
        me.name,
        '已核对交付范围',
        recipients.length ? '已指定接收人，按进度或结论分别交付' : '已撤回所有额外交付',
      )
      this.records.audit(team.id, me.name, '核对岗位事项接收人', e, c.id)
      return c.id
    }
    check(!c.confirmation, '已确认的试岗记录不可变更，请另行交办')
    if (x.op === 'reopen') {
      check(finalCase(c.status) && !c.parent, '只能重开已结束的独立事项')
      check(current(e), '请先恢复岗位')
      check(!!c.trial === (e.status === 'trial'), '试岗与正式事项不能互相转换')
      if (c.reviewed) {
        c.reviewed = { by: me.id, at: Date.now(), passed: false }
        c.reworks = (c.reworks || 0) + 1
      }
      delete c.conclusion
      if (c.escalated || (c.ended && c.ended > c.deadline)) c.overdue = true
      c.status = 'review'
      c.deadline = number(x.deadline, Date.now() + 366 * day, Date.now() + 1000)
      delete c.ended
      delete c.escalated
      delete c.takenBy
      this.records.log(c, me.name, '重新开启', text(x.note, 500))
    } else {
      check(!finalCase(c.status), '事项已经结束')
      if (x.op === 'offer') this.offer(team, me, e, c, x)
      else if (c.status === 'offered') {
        if (x.op === 'accept') {
          const source = this.records.caseFile(team.id, required(c.parent))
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
          this.records.log(source, me.name, e.name + ' 已接单')
        } else {
          check(x.op === 'decline', '请先接受或退回协办邀请')
          const note = text(x.note, 500)
          c.status = 'cancelled'
          c.ended = Date.now()
          this.records.log(c, me.name, '退回协办', note)
          this.receipt(c, e.name, '已退回 · ' + note)
        }
      } else if (x.op === 'take') {
        check(!c.child, '请先撤回协办或结束等待')
        this.stop(c)
        c.status = 'human'
        c.takenBy = me.id
        c.takeover = true
        this.records.log(
          c,
          me.name,
          '已人工接管',
          text(x.note || '自动执行已停止，外部操作需人工核对。', 500),
        )
      } else if (x.op === 'run') {
        check(!c.child && c.status !== 'working', '请等待本轮执行或协办结束')
        if (c.job)
          check(
            !pendingReceipt(this.records.job(c, c.job).progress?.steps),
            '上一轮仍有待确认的外部操作，请核对回执或取消状态后再办理',
          )
        this.execute(team, me, e, c, x, login)
      } else if (x.op === 'wait') {
        check(!c.child && c.status !== 'working', '请先结束当前执行或协办')
        c.remindAt = number(x.remindAt, Date.now() + 366 * day, Date.now() + 1000)
        c.status = 'waiting'
        delete c.takenBy
        this.records.log(c, me.name, '设置跟进提醒', text(x.note, 500))
      } else if (x.op === 'note') {
        this.records.log(c, me.name, '补充记录', text(x.note, 1000))
      } else if (x.op === 'close' || x.op === 'cancel') {
        const close = x.op === 'close'
        check(!c.child, '请等待协办回执或先撤回协办')
        check(!close || ['human', 'review'].includes(c.status), '请先核对结果或人工接管，再提交结案依据')
        const note = text(x.note, 1000)
        const receipt = c.parent ? text(x.receipt, 500) : ''
        if (close) {
          const j = c.job && this.records.job(c, c.job)
          const passed = !!j && j.status === 'done' && c.status === 'review'
          if (passed) this.records.verifyOutput(team, e, me, c, j)
          c.reviewed = { by: me.id, at: Date.now(), passed }
        }
        this.stop(c)
        c.status = close ? 'closed' : 'cancelled'
        c.ended = Date.now()
        if (c.ended > c.deadline) c.overdue = true
        this.records.log(c, me.name, close ? '核对结案' : '已取消', note)
        this.receipt(c, e.name, receipt)
        if (receipt) this.records.log(c, me.name, '已向发起岗位回执', receipt)
      } else if (x.op === 'withdraw') {
        this.withdraw(c, me.name)
      } else check(false, '未知的事项操作')
    }
    this.records.audit(team.id, me.name, c.events.at(-1)!.action, e, c.id)
    return c.id
  }
}
