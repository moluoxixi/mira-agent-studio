import { staffQueries } from './repository.generated.ts'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Action, Space } from '@mira/domain/types'
import type { EventPlanReceipt } from '@mira/contracts/staff'
import type { Member } from '@mira/contracts/identity'
import { checkPlanGrant, planGrantLost, planGrants, samePlanGrant } from '../gateway/public.ts'
import { type Employee, type StaffPlan, repeatLabels } from '@mira/domain/staff'
import {
  privateScope,
  allow,
  check,
  required,
  number,
  text,
  uid,
  fingerprint,
  digest,
} from '../../domain/core.ts'
import type { StoredPlan } from '../../domain/staff-records.ts'
import { nextShift } from './staff-data.ts'
import { capability } from './staff-policy.ts'
import { current, manages, postVisible, staffOf, version } from '../../domain/staff-access.ts'
import { bindRecipients, currentRecipients, useMemory } from './recipients.ts'
import type { StaffRecords } from './records.ts'
import type { StaffCases } from './cases.ts'

export class StaffPlans {
  private readonly records: StaffRecords
  private readonly cases: StaffCases
  constructor(records: StaffRecords, cases: StaffCases) {
    this.records = records
    this.cases = cases
  }
  private stopPlanWork(team: Space, e: Employee, p: StoredPlan, by: Member, reason: string) {
    for (const c of this.records.open(team.id, e.id)) {
      if (c.plan !== p.id || c.status !== 'working') continue
      this.cases.stop(c)
      c.status = 'human'
      c.takenBy = by.id
      c.takeover = true
      this.records.log(c, by.name, reason)
    }
  }
  plan(team: Space, me: Member, e: Employee, x: Action) {
    allow(manages(me, e))
    allow(!x.lane || x.lane === 'post', '计划仅可用于岗位工作')
    const plans = this.records.plans(team.id, e.id)
    const prev = x.id ? required(plans.find((p) => p.id === x.id)) : undefined
    if (prev) {
      allow(postVisible(me, e, prev), '此计划未获交接授权')
      version(prev.rev, x)
    }
    const event = x.repeat === 'event'
    if (prev?.repeat === 'event' || event) allow(me.role === 'owner', '业务事件只能由管理员配置')
    const stopPrevious = () => {
      if (!prev?.active) return
      this.stopPlanWork(team, e, prev, me, '规则已变更，停止执行，请人工核对')
    }
    if (x.op === 'removePlan') {
      const p = required(prev)
      stopPrevious()
      staffQueries(this.records.db).removeStaffPlansById({ id: p.id })
      this.records.audit(team.id, me.name, '删除工作计划', e, p.id)
      return p.id
    }
    if (x.op === 'pausePlan') {
      const p = required(prev)
      stopPrevious()
      p.active = false
      delete p.eventKey
      delete p.epoch
      p.rev++
      this.records.savePlan(team.id, e.id, p)
      this.records.audit(team.id, me.name, '暂停工作计划', e, p.id)
      return p.id
    }
    allow(e.status === 'active' && current(e), '上岗后才能启用周期计划')
    check(plans.length < 24 || prev, '单个员工最多保留 24 个计划')
    check(typeof x.repeat === 'string' && Object.hasOwn(repeatLabels, x.repeat))
    const time = event ? '00:00' : text(x.time, 5)
    check(/^([01]\d|2[0-3]):[0-5]\d$/.test(time), '请指定有效的北京时间')
    const agent = text(x.agent)
    capability(team, e, me, agent, 'post', this.records.store.providers(team.id))
    let gatewayGrant: StaffPlan['gatewayGrant']
    let evidence = ''
    if (prev?.gatewayGrant || x.gatewayGrant !== undefined) {
      allow(me.role === 'owner', '仅管理员可确认关联应用的授权')
      const selected = planGrants(this.records.store, team, e).find((g) => g.approval === x.gatewayGrant)
      allow(selected && (!prev?.gatewayGrant || selected.source === prev.gatewayGrant.source), planGrantLost)
      const { approval, source, expires } = selected
      gatewayGrant = { approval, source, expires }
      evidence = ' · ' + selected.reference
    }
    const p: StoredPlan = {
      id: prev?.id || uid(),
      by: me.id,
      access: privateScope(me),
      postGrant: e.postGrant,
      gatewayGrant,
      epoch: uid(),
      recipients: bindRecipients(team, e, x.recipients, 'post', me),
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
    stopPrevious()
    if (!event) p.next = nextShift(p, Date.now())
    else {
      const token = randomBytes(32).toString('base64url')
      p.eventKey = digest(token)
      this.records.savePlan(team.id, e.id, p)
      this.records.audit(
        team.id,
        me.name,
        prev ? '更新业务事件并轮换凭据' : '授权业务事件',
        e,
        p.id + evidence,
      )
      return {
        id: p.id,
        token,
        path: '/api/events/' + [team.id, e.id, p.id].join('/'),
      } satisfies EventPlanReceipt
    }
    this.records.savePlan(team.id, e.id, p)
    this.records.audit(team.id, me.name, prev ? '更新工作计划' : '创建工作计划', e, p.id + evidence)
    return p.id
  }

  // One unguessable credential per rule. The sender provides a reference, never
  // a prompt, target, operation, role or callback URL. A receipt conveys no result data.
  event(teamId: string, employeeId: string, ruleId: string, auth: string, input: Record<string, unknown>) {
    const match = /^Bearer ([\w-]{43})$/.exec(auth)
    allow(match, '事件凭据无效')
    return this.records.store.atomic(() => {
      const p = this.records.plans(teamId, employeeId).find((p) => p.id === ruleId)
      allow(
        p?.eventKey &&
          p.epoch &&
          p.repeat === 'event' &&
          p.active &&
          timingSafeEqual(Buffer.from(p.eventKey), Buffer.from(digest(match[1]))),
        '事件凭据无效或已停用',
      )
      const { team, me } = this.records.store.space(p.by, teamId)
      const e = staffOf(team, employeeId)
      allow(
        me.role === 'owner' &&
          p.access === privateScope(me) &&
          e.status === 'active' &&
          current(e) &&
          p.postGrant === e.postGrant,
        '请重新确认事件规则和岗位授权',
      )
      checkPlanGrant(this.records.store, team, e, p.gatewayGrant)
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
      const found = staffQueries(this.records.db).getStaffCasesIdByTeamEmployeeLaneForEvent({
        team: teamId,
        employee: e.id,
        nonce,
      })
      if (found) {
        const prev = this.records.caseFile(team.id, String(found.id))
        check(prev.plan === p.id && prev.event?.reference === reference, '该事件编号已用于其他单号', 409)
        return { receipt: prev.id, duplicate: true }
      }
      const event = { id, reference, source: required(p.source) }
      const last = this.cases.dispatch(
        team,
        me,
        e,
        {
          op: 'create',
          lane: 'post',
          title: p.title,
          text: p.instruction + '\n业务单号 ' + reference,
          agent: p.agent,
          recipients: this.planRecipients(team, e, p),
          useMemory: p.useMemory,
          nonce,
          deadline: Date.now() + p.hours * 3600000,
        },
        undefined,
        p.id,
        event,
        p.epoch,
      )
      this.records.savePlan(team.id, e.id, { ...p, last })
      this.records.audit(team.id, event.source, '收到业务事件', e, last)
      return { receipt: last, duplicate: false }
    })
  }
  planRecipients(team: Space, e: Employee, p: StoredPlan) {
    const current = currentRecipients(team, e, p.recipients)
    allow(p.epoch && current.length === (p.recipients?.length || 0), '计划授权或接收人已变化，请重新核对计划')
    return current
  }

  // Events have no due date. Check the partial index of linked plans independently
  // of their next occurrence, including immediately after a restart.
  checkLinkedPlans(now: number) {
    let changed = false
    let team: Space | undefined, employee: Employee | undefined
    let grants: ReturnType<typeof planGrants> = []
    const linked = staffQueries(this.records.db).listStaffPlans
    for (const row of linked({})) {
      if (!team || team.id !== row.team) {
        team = this.records.store.space(String(row.employee), String(row.team)).team
        employee = undefined
      }
      if (!employee || employee.id !== row.employee) {
        employee = staffOf(team, String(row.employee))
        grants = planGrants(this.records.store, team, employee, now)
      }
      const p = JSON.parse(String(row.body)) as StoredPlan
      if (p.gatewayGrant && samePlanGrant(grants, p.gatewayGrant)) continue
      const owner = required(team.members.find((m) => m.role === 'owner'))
      const t = team,
        e = employee
      this.records.store.atomic(() => {
        this.stopPlanWork(t, e, p, { ...owner, name: '系统' }, planGrantLost)
        this.records.savePlan(t.id, e.id, {
          ...p,
          active: false,
          eventKey: undefined,
          epoch: undefined,
          error: planGrantLost,
          rev: p.rev + 1,
        })
        this.records.audit(t.id, '系统', '暂停工作计划', e, p.id + ' · 关联应用授权失效')
      })
      changed = true
    }
    return changed
  }
}
