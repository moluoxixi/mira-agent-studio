import type {
  SkillFileQuery,
  SkillFileResponse,
  SkillDraft,
  SkillDraftChange,
  SkillDraftSummary,
} from '@mira/contracts/skills'
import { act, api, team } from '../../app/studio'
import { last } from '@mira/domain/types'
import type { Skill } from '@mira/contracts/skills'
export function toggleSkill(skill: Skill) {
  return act(
    { op: 'skill.toggle', id: skill.id, v: last(skill.versions).v },
    skill.enabled ? '已停用' : '已启用',
  )
}
export async function listSkillSources() {
  return (await api('import', { team: team.value.id, op: 'list' })).sources
}
export function loadSource(source: string, uri?: string) {
  return api('import', { team: team.value.id, op: 'get', source, uri })
}

export function draftRequest<T extends SkillDraftChange>(change: T) {
  type Result = T extends { op: 'save' }
    ? { summary: SkillDraftSummary }
    : T extends { op: 'list' }
      ? { drafts: SkillDraftSummary[] }
      : T extends { op: 'open' }
        ? { draft: SkillDraft }
        : { discarded: true }
  return api<Result>('skillDrafts', { team: team.value.id, ...change })
}

export function getSkillFiles(id: string, v: number, op: SkillFileQuery['op'] = 'read') {
  return api<SkillFileResponse>('skillFiles', { team: team.value.id, id, v, op } satisfies SkillFileQuery)
}
