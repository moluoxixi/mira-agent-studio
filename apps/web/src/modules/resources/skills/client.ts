import type {
  Skill,
  SkillFileQuery,
  SkillFileResponse,
  SkillDraft,
  SkillDraftChange,
  SkillDraftSummary,
} from '@mira/contracts/skills'
import { act } from '../../../composables/useWorkspace'
import { requestImport, requestSkillDrafts, requestSkillFiles } from './api'
import { team } from '../../../composables/useSession'
import { last } from '@mira/domain/types'
import type { SkillImport } from './skillDocuments'
export function toggleSkill(skill: Skill) {
  return act({ op: 'skill.toggle', id: skill.id, v: last(skill.versions).v })
}
export async function listSkillSources() {
  return (
    await requestImport<{ sources: { id: string; kind: string; name: string }[] }>({
      team: team.value.id,
      op: 'list',
    })
  ).sources
}
export function loadSource(source: string, uri?: string) {
  return requestImport<SkillImport | { list: { uri: string; slug: string; description: string }[] }>({
    team: team.value.id,
    op: 'get',
    source,
    uri,
  })
}

export function draftRequest<T extends SkillDraftChange>(change: T) {
  type Result = T extends { op: 'save' }
    ? { summary: SkillDraftSummary }
    : T extends { op: 'list' }
      ? { drafts: SkillDraftSummary[] }
      : T extends { op: 'open' }
        ? { draft: SkillDraft }
        : { discarded: true }
  return requestSkillDrafts<Result>({ team: team.value.id, ...change })
}

export function getSkillFiles(id: string, v: number, op: SkillFileQuery['op'] = 'read') {
  return requestSkillFiles<SkillFileResponse>({ team: team.value.id, id, v, op } satisfies SkillFileQuery)
}
