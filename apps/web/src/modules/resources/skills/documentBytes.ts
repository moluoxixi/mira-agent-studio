import type { SkillDocument } from '@mira/contracts/skills'
import { isReference, skillFilesIssue, splitSkillFiles } from '@mira/domain/skill-files'

export function asBytes(file: SkillDocument) {
  if (file.encoding === 'base64') return Uint8Array.from(atob(file.data), (char) => char.charCodeAt(0))
  return new TextEncoder().encode(file.text)
}
export function readDocument(name: string, bytes: Uint8Array): SkillDocument {
  // Never interpret source as HTML or run it. Treat bytes that are not UTF-8
  // (including images and PDFs) as binary for lossless download and export.
  let text: string | undefined
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    /* binary */
  }
  if (
    text !== undefined &&
    !text.includes('\0') &&
    !/\.(?:png|gif|jpe?g|webp|pdf|woff2?|zip|xlsx?|docx?|ttf|ico|mp[34]|wav|bin)$/i.test(name)
  )
    return { name, text }
  if (isReference({ name, text: '' })) throw Error('请检查「' + name + '」是否为 UTF-8 文本')
  let data = ''
  for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return { name, encoding: 'base64', data: btoa(data) }
}
export function fileSize(size: number) {
  return size < 1024 ? size + ' B' : (size / 1024).toFixed(1) + ' KB'
}
export function identical(a: SkillDocument, b: SkillDocument) {
  return a.name === b.name && a.encoding === b.encoding && a.text === b.text && a.data === b.data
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
