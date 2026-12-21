import type { SkillDocument } from '@mira/contracts/skills'
import { isReference } from '@mira/domain/skill-files'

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
export function previewImage(file: SkillDocument) {
  if (!file.encoding) return ''
  const kind = file.data.startsWith('iVBORw0KGgo')
    ? 'png'
    : file.data.startsWith('/9j/')
      ? 'jpeg'
      : file.data.startsWith('R0lGOD')
        ? 'gif'
        : file.data.startsWith('UklGR') && atob(file.data.slice(0, 16)).slice(8) === 'WEBP'
          ? 'webp'
          : ''
  return kind ? 'data:image/' + kind + ';base64,' + file.data : ''
}
