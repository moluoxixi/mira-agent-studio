import { matchedRoutes } from 'hono/route'
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response'
import { AppError, allow, check, digest, uid } from '../core.ts'
import { ImpactRequired } from '../impact.ts'
import type { Action } from '../../shared/types.ts'
import type { HandlerContext, Middleware, Services } from './types.ts'

export function reply(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

export function failure(error: Error, c: HandlerContext) {
  const res = c.env.outgoing
  if (res.headersSent || res.destroyed) {
    if (!res.destroyed && !res.writableEnded) res.end()
    return RESPONSE_ALREADY_SENT
  }
  if (error instanceof ImpactRequired)
    return reply({ message: error.message, impactPreview: error.preview }, 409)
  if (error instanceof AppError) return reply({ message: error.message }, error.status)
  return reply({ message: '服务暂时不可用，请稍后重试' }, 500)
}

export function cookie(c: HandlerContext, name: string) {
  return (
    c.req
      .header('cookie')
      ?.split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith(name + '='))
      ?.slice(name.length + 1) || ''
  )
}

// Only registered route templates are logged. Never use the raw URL, query,
// caller-supplied request IDs, body, error messages or account identifiers.
export function perimeter({ options: { origin, log } }: Services): Middleware {
  return async (c, next) => {
    const { incoming: req, outgoing: res } = c.env
    const requestId = uid(),
      start = performance.now()
    res.setHeader('X-Request-ID', requestId)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (log) {
      const route =
        matchedRoutes(c).find(
          (r) =>
            r.method === c.req.method ||
            (r.method === 'ALL' && r.path.startsWith('/api/') && r.path !== '/api/*'),
        )?.path || (c.req.path.startsWith('/api/') ? '/api/*' : '*')
      const method = ['POST', 'GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'PATCH'].includes(c.req.method)
        ? c.req.method
        : 'OTHER'
      res.once('close', () =>
        log({
          requestId,
          route,
          method,
          status: res.writableFinished ? res.statusCode : 499,
          ms: Math.round(performance.now() - start),
        }),
      )
    }
    const host = req.headers.host || ''
    allow(origin ? origin === 'https://' + host : /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host))
    const base = origin || 'http://' + host
    const url = new URL(req.url || '/', base)
    allow(url.origin === base && url.pathname === c.req.path)
    c.set('url', url)
    return next()
  }
}

export function apiBoundary({ store, cookieName }: Services): Middleware {
  return async (c, next) => {
    const { outgoing: res } = c.env
    res.setHeader('Cache-Control', 'no-store')
    store.control?.assertOnline()
    const ticket = cookie(c, cookieName)
    c.set('ticket', ticket)
    c.set('login', digest(ticket))
    // Hono dispatches HEAD through GET routes. OIDC callbacks must be GET only.
    check(c.req.method !== 'HEAD', '只支持 POST 请求', 405)
    await next()
    if (store.control && !c.var.delivered && !res.headersSent && !res.destroyed) {
      try {
        await store.control.flush()
      } catch {
        res.removeHeader('set-cookie')
        c.res.headers.delete('set-cookie')
        c.res.headers.delete('location')
        c.res.headers.delete('content-disposition')
        c.res = reply({ message: '中心存储不可用，操作未确认。请联系部署管理员。' }, 503)
      }
    }
  }
}

export const sameOrigin: Middleware = async (c, next) => {
  const origin = c.req.header('origin'),
    site = c.req.header('sec-fetch-site')
  const base = c.var.url.origin
  allow(c.var.peer || (!origin && c.var.url.protocol === 'http:') || origin === base)
  allow(!site || site === 'same-origin' || site === 'none')
  check(c.req.method === 'POST', '只支持 POST 请求', 405)
  return next()
}
export async function json(c: HandlerContext, limit = 1048576, invalid = '请求格式不正确'): Promise<Action> {
  check(c.req.header('content-type')?.split(';')[0] === 'application/json', '需要 JSON 请求', 415)
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of c.env.incoming.iterator({ destroyOnReturn: false })) {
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
export const body: Middleware = async (c, next) => {
  c.set('input', await json(c))
  return next()
}

export function current(c: HandlerContext, { store, inviteOnly }: Services) {
  const user = c.var.peer?.user || store.session(c.var.ticket)
  return user && (!inviteOnly || store.account(user).login) ? user : undefined
}
export function identify(c: HandlerContext, user: string | undefined): asserts user is string {
  check(user, '会话已失效，请刷新页面', 401)
  const expected = c.req.header('x-mira-user')
  if (expected) check(expected === user, '浏览器已切换账号，请刷新后继续', 409)
  c.set('user', user)
}
export function signedIn(services: Services): Middleware {
  return async (c, next) => {
    identify(c, current(c, services))
    return next()
  }
}

export const impact: Middleware = async (c, next) => {
  c.var.input.impactCheck = true
  return next()
}
