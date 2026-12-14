import type { HandlerContext, Middleware, Services } from './types.ts'
import { reply } from './common.ts'

export function overload(c: HandlerContext) {
  c.env.outgoing.setHeader('Retry-After', '5')
  return reply({ message: '服务繁忙，请稍后重试' }, 503)
}
export function protect({ admission }: Services): Middleware {
  return async (c, next) => {
    const { op, method } = c.var.input
    const path = c.req.path
    const heavy =
      path === '/api/run' ||
      path === '/api/import' ||
      (path === '/api/jobs' && ['send', 'retry', 'resume'].includes(op)) ||
      (path === '/api/staff' && ['create', 'run'].includes(op)) ||
      (path === '/api/quality' && ['ai', 'batch'].includes(op)) ||
      (path === '/api/platform' && op === 'selfcheck') ||
      (path === '/api/connections' && op === 'test') ||
      (path === '/api/knowledge' && op === 'switch') ||
      (path.startsWith('/api/a2a/') && ['SendMessage', 'SendStreamingMessage'].includes(method))
    if (heavy && admission.busy()) return overload(c)
    return next()
  }
}
