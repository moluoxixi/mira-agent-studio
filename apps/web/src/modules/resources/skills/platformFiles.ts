import {
  isSkillRequirements,
  skillRequirementsFile,
  type SkillDocument,
  type SkillRequirements,
} from '@mira/contracts/skills'
import { skillIssues } from '@mira/domain/skill-requirements'
import { brokenSkillLinks } from '@mira/domain/skill-links'
import { importSkill } from '@mira/domain/skill'
import { isFileSuggestion, type SkillFileSuggestion } from '@mira/contracts/creation'
import { strToU8, zipSync } from 'fflate'
import { identical, asBytes, fileIssue } from './documentBytes.ts'

export type SkillSnapshot = { manifest: string; requirements: SkillRequirements; files: SkillDocument[] }
export function skillSelectionIssue(
  snapshot: SkillSnapshot,
  suggestions: SkillFileSuggestion[],
  selection: string[],
) {
  if (!selection.length) return '请先勾选本次要采纳的建议'
  const paths = new Set(selection)
  const selected = suggestions.filter((row) => paths.has(row.path))
  if (paths.size !== selection.length || selected.length !== selection.length)
    return '选择已变化，请重新核对本批文件'
  const tree = new Map(snapshot.files.map((file) => [file.name, file]))
  let manifest = snapshot.manifest
  for (const item of selected) {
    if (!isFileSuggestion(item)) return '建议格式有误，请重新生成后核对'
    const { path } = item
    if (item.action === 'rename') {
      const before = tree.get(item.from)
      if (!before || before.encoding || tree.has(path)) return '重命名目标已存在或原件有变，请重新核对'
      tree.delete(item.from)
      tree.set(path, { ...before, name: path })
    } else if (item.action === 'delete') {
      if (!tree.delete(path)) return '原稿不存在该文件，请重新核对'
    } else if ('requirements' in item) {
      if (skillIssues({ ...item.requirements, confirmed: true }).length)
        return '依赖声明有冲突，请调整目标后重新生成'
    } else if (path === 'SKILL.md') manifest = item.text
    else {
      if ((item.action === 'add') === tree.has(path) || tree.get(path)?.encoding)
        return '文件名称冲突或原稿有变，请重新核对'
      tree.set(path, { name: path, text: item.text })
    }
  }
  try {
    importSkill(manifest)
  } catch {
    return '主文件缺少有效的名称、说明或正文，请补齐或一并采纳主文件'
  }
  const files = [...tree.values()]
  const invalid = fileIssue(files)
  if (invalid) return invalid
  const missing = brokenSkillLinks(manifest, files)
  return missing.length
    ? '仍有引用指向「' + missing.join('」、「') + '」，请一并采纳关联文件或保留原件。'
    : ''
}
export const pendingRequirements = (): SkillRequirements => ({
  schemaVersion: 1,
  vocabularyRevision: 1,
  confirmed: false,
  items: [],
})
export function readRequirements(bytes: Uint8Array) {
  try {
    if (bytes.length <= 32768) {
      const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      if (isSkillRequirements(data)) return data
    }
  } catch {
    /* The import reports a single actionable error without including input text. */
  }
  throw Error('依赖清单格式或大小有误，请核对字段和版本，最多 32 KB')
}
export function publishIssue(value: SkillRequirements) {
  if (!isSkillRequirements(value)) return '请核对业务依赖的字段、数量和版本'
  if (!value.confirmed) return '请先核对业务依赖并保存确认结果'
  if (skillIssues(value).length) return '请先处理业务依赖的冲突，再保存草稿'
  return ''
}

export function changes(before: SkillDocument[], after: SkillDocument[]) {
  const problem = fileIssue(after)
  if (problem) throw Error(problem)
  return {
    files: after.filter((f) => !before.some((old) => identical(old, f))),
    deleted: before.filter((old) => !after.some((f) => f.name === old.name)).map((f) => f.name),
  }
}
export function packSnapshot(snapshot: SkillSnapshot) {
  const issue = publishIssue(snapshot.requirements) || fileIssue(snapshot.files)
  if (issue) throw Error(issue)
  const files: Record<string, Uint8Array> = Object.create(null)
  files['SKILL.md'] = strToU8(snapshot.manifest)
  files[skillRequirementsFile] = strToU8(JSON.stringify(snapshot.requirements))
  for (const item of snapshot.files) files[item.name] = asBytes(item)
  return new Uint8Array(zipSync(files))
}
