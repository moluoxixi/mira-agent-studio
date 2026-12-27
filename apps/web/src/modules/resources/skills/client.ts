import type { ResourceCommand } from '@mira/contracts/operations'
import { isSkillRequirements } from '@mira/contracts/skills'
import { PlatformError, post } from '../../../utils/request/platform'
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
    !isSkillRequirements(response.requirements) ||
    !Array.isArray(response.files) ||
    response.revision !== row.revision ||
    response.state !== row.state ||
    response.title !== row.title ||
    skillFilesIssue(response.files)
  )
    throw Error('技能版本或文件清单已变化，请刷新后重新打开')
  return { manifest: response.manifest, requirements: response.requirements, files: response.files }
}
export async function savePlatformSkill(
  command: ResourceCommand,
  id: string,
  title: string,
  expectedRevision: number,
  prior: SkillSnapshot,
  current: SkillSnapshot,
) {
  if (!isSkillRequirements(current.requirements)) throw Error('请核对技能业务依赖的格式、字段和版本')
  const body = {
    ...command,
    id,
    title,
    expectedRevision,
    manifest: current.manifest,
    requirements: current.requirements,
    ...changes(prior.files, current.files),
  }
  const response = await post(skillApi.save, body)
  if (
    response.id !== id ||
    response.revision !== expectedRevision + 1 ||
    typeof response.digest !== 'string' ||
    !response.digest
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
}
