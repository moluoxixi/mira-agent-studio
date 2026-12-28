import { toolSchema } from '@mira/domain/tool-spec'
import { allow, check, AppError, uid } from '../../domain/core.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { callBusiness, validateOperation } from '../mcp/public.ts'
import { directory, boundary, verifyApplication, businessAuthorization } from './server-trust.ts'
import { checkAccess, destination } from './server-access.ts'
import { protocols } from './gateway-mcp.ts'

export function publishedRoute(path: string) {
  const match = /^\/api\/mcp\/([\w-]{1,64})\/svc-([\w-]{1,64})\/v([1-9]\d{0,8})$/.exec(path)
  if (!match) return
  const c = directory(match[1])
  if (!c) return
  return { team: match[1], server: match[2], v: Number(match[3]), origin: c.origin }
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
function validId(id: unknown) {
  return (typeof id === 'string' && id.length <= 256) || Number.isSafeInteger(id)
}

// Stateless, machine-only JSON responses. Credentials and business results are
// intentionally absent from the team audit, even for rejected calls.
export async function publishedMessage(
  store: Workspace,
  path: string,
  headers: Record<string, unknown>,
  packet: Record<string, unknown>,
  cancel: AbortSignal,
) {
  const route = publishedRoute(path)
  check(route, '此服务未开放', 404)
  const config = directory(route.team)
  check(config, '此服务未开放', 404)
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(15000)])
  const call = uid()
  const proof = await verifyApplication(config, path, headers, signal)
  const stamp = boundary(config, proof.app)
  function current(reserve = false) {
    signal.throwIfAborted()
    allow(Date.now() < proof.until, '身份已过期')
    return checkAccess(store, route!.team, route!.server, route!.v, proof.grant, proof.app.id, stamp, reserve)
  }
  const { s, g, b, team } = current()
  const { method, id, params = {} } = packet
  const success = (result: unknown) => ({ call, status: 200, body: { jsonrpc: '2.0', id, result } })
  const error = (code: number, message: string) => ({
    call,
    status: 200,
    body: { jsonrpc: '2.0', id: validId(id) ? id : null, error: { code, message } },
  })
  if (packet.jsonrpc !== '2.0' || typeof method !== 'string' || !object(params))
    return error(-32600, '请求格式不正确')
  if (id === undefined && method.startsWith('notifications/')) return { call, status: 202, body: undefined }
  if (!validId(id)) return error(-32600, '请提供请求编号')
  if (method === 'initialize') {
    if (typeof params.protocolVersion !== 'string') return error(-32602, '请提供协议版本')
    return success({
      protocolVersion: protocols.includes(params.protocolVersion) ? params.protocolVersion : protocols[0],
      capabilities: { tools: {} },
      serverInfo: { name: s.name, version: String(s.v) },
    })
  }
  if (method === 'ping') return success({})
  const visible = g.tools.filter((name) => proof.scope.includes(name))
  if (method === 'tools/list') {
    if (params.cursor !== undefined) return error(-32602, '没有后续分页')
    return success({
      tools: visible.map((name) => {
        const linked = destination(store, team, s, b, name)
        allow(linked)
        return {
          name,
          description: linked.cap.desc,
          inputSchema: toolSchema(linked.api.spec),
          annotations: { readOnlyHint: true },
        }
      }),
    })
  }
  if (method !== 'tools/call') return error(-32601, '此服务只开放已授权的工具')
  const name = params.name
  if (typeof name !== 'string' || !visible.includes(name)) return error(-32602, '没有匹配的已授权工具')
  const args = params.arguments === undefined ? {} : params.arguments
  if (!object(args)) return error(-32602, '工具参数需要是对象')
  const linked = destination(store, team, s, b, name)
  allow(linked)
  try {
    validateOperation(linked.cap, args)
  } catch {
    return error(-32602, '调用参数与工具定义不匹配')
  }
  const audit = (action: string) =>
    store.audit(team.id, {
      at: Date.now(),
      by: b.name,
      action,
      target: s.name,
      detail: [call, g.id, 'v' + s.v, name].join(' · '),
    })
  store.atomic(() => {
    current(true)
    audit('外部 MCP 请求')
  })
  await store.control?.flush()
  current()
  try {
    const { headers: auth, expires } = await businessAuthorization(
      config,
      proof,
      linked.route,
      call,
      args,
      signal,
    )
    const recheck = () => {
      current()
      allow(Date.now() < expires, '短期业务授权已过期')
    }
    const result = await callBusiness(linked.api, linked.ep, auth, args, undefined, signal, recheck)
    store.atomic(() => {
      recheck()
      audit('外部 MCP 查询完成')
    })
    await store.control?.flush()
    recheck()
    return success(result)
  } catch (e) {
    store.atomic(() => audit('外部 MCP 查询未交付'))
    await store.control?.flush()
    if (e instanceof AppError && e.status === 403) throw new AppError('本次调用授权已失效', 403)
    if (signal.aborted) throw new AppError('请求已取消或超时', 503)
    return success({
      isError: true,
      content: [{ type: 'text', text: '本次查询没有可交付的结果，请联系服务负责人核对业务连接。' }],
    })
  }
}
