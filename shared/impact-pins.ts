// The original trial hash remains the proof of the approved scope. Only a
// server-verified reduction in another post's rights may set equivalentHash.
import type { Skill, Space } from './types.ts'
import type { Employee } from './staff.ts'

export type ImpactPin = Employee['agents'][number] & { equivalentHash?: string }
export function pinHash(pin: ImpactPin) {
  return pin.equivalentHash ?? pin.hash
}
// Only an explicitly empty employee selector is closed. Absent selectors
// continue to identify Skills shared through an Agent or the team.
export function closedPostSkill(skill?: Skill) {
  return skill?.scope === 'restricted' && skill.employeeIds?.length === 0
}
export function runPinHash(team: Space, user: string, agent: string, v: number, hash: string) {
  const pin: ImpactPin | undefined = team.employees
    ?.find((e) => e.id === user)
    ?.agents.find((p) => p.id === agent && p.v === v)
  return pin?.equivalentHash === hash ? pin.hash : hash
}
