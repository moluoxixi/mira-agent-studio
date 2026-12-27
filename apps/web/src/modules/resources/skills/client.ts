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

import { post } from '../../../utils/request/platform'
import { skillApi } from './api'
import type { Asset } from '../catalog/public'
import { changes, type SkillSnapshot } from './platformFiles'
import { skillFilesIssue } from '@mira/domain/skill-files'

export async function openPlatformSkill(row: Asset, exporting = false) {
  const draft = row.state === 'draft'
  if (draft && exporting) throw Error('请选择已发布版本后导出')
  const response = await post<SkillSnapshot & { revision: number; title: string; state: string }>(
    draft ? skillApi.draft : exporting ? skillApi.export : skillApi.read,
    draft ? { id: row.id } : { id: row.id, version: row.revision },
  )
  if (
    typeof response.manifest !== 'string' ||
    !Array.isArray(response.files) ||
    response.revision !== row.revision ||
    response.state !== row.state ||
    response.title !== row.title ||
    skillFilesIssue(response.files)
  )
    throw Error('技能版本或文件清单已变化，请刷新后重新打开')
  return { manifest: response.manifest, files: response.files }
}
export async function savePlatformSkill(
  requestId: string,
  id: string,
  title: string,
  expectedRevision: number,
  prior: SkillSnapshot,
  current: SkillSnapshot,
) {
  const body = {
    requestId,
    id,
    title,
    expectedRevision,
    manifest: current.manifest,
    ...changes(prior.files, current.files),
  }
  const response = await post(skillApi.save, body)
  if (response.id !== id || response.revision !== expectedRevision + 1 || !response.digest)
    throw Error('无法确认技能草稿，请先核对版本')
}
