import { staffQueries } from './repository.generated.ts'
import { beginImpact } from '../governance/public.ts'
import { sourcesAvailable } from '../library-access/public.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import { type Employee, employeeLabels } from '@mira/domain/staff'
import type { StaffHandover } from '@mira/contracts/staff'
import { privateScope, allow, check, required, text, uid, fingerprint, ids } from '../../domain/core.ts'
import { capability, saveProfile } from './staff-policy.ts'
import { manages, person, staffOf, version } from '../../domain/staff-access.ts'
import type { StaffRecords } from './records.ts'
import type { StaffCases } from './cases.ts'

export class StaffProfiles {
  private readonly records: StaffRecords
  private readonly cases: StaffCases
  constructor(records: StaffRecords, cases: StaffCases) {
    this.records = records
    this.cases = cases
  }
  nextExpiry = 0
  private suspend(team: Space, e: Employee, by: string, note: string, all: boolean) {
    for (const p of this.records.plans(team.id, e.id)) {
      if (!p.active) continue
      p.active = false
      delete p.eventKey
      delete p.epoch
      p.error = note
      p.rev++
      this.records.savePlan(team.id, e.id, p)
    }
    for (const c of this.records.open(team.id, e.id)) {
      if (c.scope.startsWith('sealed:')) continue
      // A change of grant ends the original consent to send a receipt. An
      // already accepted request remains independent under its own supervisor.
      if (c.child) this.cases.withdraw(c, by)
      if (c.parent && c.status !== 'offered') {
        this.cases.receipt(c, by, '协办岗位授权已变化，结束等待，不再回传结果')
        delete c.parent
        this.records.log(c, by, '转为独立事项，不再回传结果')
      }
      if (!all && c.status !== 'working' && c.status !== 'offered') continue
      this.cases.stop(c)
      if (c.status === 'offered') {
        c.status = 'cancelled'
        c.ended = Date.now()
        this.cases.receipt(c, by, '对方岗位或授权已变化，未接单')
        delete c.parent
      } else {
        c.status = 'human'
        c.takeover = true
        c.takenBy = c.lane === 'post' ? e.manager : undefined
      }
      this.records.log(
        c,
        by,
        note,
        c.lane === 'post' ? '已转人工，请核对已执行的操作。' : '请本人核对已执行的操作。',
      )
    }
  }
  // Revoke the lookup keys rather than deleting history needed to reconcile a
  // prior external action. Restoring the role must never restore these keys.
  private sealPersonal(team: Space, e: Employee, scope?: string) {
    const prefix = 'sealed:' + uid() + ':'
    if (scope) {
      staffQueries(this.records.db).updateStaffCasesLaneAlarmByTeamEmployeeLane({
        prefix,
        team: team.id,
        employee: e.id,
        lane: scope,
      })
      staffQueries(this.records.db).updateStaffMemoriesLaneByTeamEmployeeLane({
        prefix,
        team: team.id,
        employee: e.id,
        lane: scope,
      })
    } else {
      staffQueries(this.records.db).updateStaffCasesLaneAlarmByTeamEmployee({
        prefix,
        team: team.id,
        employee: e.id,
      })
      staffQueries(this.records.db).updateStaffMemoriesLaneByTeamEmployee({
        prefix,
        team: team.id,
        employee: e.id,
      })
    }
  }
  status(team: Space, me: Member, e: Employee, x: Action) {
    allow(me.role === 'owner')
    version(e.rev, x)
    check(
      e.status !== 'retired' &&
        ['active', 'trial', 'paused', 'retired'].includes(x.status) &&
        e.status !== x.status,
      '岗位状态已变化',
    )
    if (x.status === 'active') {
      const reason = this.records.activationReason(team, e)
      allow(!reason, reason)
    }
    const finish = beginImpact(this.records.store, me.id, team, x)
    if (x.status === 'active') {
      if (e.status === 'paused') this.sealPersonal(team, e)
      e.status = 'active'
      e.activated = true
      for (const a of e.agents) capability(team, e, me, a.id, 'post', this.records.store.providers(team.id))
    } else {
      if (x.status === 'trial') {
        check(!e.until || e.until > Date.now(), '请先更新授权期限')
        e.activated = false
      }
      if (!e.activated) delete e.trial
      e.status = x.status
    }
    if (e.status !== 'active') e.sealedThrough = e.rev
    const msg = '数字员工' + employeeLabels[e.status]
    e.rev++
    required(team.members.find((m) => m.id === e.id && m.digital)).access = uid()
    this.suspend(team, e, me.name, msg, e.status !== 'active')
    if (e.status === 'retired' || e.status === 'trial') this.sealPersonal(team, e)
    this.records.store.write(team)
    this.records.audit(team.id, me.name, msg, e)
    finish()
    this.nextExpiry = 0
  }
  preview(team: Space, me: Member, e: Employee, target: string): StaffHandover {
    allow(me.role === 'owner' && !me.digital && e.status !== 'retired', '仅管理员可交接尚未离岗的岗位')
    const to = person(team, target)
    const cases = this.records
      .open(team.id, e.id)
      .filter((c) => c.lane === 'post' && !c.trial && c.status !== 'offered')
    // Results from an earlier grant are sealed during handover. Only
    // independent notes can be accepted by the incoming supervisor.
    const memories = this.records
      .memories(team.id, e.id, 'post', me.id)
      .filter((m) => !m.sourceJob && (!m.origins || sourcesAvailable(team, m.origins, [me.id, e.id, to.id])))
    const plans = this.records.plans(team.id, e.id)
    const revisions = (items: { id: string; rev: number }[]) => items.map(({ id, rev }) => [id, rev]).sort()
    return {
      stamp: fingerprint([
        team.id,
        e.id,
        e.rev,
        privateScope(to),
        revisions(cases),
        revisions(memories),
        revisions(plans),
      ]),
      cases: cases.map(({ id, title, status }) => ({ id, title, status })),
      memories: memories.map(({ id, text }) => ({ id, text })),
      plans: plans.map(({ id, title }) => ({ id, title })),
    }
  }
  private transfer(team: Space, me: Member, e: Employee, prior: Employee, input?: Action) {
    const from = prior.manager
    const next = person(team, e.manager)
    const preview = this.preview(team, me, prior, e.manager)
    if (input) check(input.stamp === preview.stamp, '交接范围已变化，请刷新并重新核对', 409)
    const selected = (key: 'cases' | 'memories' | 'plans') => {
      const values = new Set(ids(input?.[key] ?? [], preview[key].length))
      allow(
        [...values].every((id) => preview[key].some((item) => item.id === id)),
        '交接范围包含未授权的记录',
      )
      return values
    }
    const cases = selected('cases'),
      memories = selected('memories'),
      plans = selected('plans')
    e.postGrant = uid()
    e.handover = { by: me.id, at: Date.now(), from, to: next.id, count: cases.size }
    this.suspend(team, e, me.name, '主管变更，已暂停自动办理，待核对', false)
    for (const c of this.records.open(team.id, e.id)) {
      if (c.lane !== 'post') continue
      const hadRecipients = !!c.recipients?.length
      c.recipients = []
      delete c.conclusion
      if (cases.has(c.id)) {
        c.postGrant = e.postGrant
        if (c.status === 'human') c.takenBy = e.manager
        this.records.log(c, me.name, '岗位工作已移交给新主管', next.name)
      } else if (c.takenBy || hadRecipients) {
        if (c.takenBy) c.takenBy = me.id
        this.records.log(c, me.name, '保留给管理员核对，未交接')
      }
    }
    for (const p of this.records.plans(team.id, e.id)) {
      if (!plans.has(p.id)) continue
      p.postGrant = e.postGrant
      p.recipients = []
      delete p.last
      delete p.eventKey
      delete p.epoch
      p.rev++
      this.records.savePlan(team.id, e.id, p)
    }
    const seal = staffQueries(this.records.db).updateStaffMemoriesLaneByTeamEmployeeLaneForTransfer
    for (const m of staffQueries(this.records.db).listStaffMemoriesIdByTeamEmployeeLane({
      team: team.id,
      employee: e.id,
    })) {
      if (!memories.has(String(m.id)))
        seal({ lane: 'sealed:' + e.postGrant, team: team.id, employee: e.id, id: m.id })
    }
    this.records.audit(
      team.id,
      me.name,
      '交接岗位工作',
      e,
      cases.size + ' 件 · ' + plans.size + ' 项计划 · ' + memories.size + ' 条岗位记忆',
    )
  }
  changeProfile(team: Space, me: Member, x: Action) {
    allow(me.role === 'owner')
    const prior = x.id ? { ...staffOf(team, text(x.id)) } : undefined
    let e: Employee
    if (x.op === 'handover') {
      const old = required(prior)
      version(old.rev, x)
      e = staffOf(team, old.id)
      e.manager = person(team, text(x.manager)).id
      check(e.manager !== old.manager, '请指定另一位主管')
      e.dispatchers = e.dispatchers.filter((id) => id !== e.manager)
      e.sealedThrough = e.rev++
      if (!e.activated) delete e.trial
      required(team.members.find((m) => m.id === e.id && m.digital)).access = uid()
    } else {
      const saved = saveProfile(team, me, x, this.records.store.providers(team.id))
      e = staffOf(team, saved.id)
    }
    if (prior) {
      if (prior.manager !== e.manager) this.transfer(team, me, e, prior, x.op === 'handover' ? x : x.handover)
      else this.suspend(team, e, me.name, '岗位配置已更改，请核对后重新发起', false)
      if (prior.activated && !e.activated) this.sealPersonal(team, e)
      else
        for (const id of new Set([...prior.dispatchers, prior.manager])) {
          const member = team.members.find((m) => m.id === id && !m.digital)
          if (member && !manages(member, e) && !e.dispatchers.includes(id))
            this.sealPersonal(team, e, privateScope(member))
        }
    }
    this.records.store.write(team)
    this.records.audit(team.id, me.name, prior ? '更新数字员工档案' : '创建数字员工', e)
    this.nextExpiry = 0
    return { id: e.id }
  }
}
