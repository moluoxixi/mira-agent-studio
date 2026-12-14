import { gatewayAvailable } from '../gateway-data.ts'
import { gatewayTrust } from '../gateway-trust.ts'
import { gatewayMessage, gatewayFailure, protocols } from '../gateway-mcp.ts'
import { allow, check } from '../core.ts'
import { json, reply } from './common.ts'
import type { HandlerContext } from './types.ts'
import type { Store } from '../store.ts'
import type { Admission } from '../admission.ts'

export function mcp(store: Store, admission: Admission) {
  return async (c: HandlerContext) => {
    const req = c.env.incoming,
      path = c.req.path
    try {
      check(
        gatewayAvailable() && /^\/api\/mcp\/[\w-]+\/(inventory|finance)\/v[1-9]\d*$/.test(path),
        '该服务未开放',
        404,
      )
      const trust = gatewayTrust(path.split('/')[3])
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
      check(req.method === 'POST', '此端点只支持 POST', 405)
      const protocol = req.headers['mcp-protocol-version']
      check(!protocol || (typeof protocol === 'string' && protocols.includes(protocol)), '不支持此协议版本')

      const input = await json(c, 32768, 'MCP 请求格式不正确')
      if (input.method === 'tools/call' && admission.busy()) {
        c.env.outgoing.setHeader('Retry-After', '5')
        check(false, '服务繁忙，请稍后重试', 503)
      }
      const message = await gatewayMessage(store, path, req.headers, input)
      c.env.outgoing.setHeader('X-Mira-Call', message.call)
      return reply(message.body, message.status)
    } catch (error) {
      const result = gatewayFailure(error)
      return reply(result.body, result.status)
    }
  }
}
