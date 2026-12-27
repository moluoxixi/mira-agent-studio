import { smallJson } from '../../infrastructure/upstream.ts'
import type { Space, Action } from '@mira/domain/types'
import type { Endpoint } from '@mira/domain/web'
import type { ApiBinding, ApiField } from '@mira/contracts/authoring'
import { toolIssue, toolSchema } from '@mira/domain/tool-spec'
import { allow, check, credential, fingerprint, text } from '../../domain/core.ts'
import { cleanSpec } from './tool-spec.ts'

export function bindTool(team: Space, ep: Endpoint | undefined, x: Action): ApiBinding {
  allow(
    ep?.team === team.id && ep.kind === 'business' && ep.at === x.sourceAt,
    '请选择已登记的业务接口，连接变化后需要重新核对',
  )
  check(x.confirmed === true, '请核对原始文档、输入和返回字段')
  const spec = cleanSpec(x.spec)
  const problem = toolIssue(spec)
  check(!problem, problem)
  check(
    ep.method === spec.method && new URL(ep.url).pathname === spec.path,
    '接口方法或路径与已登记的连接不一致',
  )
  if (spec.method === 'POST') {
    allow(ep.target, '写入必须使用用户或岗位授权连接')
    check(
      spec.inputs.every((f) => f.name !== 'operationId' && f.field !== 'operationId'),
      '操作编号由系统提供，请移除同名输入',
    )
    check(
      ['operationId', 'status', 'receipt'].every((name) =>
        spec.outputs.some((o) => o.name === name && o.required && o.type === 'string'),
      ),
      '写入接口必须将下列文本字段标为必须返回项，包含 operationId、status 和 receipt，以便核对回执',
    )
  }
  if (!ep.target)
    check(
      spec.inputs.length && spec.inputs.every((f) => f.type !== 'boolean'),
      '公开接口必须明确使用可核对的编号',
    )
  const prior = team.services.find((s) => s.source === ep.id)
  if (prior)
    check(prior.api && x.id === prior.id && x.at === prior.at, '当前工具已更新，请回到工具列表核对版本', 409)
  else check(!x.id, '请为另一连接新建工具，不能覆盖原工具')
  return { spec, sourceAt: ep.at, version: (prior?.api?.version || 0) + 1 }
}

export function businessSchema(binding: ApiBinding) {
  const { spec } = binding
  // Include output mapping, method and connector revision in the capability
  // fingerprint. Labels can change independently of an Agent's grant.
  return { ...toolSchema(spec), 'x-mira-contract': fingerprint(binding) }
}

function output(row: unknown, f: ApiField) {
  let value = row
  for (const token of f.field.split('.')) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, token)) {
      value = undefined
      break
    }
    value = (value as Record<string, unknown>)[token]
  }
  if (value == null && !f.required) return undefined
  check(
    f.type === 'integer'
      ? Number.isSafeInteger(value)
      : f.type === 'number'
        ? typeof value === 'number' && Number.isFinite(value)
        : typeof value === f.type,
    '返回字段与登记的类型不符，请核对接口定义',
    502,
  )
  if (typeof value === 'string')
    check(value.length <= 8000 && !credential.test(value), '响应字段过长或含有凭据', 502)
  return value
}

// The transport URL and method come exclusively from the connector. Tool
// arguments never supply an address, path, credential or request headers.
export async function callBusiness(
  binding: ApiBinding,
  ep: Endpoint,
  headers: Record<string, string>,
  args: Record<string, unknown>,
  operationId: string | undefined,
  signal: AbortSignal,
  recheck: () => void,
) {
  const { spec } = binding
  const url = new URL(ep.url)
  allow(
    ep.kind === 'business' &&
      ep.at === binding.sourceAt &&
      spec.method === ep.method &&
      spec.path === url.pathname,
    '连接已变更，请更新工具并重新授权',
  )
  const fields = Object.fromEntries(
    spec.inputs.filter((f) => Object.hasOwn(args, f.name)).map((f) => [f.field, args[f.name]]),
  )
  let request: RequestInit
  if (spec.method === 'GET') {
    for (const [k, v] of Object.entries(fields)) url.searchParams.set(k, String(v))
    check(url.href.length <= 4096, '查询参数过长')
    request = { method: 'GET', headers }
  } else {
    allow(ep.target && operationId, '写入工具需经过正式任务与回执流程')
    request = {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': text(operationId, 128) },
      body: JSON.stringify({ ...fields, operationId }),
    }
  }
  signal.throwIfAborted()
  recheck()
  const r = await fetch(url, { ...request, redirect: 'error', signal })
  const result = await smallJson(r, 512000)
  recheck()
  check(result && typeof result === 'object' && !Array.isArray(result), '接口应返回 JSON 对象', 502)
  const structuredContent = Object.fromEntries(
    spec.outputs.map((f) => [f.name, output(result, f)]).filter(([, v]) => v !== undefined),
  )
  const rendered = JSON.stringify(structuredContent)
  check(rendered.length <= 12000 && Object.keys(structuredContent).length, '返回字段为空或过长', 502)
  if (spec.method === 'POST')
    check(structuredContent.operationId === operationId, '业务回执编号未匹配，请人工核对', 409)
  return { structuredContent, content: [{ type: 'text' as const, text: rendered }] }
}
