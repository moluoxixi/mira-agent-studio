import { can, post, requestId } from '../../../utils/request/platform.ts'
import { policyPath, gatewayStatusPath, requestGatewayAdmin } from './api.ts'
import { managementFor, ruleWarning, type Policy } from './approval.ts'
export type Query = {
  op: string
  version?: number
  rules?: Policy['rules']
  tools?: Policy['tools']
  digest?: string
}
function validate(data: Policy & { state?: string }, platform = false) {
  if (data.state === 'unconfigured') throw Error('授权网关尚未配置，请联系企业管理员登记后刷新。')
  if (platform || 'management' in data) {
    if (!Array.isArray(data.management)) throw Error('请刷新并重新核对当前账号的管理职责。')
    const allowed = managementFor(platform ? can : () => true)
    const rights = allowed.filter((r) => data.management!.includes(r))
    if (!rights.length) throw Error('当前账号没有管理职责，请联系管理员核对企业授权。')
    data.management = rights
    if (!rights.some((r) => r.startsWith('policy.')))
      Object.assign(data, { version: 0, rules: [], pending: null, packages: [], usage: [], measurements: [] })
    if (!rights.some((r) => r.startsWith('tools.')))
      Object.assign(data, { toolVersion: 0, tools: [], eligible: [], pendingTools: null })
  }
  if (
    !Number.isInteger(data.version) ||
    !Number.isInteger(data.toolVersion) ||
    !Array.isArray(data.rules) ||
    !Array.isArray(data.eligible) ||
    !Array.isArray(data.tools) ||
    !Array.isArray(data.packages) ||
    !Array.isArray(data.usage) ||
    !Array.isArray(data.measurements) ||
    data.rules.some(ruleWarning) ||
    !data.tools.every((row) => row && Array.isArray(row.clients) && Array.isArray(row.fields))
  )
    throw Error('授权策略不完整或仍使用旧版规则。请管理员重新核对网关配置并完成复核后刷新。')
  return data
}
export async function platformPolicy(input: Query) {
  return validate(
    await post<Policy>(
      input.op === 'status' ? gatewayStatusPath : policyPath,
      input.op === 'status' ? {} : { ...input, requestId: requestId() },
    ),
    true,
  )
}
export async function legacyPolicy(input: Query) {
  return validate(await requestGatewayAdmin<Policy>(input))
}
