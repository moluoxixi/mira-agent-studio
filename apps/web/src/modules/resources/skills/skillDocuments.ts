import { importSkill } from '@mira/domain/skill'
import {
  maxSkillFiles,
  maxSkillBytes,
  maxSkillFileBytes,
  maxSkillArchive,
  packagePath,
  skillFilesIssue,
  splitSkillFiles,
} from '@mira/domain/skill-files'
import type { SkillDocument } from '@mira/contracts/skills'
import { identical, readDocument } from './documentBytes.ts'

export type SkillImport = {
  skill: ReturnType<typeof importSkill>
  manifest?: string
  // Omit both arrays for a manifest-only import. An explicit [] is a whole package.
  files?: SkillDocument[]
  packageFiles?: SkillDocument[]
  ignored?: number
  receipt?: string
}

export function fileIssue(files: SkillDocument[]) {
  const issue = skillFilesIssue(files)
  if (issue) return issue
  const reference = splitSkillFiles(files).files
  if (reference.length > 12) return '模型参考资料最多 12 份，请减少资料或移到子目录单独保存'
  let size = 0
  for (const file of reference) {
    if (file.name.includes('..') || file.name.length > 140)
      return '模型参考资料路径最多 140 字，不能含连续两个点'
    if (!file.text.trim() || file.text.length > 12000)
      return '请将「' + file.name + '」改为 1 至 12000 字的有效文本'
    size += file.text.length
  }
  return size > 16000 ? '模型参考资料合计超过 16000 字，请删减或移至子目录单独保存' : ''
}
export async function addResources(existing: SkillDocument[], incoming: { name: string; file: File }[]) {
  if (existing.length + incoming.length > maxSkillFiles) throw Error('每个技能最多 64 份配套文件')
  const next = [...existing]
  let size = 0
  for (const { name, file } of incoming) {
    if (!packagePath(name)) throw Error('文件路径无效，请使用普通的相对路径')
    size += file.size
    if (file.size > maxSkillFileBytes || size > maxSkillBytes)
      throw Error('单个配套文件最多 256 KB，合计最多 384 KB')
    next.push(readDocument(name, new Uint8Array(await file.arrayBuffer())))
  }
  const issue = fileIssue(next)
  if (issue) throw Error(issue)
  return next
}
async function openManifest(file: File) {
  if (file.size > 65536) throw Error('SKILL.md 超过 64 KB 大小限制，请精简后重试')
  const manifest = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
  return { skill: importSkill(manifest), manifest }
}
export async function openSkillFile(file: File): Promise<SkillImport> {
  if (/\.zip$/i.test(file.name)) {
    if (file.size > maxSkillArchive) throw Error('技能压缩包最多 512 KB')
    const { openSkillPackage } = await import('./skillPackage.ts')
    return openSkillPackage(new Uint8Array(await file.arrayBuffer()))
  }
  return openManifest(file)
}
export async function openSkillFolder(items: File[]): Promise<SkillImport> {
  const manifests = items.filter((f) => /^[^/]+\/SKILL\.md$/i.test(f.webkitRelativePath))
  if (manifests.length !== 1) throw Error('请选择根目录包含一份 SKILL.md 的技能文件夹')
  const manifest = manifests[0]
  const root = manifest.webkitRelativePath.split('/')[0] + '/'
  const incoming = items.flatMap((file) => {
    const name = file.webkitRelativePath.slice(root.length)
    return file.webkitRelativePath.startsWith(root) && packagePath(name) ? [{ name, file }] : []
  })
  const docs = await addResources([], incoming)
  return {
    ...(await openManifest(manifest)),
    ...splitSkillFiles(docs),
    ignored: items.length - docs.length - 1,
  }
}
export function importResources(current: SkillDocument[], incoming: SkillImport, slug: string) {
  const files =
    incoming.files !== undefined || incoming.packageFiles !== undefined
      ? [...(incoming.files || []), ...(incoming.packageFiles || [])]
      : !slug || slug === incoming.skill.slug
        ? current
        : []
  const issue = fileIssue(files)
  if (issue) throw Error(issue)
  const replaced = current.filter((old) => !files.some((f) => identical(old, f)))
  return { files, replaced }
}
