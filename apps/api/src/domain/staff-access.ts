import type { Member } from '@mira/contracts/identity'
import type { Lane } from '@mira/contracts/staff'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { Space, Action } from '@mira/domain/types'
import type { Employee } from '@mira/domain/staff'
import { allow, check, required, privateScope, fingerprint } from './core.ts'

export const manages = (m: Member, e: Employee) => !m.digital && (m.role === 'owner' || e.manager === m.id)
export const visible = (m: Member, e: Employee) =>
  manages(m, e) || (!m.digital && (e.status === 'active' || !!e.activated) && e.dispatchers.includes(m.id))

export const postVisible = (m: Member, e: Employee, item: { postGrant?: string }) =>
  manages(m, e) && (m.role === 'owner' || item.postGrant === e.postGrant)

// A role may be renamed or handed over. A different job, set of releases or
// permitted operation range must be demonstrated again before it can run live.
export const trialGrant = (e: Employee) =>
  fingerprint([
    e.id,
    e.code,
    e.title,
    e.department,
    e.duties,
    e.agents.map((a) => [a.id, a.v, a.hash]).sort(),
    e.tools.map((t) => [t.service, t.cap, t.field, t.values?.slice().sort()]).sort(),
  ])
export function qualified(e: Employee) {
  return (
    !!e.trial &&
    e.trial.staff === e.id &&
    e.trial.code === e.code &&
    e.trial.grant === trialGrant(e) &&
    e.agents.some((a) => a.id === e.trial!.agent && a.v === e.trial!.v)
  )
}

export function laneFor(m: Member, e: Employee, lane: Lane) {
  allow(visible(m, e), '没有该数字员工的使用权限')
  if (lane === 'personal') return privateScope(m)
  allow(lane === 'post' && manages(m, e), '岗位工作仅对负责人和管理员开放')
  return 'post'
}
export function current(e: Employee, now = Date.now()) {
  return (e.status === 'trial' || (e.status === 'active' && qualified(e))) && (!e.until || e.until > now)
}
export function staffOf(team: Space, id: string) {
  return required(
    team.employees?.find((e) => e.id === id),
    '未找到该数字员工',
  )
}
export function version(rev: number, input: Action) {
  check(input.rev === rev, '内容已更新，请刷新后重试', 409)
}
export function person(team: Space, id: string) {
  return required(
    team.members.find((m) => m.id === id && !m.digital),
    '请指定本团队的真人成员',
  )
}

export function permitTool(e: Employee, operation?: ChatRequest['operation']) {
  if (!operation) return
  allow(e.status === 'active' && current(e), '试岗时不能执行 MCP 操作，请在上岗后重试')
  const g = e.tools.find((t) => t.service === operation.service && t.cap === operation.cap)
  allow(g, '此岗位未获该 MCP 操作授权')
  if (g.field) {
    const a = operation.args
    allow(
      a &&
        Object.hasOwn(a, g.field) &&
        ['number', 'string'].includes(typeof a[g.field]) &&
        g.values?.includes(String(a[g.field])),
      '操作参数超出岗位获准的数据范围',
    )
  }
}
