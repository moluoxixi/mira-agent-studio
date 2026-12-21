import { last, type Action } from '@mira/domain/types'
import { changeSkill } from './skill-management.ts'
import type { WorkspaceCommand } from '../../domain/change.ts'
export function applySkill({ team, me, now, origin, audit }: WorkspaceCommand, input: Action) {
  const { op } = input
  const { skill, action } = changeSkill(team, me, input, now, origin)
  const target =
    skill.scope === 'team' ? skill.name : skill.scope === 'personal' ? '个人 Skill' : '专属 Skill'
  return op === 'skill.save'
    ? audit(action, target, 'v' + last(skill.versions).v, skill.id)
    : audit(action, target)
}
