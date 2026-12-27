import type { SkillDocument } from '@mira/contracts/skills'
import type { ResourceFile } from '@mira/contracts/files'

// Runtime excerpts and source files are separate channels. Only the original
// direct reference documents are eligible to be supplied to a model.
export const maxSkillFiles = 64
export const maxSkillFileBytes = 256 * 1024
export const maxSkillBytes = 384 * 1024
export const maxSkillArchive = 512 * 1024

export function packagePath(name: string) {
  if (typeof name !== 'string' || !name || name.length > 200 || /[\\:\x00-\x1f\x7f]/.test(name)) return false
  const parts = name.split('/')
  return (
    parts.length <= 12 &&
    parts.every(
      (part) =>
        !!part &&
        part.trim() === part &&
        !part.startsWith('.') &&
        !part.endsWith('.') &&
        !/^(?:__MACOSX|node_modules|__pycache__|SKILL\.md|MIRA-REQUIREMENTS\.json)$/i.test(part),
    )
  )
}

export function isReference(file: SkillDocument): file is ResourceFile {
  return !file.encoding && /^(references|assets)\/[^/\\:\0]+\.(txt|md|csv)$/i.test(file.name)
}

export function documentBytes(file: SkillDocument) {
  if (file.encoding === 'base64') {
    const data = file.data
    return Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
  }
  return new TextEncoder().encode(file.text).length
}

export function splitSkillFiles(documents: SkillDocument[]) {
  const files: ResourceFile[] = [],
    packageFiles: SkillDocument[] = []
  for (const doc of documents) {
    if (isReference(doc)) files.push(doc)
    else packageFiles.push(doc)
  }
  return { files, packageFiles }
}

export function skillFilesIssue(files: SkillDocument[]) {
  if (files.length > maxSkillFiles) return '每个技能最多 64 份配套文件，请减少文件数量'
  let size = 0
  const paths = new Set<string>()
  const folders = new Set<string>()
  for (const file of files) {
    if (!packagePath(file.name))
      return '路径须为有效的相对路径，最多 200 字、12 层，不能含隐藏目录、SKILL.md 或依赖清单文件名'
    const path = file.name.normalize('NFC').toLowerCase()
    if (paths.has(path)) return '存在同名文件「' + file.name + '」，请先移除或更名'
    const parts = path.split('/')
    parts.pop()
    while (parts.length) {
      const parent = parts.join('/')
      if (paths.has(parent)) return '文件和文件夹不能同名'
      folders.add(parent)
      parts.pop()
    }
    if (folders.has(path)) return '文件和文件夹不能同名'
    paths.add(path)
    const bytes = documentBytes(file)
    if (bytes > maxSkillFileBytes) return '「' + file.name + '」超过 256 KB，请精简后重试'
    if (!file.encoding && file.text.includes('\0')) return '请将「' + file.name + '」作为二进制资源导入'
    size += bytes
  }
  if (size > maxSkillBytes) return '配套文件合计最多 384 KB，请精简后重试'
  return ''
}
