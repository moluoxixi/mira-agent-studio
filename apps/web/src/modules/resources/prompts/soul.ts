export function validateSoul(body: string) {
  if (!body.trim()) return '请填写角色职责和工作要求'
  if (body.length > 6000) return '角色内容最长 6000 字，请精简后重试'
  if (body.includes('\0')) return '请移除无效控制字符'
  return false
}
export async function loadSoul(file: File) {
  if (!/\.md$/i.test(file.name) || file.size > 24000) throw Error('请上传不超过 6000 字的 SOUL.md 文件')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
  } catch {
    throw Error('请使用 UTF-8 编码的 Markdown 文件')
  }
  const issue = validateSoul(text)
  if (issue) throw Error(issue)
  return text
}
export function soulFile(body: string) {
  return new Blob([new TextEncoder().encode(body)], { type: 'text/markdown;charset=utf-8' })
}
