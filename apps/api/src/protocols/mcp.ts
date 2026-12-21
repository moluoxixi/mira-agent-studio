import {
  gatewayAvailable,
  publishedRoute,
  publishedMessage,
  gatewayTrust,
  gatewayMessage,
  gatewayFailure,
  protocols,
} from '../modules/gateway/public.ts'
import { allow, check } from '@mira/runner/guards'
import { json } from '../http/common.ts'
import type { Store } from '../infrastructure/storage/store.ts'
import type { Admission } from '../modules/jobs/public.ts'
import type { ApiRequest } from '../http/types.ts'
import type { FastifyReply } from 'fastify'

export async function mcp(store: Store, admission: Admission, request: ApiRequest, reply: FastifyReply) {
  const req = request.raw,
    path = request.mira.url.pathname
  try {
    const published = publishedRoute(path)
    check(
      published || (gatewayAvailable() && /^\/api\/mcp\/[\w-]+\/(inventory|finance)\/v[1-9]\d*$/.test(path)),
      '该服务未开放',
      404,
    )
    const trust = published ?? gatewayTrust(path.split('/')[3])
    allow(
      req.url === path &&
        (trust
          ? new URL(trust.origin).host === req.headers.host
          : ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '') &&
            /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host || '') &&
            !['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip'].some(
              (h) => h in req.headers,
            )) &&
        !['cookie', 'origin', 'sec-fetch-site', 'mcp-session-id'].some((h) => h in req.headers),
      '仅接受指定来源的独立客户端请求',
    )
    if (published) {
      allow(!('x-upstream-authorization' in req.headers))
      if (req.method !== 'POST') reply.header('Allow', 'POST')
    }
    check(req.method === 'POST', '此端点只支持 POST', 405)
    const protocol = req.headers['mcp-protocol-version']
    check(!protocol || (typeof protocol === 'string' && protocols.includes(protocol)), '不支持此协议版本')

    const input = await json(request, 32768, 'MCP 请求格式不正确')
    if (input.method === 'tools/call' && admission.busy()) {
      reply.header('Retry-After', '5')
      check(false, '服务繁忙，请稍后重试', 503)
    }
    const message = published
      ? await publishedMessage(store, path, req.headers, input, request.mira.signal)
      : await gatewayMessage(store, path, req.headers, input)
    reply.header('X-Mira-Call', message.call)
    reply.code(message.status).send(message.body)
  } catch (error) {
    const result = gatewayFailure(error)
    if (result.status === 401 && publishedRoute(path))
      reply.header('WWW-Authenticate', 'Bearer realm="Mira MCP"')
    reply.code(result.status).send(result.body)
  }
}
