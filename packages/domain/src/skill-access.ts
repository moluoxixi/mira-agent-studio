import { isEditor } from './types.ts'
import type { Member } from '@mira/contracts/identity'
import type { Skill, SkillRight } from '@mira/contracts/skills'

// Authoring rights are independent of the runtime identity of an Agent or a digital employee.
// Workspace roles still govern who can approve or publish a release.
export function skillRight(skill: Skill, me: Member, right: SkillRight): boolean {
  if (me.digital || !isEditor(me.role)) return false
  if (skill.distribution?.retired && right !== 'read') return false
  if (skill.distribution?.mode === 'reference') return right === 'bind' || right === 'publish'
  if (skill.owner === me.id) return true
  if (skill.scope === 'team') return !['edit', 'grant'].includes(right) || me.role === 'owner'
  if (skill.scope !== 'restricted' || !skill.grants?.[right]?.includes(me.id)) return false
  return !['edit', 'grant', 'export'].includes(right) || !!skill.grants.read?.includes(me.id)
}

export function skillMatchesAgent(skill: Skill, agentId?: string): boolean {
  if (skill.scope !== 'restricted') return skill.scope === 'team' || skill.scope === 'personal'
  if (skill.agentIds?.length) return !!agentId && skill.agentIds.includes(agentId)
  return !!skill.employeeIds?.length
}
