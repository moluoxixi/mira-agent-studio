import type { FastifyRequest } from 'fastify'
import { AppError, check } from '@mira/runner/guards'
import type { Action } from '@mira/domain/types'
import type { Store } from '../infrastructure/storage/store.ts'
import type { ApiRequest } from './types.ts'

export function header(req: FastifyRequest, name: string) {
  const value = req.headers[name]
  return Array.isArray(value) ? value.join(', ') : value
}
export function cookie(req: FastifyRequest, name: string) {
  return (
    req.headers.cookie
      ?.split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith(name + '='))
      ?.slice(name.length + 1) || ''
  )
}

// Read after admission and origin checks. Keep binary uploads streaming and
// give machine endpoints their own smaller JSON limit and error contract.
export async function json(
  req: FastifyRequest,
  limit = 1048576,
  invalid = '请求格式不正确',
): Promise<Action> {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', '需要 JSON 请求', 415)
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req.raw.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    check(length <= limit, '请求内容过长', 413)
    chunks.push(chunk)
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (input && typeof input === 'object' && !Array.isArray(input)) return input
  } catch {}
  throw new AppError(invalid)
}
export function current(req: ApiRequest, store: Store, inviteOnly: boolean) {
  const user = req.mira.peer?.user || store.session(req.mira.ticket)
  return user && (!inviteOnly || store.account(user).login) ? user : undefined
}
export function identify(req: ApiRequest, user: string | undefined): asserts user is string {
  check(user, '会话已失效，请刷新页面', 401)
  const expected = header(req, 'x-mira-user')
  if (expected) check(expected === user, '浏览器已切换账号，请刷新后继续', 409)
  req.mira.user = user
}
