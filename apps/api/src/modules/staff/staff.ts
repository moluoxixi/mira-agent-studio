import { beginImpact } from '../governance/public.ts'
import { type Action, type Space } from '@mira/domain/types'
import { type WorkItem } from '@mira/domain/web'
import { finalCase } from '@mira/domain/staff'
import { allow, check, AppError, required, text, uid } from '@mira/runner/guards'
import type { Runtime } from '../runtime/public.ts'
import { nextShift, type StoredPlan } from './staff-data.ts'
import { current, manages, person, privateScope, staffOf } from './staff-policy.ts'
import { StaffRecords } from './records.ts'
import { StaffCases, type Hooks } from './cases.ts'
import { StaffProfiles } from './profiles.ts'
import { StaffPlans } from './plans.ts'
import { executionContext } from './context.ts'
import { stalePersonal } from './recipients.ts'
import { performance } from './performance.ts'

export class Staff extends StaffRecords {
  private readonly cases: StaffCases
  private readonly profiles: StaffProfiles
  private readonly schedules: StaffPlans
  constructor(runtime: Runtime, hooks: Hooks) {
    super(runtime)
    this.cases = new StaffCases(this, hooks)
    this.profiles = new StaffProfiles(this, this.cases)
    this.schedules = new StaffPlans(this, this.cases)
  }
  context(j: WorkItem) {
    return executionContext(this, j)
  }
  event(teamId: string, employeeId: string, ruleId: string, auth: string, input: Record<string, unknown>) {
    return this.schedules.event(teamId, employeeId, ruleId, auth, input)
  }
  handle(user: string, x: Action, login?: string) {
    const { team, me } = this.store.space(user, x.team)
    allow(!me.digital)
    if (['create', 'run', 'accept', 'plan'].includes(x.op))
      allow(
        ['authority', 'delegated', 'assignment', 'employee', 'by'].every((field) => !Object.hasOwn(x, field)),
        '执行身份和岗位授权只能由服务端核验',
      )
    if (x.op === 'board') return this.board(team, me, x)
    if (x.op === 'detail') return this.detail(team, me, x)
    if (x.op === 'delivery') {
      const delivery = this.delivery(team, me, this.caseFile(team.id, text(x.id)))
      allow(delivery && (!x.staff || x.staff === delivery.staff), '没有本事项的接收权限')
      return delivery
    }
    if (x.op === 'handoverPreview')
      return this.profiles.preview(team, me, staffOf(team, text(x.staff)), text(x.manager))
    if (x.op === 'performance') return performance(this, team, me, staffOf(team, text(x.staff)), x)
    return this.store.atomic(() => {
      if (x.op === 'profile' || x.op === 'handover') {
        const finish = beginImpact(this.store, user, team, x)
        const result = this.profiles.changeProfile(team, me, x)
        finish()
        return result
      }
      const e = staffOf(team, text(x.staff))
      if (x.staffRev !== undefined) check(e.rev === x.staffRev, '岗位已变动，请刷新后重新核对授权', 409)
      if (x.op === 'status') {
        this.profiles.status(team, me, e, x)
        return { id: e.id }
      }
      if (x.op === 'remember' || x.op === 'forget') {
        if (x.lane === 'personal') allow(e.status === 'active' && current(e), '请先上岗再管理个人记忆')
        if (x.fromCase || x.fromJob) {
          const result = this.detail(team, me, { op: 'detail', staff: e.id, id: text(x.fromCase) })
          allow(
            result.lane === x.lane &&
              !stalePersonal(result, e) &&
              (!x.fromJob ||
                result.outputs.some((o) => o.id === x.fromJob && o.status === 'done' && !o.hidden)),
            '不能跨工号、跨范围或使用已封存结果记录经验',
          )
        }
        const id = this.memory(team, me, e, x)
        if (x.id) this.store.revision++
        this.audit(team.id, me.name, x.op === 'forget' ? '删除员工记忆' : '更新员工记忆', e, id)
        return { id }
      }
      if (['plan', 'pausePlan', 'removePlan'].includes(x.op)) {
        const result = this.schedules.plan(team, me, e, x)
        return typeof result === 'string' ? { id: result } : result
      }
      if (x.op === 'create') return { id: this.cases.dispatch(team, me, e, x, login) }
      return { id: this.cases.actCase(team, me, x, login) }
    })
  }
  // The existing job pump owns these alarms. A suspended case holds no sandbox or model.
  tick(now = Date.now()) {
    let dirty = this.schedules.checkLinkedPlans(now)
    if (now >= this.profiles.nextExpiry) {
      this.profiles.nextExpiry = now + 30000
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
            this.profiles.status(team, { ...owner, name: '授权到期' }, e, {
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
        if (c.lane === 'personal' && (c.delegatedUntil ?? c.deadline) <= now) {
          if (!finalCase(c.status)) {
            this.cases.stop(c)
            c.status = 'human'
            c.takeover = true
            this.log(c, '系统', '委托到期，已停止自动执行并封存')
          }
          const sealed = 'sealed:' + uid()
          this.db
            .prepare(
              "UPDATE staffCases SET lane=?,alarm=NULL,body=json_set(body,'$.scope',?) WHERE team=? AND id=?",
            )
            .run(sealed, sealed, c.team, c.id)
          this.store.touch(c.team)
          dirty = true
          return
        }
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
          allow(p.postGrant === e.postGrant && p.epoch, '岗位交接或计划授权已变更，请重新核对')
          allow(e.status === 'active' && current(e, now))
          const last = this.cases.dispatch(
            team,
            me,
            e,
            {
              op: 'create',
              lane: 'post',
              title: p.title,
              text: p.instruction,
              agent: p.agent,
              recipients: this.schedules.planRecipients(team, e, p),
              useMemory: p.useMemory,
              nonce: 'shift-' + p.id + '-' + p.next,
              deadline: now + p.hours * 3600000,
            },
            undefined,
            p.id,
            undefined,
            p.epoch,
          )
          // Coalesce missed intervals after downtime. Do not flood the team with old jobs.
          this.savePlan(t, id, { ...p, last, next: nextShift(p, now), rev: p.rev + 1 })
        })
      } catch (err) {
        if (!(err instanceof AppError)) throw err
        this.savePlan(t, id, {
          ...p,
          active: false,
          eventKey: undefined,
          epoch: undefined,
          error: err.message,
          rev: p.rev + 1,
        })
      }
      dirty = true
    }
    return dirty
  }
}
