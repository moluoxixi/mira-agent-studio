import { skillsQueries } from './repository.generated.ts'
import { createHash } from 'node:crypto'
import type { ResourceFile } from '@mira/contracts/files'
import type { SkillDocument, SkillFileInfo, SkillFileResponse, SkillVersion } from '@mira/contracts/skills'
import type { Action, Space } from '@mira/domain/types'
import { last } from '@mira/domain/types'
import { importSkill } from '@mira/domain/skill'
import { isReference, maxSkillBytes, documentBytes } from '@mira/domain/skill-files'
import { skillRight } from '@mira/domain/skill-access'
import { maxSkillFiles, maxSkillFileBytes, skillFilesIssue, packagePath } from '@mira/domain/skill-files'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { AppError, allow, check, credential, list, number, required, text } from '../../domain/core.ts'

export function checkManifest(value: unknown, slug: string, description: string, content: string) {
  if (value === undefined) return
  check(
    typeof value === 'string' && Buffer.byteLength(value) <= 65536 && !value.includes('\0'),
    '请提供 64 KB 内的 SKILL.md 文本',
  )
  check(!credential.test(value), 'SKILL.md 疑似含有访问凭据，请移除后重试')
  let parsed
  try {
    parsed = importSkill(value)
  } catch (error) {
    throw new AppError(error instanceof Error ? error.message : 'SKILL.md 文件格式错误')
  }
  check(
    parsed.slug === slug && parsed.description === description && parsed.content === content,
    'SKILL.md 与技能标识、说明或正文不一致',
  )
  return value
}

function bytes(file: SkillDocument) {
  return file.encoding === 'base64' ? Buffer.from(file.data, 'base64') : Buffer.from(file.text, 'utf8')
}
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')
export function parseSkillDocuments(value: unknown) {
  return list<SkillDocument>(
    value,
    (file) => {
      check(
        file && typeof file === 'object' && !Array.isArray(file) && packagePath(file.name),
        '请检查配套文件路径',
      )
      const name: string = file.name
      check(!credential.test(name), '文件名疑似含有访问凭据')
      if (file.encoding === 'base64') {
        check(
          typeof file.data === 'string' &&
            file.data.length <= Math.ceil(maxSkillFileBytes / 3) * 4 &&
            file.text === undefined,
          '二进制文件格式或大小无效',
        )
        const data = Buffer.from(file.data, 'base64')
        check(data.toString('base64') === file.data, '二进制文件编码无效')
        check(!credential.test(data.toString('utf8')), '文件疑似含有访问凭据，请移除后重试')
        return { name, encoding: 'base64', data: file.data }
      }
      check(
        file.encoding === undefined && typeof file.text === 'string' && file.data === undefined,
        '不支持的文件编码',
      )
      check(!credential.test(file.text), '文件疑似含有访问凭据，请移除后重试')
      return { name, text: file.text }
    },
    maxSkillFiles,
  )
}

export function packageIndex(value: unknown, files: ResourceFile[], previous: SkillFileInfo[] = []) {
  // Older editing clients omit the field. Only an explicit empty collection
  // requests removal. A grant-only update must keep the same content hashes.
  if (value === undefined) {
    const issue = skillFilesIssue([...files, ...previous.map((f) => ({ name: f.name, text: '' }))])
    check(!issue, issue)
    check(
      previous.reduce((n, f) => n + f.size, 0) + files.reduce((n, f) => n + documentBytes(f), 0) <=
        maxSkillBytes,
      '配套文件合计最多 384 KB',
    )
    return previous
  }
  const documents = parseSkillDocuments(value)
  check(!documents.some(isReference), '模型参考资料需通过文字资料字段提交')
  const issue = skillFilesIssue([...files, ...documents])
  check(!issue, issue)
  return documents.map((file): SkillFileInfo => {
    const data = bytes(file)
    check(data.toString('utf8') === file.text || file.encoding === 'base64', '请使用有效的 UTF-8 文本')
    return { name: file.name, size: data.length, encoding: file.encoding || 'utf8', sha256: sha(data) }
  })
}

// Called within the existing workspace transaction. Content is scoped by
// team and digest, so multiple versions can share a single stored object.
export function storeSkillFiles(store: Workspace, team: Space, id: string, input: Action) {
  if (input.packageFiles === undefined) return
  const index = last(required(team.skills.find((s) => s.id === id)).versions).packageFiles || []
  const insert = skillsQueries(store.db).saveSkillFiles
  for (const [i, info] of index.entries()) {
    const data = bytes(input.packageFiles[i])
    check(sha(data) === info.sha256, '文件内容已变更，请重新提交', 409)
    insert({ team: team.id, hash: info.sha256, body: data.toString('base64') })
  }
}

export function readSkillFiles(store: Workspace, user: string, input: Action): SkillFileResponse {
  const { team, me } = store.space(user, input.team)
  const id = text(input.id),
    v = number(input.v, 1000000)
  const skill = team.skills.find((item) => item.id === id)
  check(
    input.op === 'access' || input.op === 'read' || input.op === 'export' || input.op === 'version',
    '请选择查看或导出文件',
  )
  allow(
    skill && skillRight(skill, me, 'read') && (input.op !== 'export' || skillRight(skill, me, 'export')),
    '无权查看或导出该技能文件',
  )
  const version: SkillVersion = required(
    skill.versions.find((item) => item.v === v),
    '找不到指定的 Skill 版本',
  )
  if (input.op === 'access') {
    return {
      packageFiles: [],
      access: {
        edit: skillRight(skill, me, 'edit'),
        grant: skillRight(skill, me, 'grant'),
        export: skillRight(skill, me, 'export'),
      },
    }
  }
  const read = skillsQueries(store.db).getSkillFilesBodyByTeamHash
  const packageFiles = (version.packageFiles || []).map((info): SkillDocument => {
    const row = read({ team: team.id, hash: info.sha256 })
    check(typeof row?.body === 'string', '此版本的文件缺失，请联系管理员检查备份', 409)
    const data = Buffer.from(row.body, 'base64')
    check(
      data.length === info.size && sha(data) === info.sha256,
      '无法核对文件内容，请联系管理员检查备份',
      409,
    )
    return info.encoding === 'base64'
      ? { name: info.name, encoding: 'base64', data: row.body }
      : { name: info.name, text: data.toString('utf8') }
  })
  return input.op === 'version' ? { version, packageFiles } : { packageFiles }
}
