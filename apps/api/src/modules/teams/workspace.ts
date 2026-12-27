import { availableForReview } from '../../domain/agent-releases.ts'
import { canPublish, liveOf, roles, type Action } from '@mira/domain/types'
import { allow, check, number, required, text, uid } from '../../domain/core.ts'
import { revokeSkillGrants } from '../skills/public.ts'
import type { WorkspaceCommand } from '../../domain/change.ts'

export function changeTeam({ team, me, audit, now }: WorkspaceCommand, input: Action) {
  const { op, id } = input
  if (op === 'review.absence') {
    const person = required(
      team.members.find(
        (m) =>
          m.id === input.id &&
          !m.digital &&
          (canPublish(m.role) || team.business?.rules.some((r) => r.approvers.includes(m.id))),
      ),
    )
    const substitutes = (team.absences || []).filter((a) => a.user !== person.id && a.until > now)
    if (input.until) {
      const until = number(input.until, now + 366 * 86400000, now + 1000)
      const delegate = required(
        team.members.find(
          (m) =>
            m.id === input.delegate &&
            m.id !== person.id &&
            !m.digital &&
            !team.absences?.some((a) => a.user === m.id && a.until > now) &&
            (availableForReview(team, m) || team.business?.rules.some((r) => r.approvers.includes(m.id))),
        ),
        '请先分配另一位在岗审批人',
      )
      substitutes.push({ user: person.id, until, delegate: delegate.id })
    }
    team.absences = substitutes
    return audit(
      input.until ? '设置休假代理' : '结束休假',
      person.name,
      input.until ? '按原审批范围重新分配' : '重新参与分配',
    )
  }
  if (op === 'policy.update') {
    if (input.review || input.approveTasks)
      check(
        team.members.filter((m) => availableForReview(team, m)).length >= 2,
        '缺少另一位审核人，请先在团队成员中邀请或指定一位在岗发布人',
      )
    team.reviewHours = number(input.reviewHours ?? team.reviewHours ?? 24, 720)
    team.requireReview = input.review === true
    team.requireTests = input.tests === true
    team.approveTasks = input.approveTasks === true
    return audit(
      '调整审核规则',
      team.name,
      [
        team.requireReview ? '双人发布' : '允许直接发布',
        team.requireTests ? '必须通过测试' : '测试可选',
        team.approveTasks ? '任务需审批' : '常规任务可直接执行',
      ].join(' · '),
    )
  }
  if (op === 'team.update') {
    team.name = text(input.name, 30)
    team.budget = number(input.budget, 10000)
    return audit('更新团队设置', team.name, '每日 ' + team.budget + ' 次')
  }
  if (op === 'team.transfer') {
    const next = required(team.members.find((m) => m.id === id))
    check(next.id !== me.id && next.role === 'publisher', '只可移交给团队现有发布人')
    next.access = uid()
    me.access = uid()
    next.role = 'owner'
    me.role = 'publisher'
    return audit('移交团队管理权限', team.name, me.name + ' → ' + next.name)
  }
  if (op === 'member.update' || op === 'member.remove') {
    const other = required(team.members.find((m) => m.id === id))
    allow(!other.digital, '请在数字员工页面管理岗位和停用交接')
    check(other.id !== me.id && other.role !== 'owner', '不能修改管理员本人的权限')
    if (op === 'member.remove') {
      check(
        !team.employees?.some((e) => e.manager === id && e.status !== 'retired'),
        '请先为该成员负责的数字员工更换主管',
      )
      for (const e of team.employees || []) e.dispatchers = e.dispatchers.filter((u) => u !== id)
      for (const s of team.services)
        if (s.policy?.grants.some((g) => g.id === id)) {
          s.policy.grants = s.policy.grants.filter((g) => g.id !== id)
          s.policy.revision++
        }
      team.members = team.members.filter((m) => m.id !== id)
      for (const a of team.agents) {
        if (liveOf(a)?.members.includes(id)) {
          a.revoked = [...new Set([...(a.revoked || []), id])]
          a.rev++
        }
      }
      for (const a of team.agents)
        if (a.owner === id) {
          a.owner = me.id
          a.rev++
        }
      revokeSkillGrants(team.skills, other.id, me.id)
      for (const p of team.prompts || []) if (p.owner === id && p.scope === 'team') p.owner = me.id
      team.quotas = team.quotas?.filter((q) => q.scope !== 'member' || q.id !== id)
      return audit('移除成员', other.name, '该成员的团队资源由管理员接管')
    }
    check(['publisher', 'editor', 'member'].includes(input.role))
    if (input.role === 'member') revokeSkillGrants(team.skills, other.id)
    other.role = input.role
    other.access = uid()
    return audit('更改角色', other.name, roles[other.role])
  }
  check(false, '未知的操作')
}
