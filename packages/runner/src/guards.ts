import { createHash, randomBytes } from 'node:crypto'
export class AppError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}
export function check(condition: unknown, message = '请检查输入内容', status = 400): asserts condition {
  if (!condition) throw new AppError(message, status)
}
export function allow(condition: unknown, message = '当前账号无权执行此操作'): asserts condition {
  check(condition, message, 403)
}
export function required<T>(item: T | undefined | null, message = '找不到这个项目，请刷新后重试'): T {
  check(item != null, message, 404)
  return item
}
export const uid = () => randomBytes(12).toString('base64url')
export const digest = (s: string) => createHash('sha256').update(s).digest('hex')
export const fingerprint = (obj: unknown) => digest(JSON.stringify(obj))
export const text = (s: unknown, max = 64, min = 1) => {
  check(
    typeof s === 'string' && s.trim().length >= min && s.trim().length <= max,
    '请输入 ' + min + ' 至 ' + max + ' 个字符',
  )
  return s.trim()
}
export function safeUrl(input: string, local = true) {
  let u: URL
  try {
    u = new URL(text(input, 512))
  } catch {
    throw new AppError('请填写完整地址')
  }
  check(
    u.protocol === 'https:' ||
      (local && u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)),
    '只支持 HTTPS 和本机 HTTP',
  )
  check(!u.username && !u.password && !u.search && !u.hash, '地址不能携带用户名、密码、参数或片段')
  return u.toString()
}
