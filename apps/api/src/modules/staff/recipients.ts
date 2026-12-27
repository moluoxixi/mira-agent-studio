import { privateScope } from '../../domain/core.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Employee, StaffCase } from '@mira/domain/staff'
import type { StaffRecipient } from '@mira/contracts/staff'
import { allow, check } from '@mira/runner/guards'
import { recipients } from './staff-policy.ts'
import { current, manages, person } from '../../domain/staff-access.ts'

// Keep access epochs in storage only. A member who left and rejoined does not
// regain old deliveries by having the same account id.
type BoundRecipient = StaffRecipient & { access?: string }
export function bindRecipients(
  team: Space,
  e: Employee,
  input: unknown,
  lane: StaffCase['lane'],
  by: Member,
  granted: BoundRecipient[] = [],
) {
  const retained = currentRecipients(team, e, granted)
  return recipients(team, e, input, lane).map((r) => {
    allow(
      by.role === 'owner' ||
        e.dispatchers.includes(r.id) ||
        retained.some((v) => v.id === r.id && v.level === r.level),
      '接收人不在本岗位的获准成员范围内，请联系管理员',
    )
    return { ...r, access: privateScope(person(team, r.id)) }
  })
}
export function currentRecipients(team: Space, e: Employee, bindings: BoundRecipient[] = []) {
  return bindings
    .filter((r) => {
      const m = team.members.find((m) => m.id === r.id && !m.digital)
      return m && !manages(m, e) && r.access === privateScope(m)
    })
    .map(({ id, level }) => ({ id, level }))
}
export function stalePersonal(
  c: Pick<StaffCase, 'lane' | 'delegatedUntil' | 'deadline'>,
  e: Employee,
  now = Date.now(),
) {
  return (
    c.lane === 'personal' &&
    (e.status !== 'active' || !current(e, now) || (c.delegatedUntil ?? c.deadline) <= now)
  )
}
export function useMemory(x: Action) {
  check(x.useMemory === undefined || typeof x.useMemory === 'boolean', '请选择是否参考长期记忆')
  return x.useMemory !== false
}
