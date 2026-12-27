import { can, post, requestId } from '../../../utils/request/platform.ts'
import { policyPath, gatewayStatusPath, reviewReadPath, reviewDecisionPath } from './api.ts'
import { managementFor, ruleWarning, type Policy } from './approval.ts'
export type Query = {
  op: string
  version?: number
  rules?: Policy['rules']
  tools?: Policy['tools']
  digest?: string
}
function validate(data: Policy & { state?: string }) {
  if (data.state === 'unconfigured') throw Error('授权网关尚未配置，请联系企业管理员登记后刷新。')
  const management = data.management
  if (!Array.isArray(management)) throw Error('请刷新并重新核对当前账号的管理职责。')
  const allowed = managementFor(can)
  const rights = allowed.filter((r) => management.includes(r))
  if (!rights.length) throw Error('当前账号没有管理职责，请联系管理员核对企业授权。')
  data.management = rights
  if (!rights.some((r) => r.startsWith('policy.')))
    Object.assign(data, { version: 0, rules: [], pending: null, packages: [], usage: [], measurements: [] })
  if (!rights.some((r) => r.startsWith('tools.')))
    Object.assign(data, { toolVersion: 0, tools: [], eligible: [], pendingTools: null })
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
  )
}

import { checkedPolicy, type ActionPolicy } from '@mira/contracts/tool-policy'

export type OrderCheck = {
  state: 'pending'
  callId: string
  actor: string
  scope: string
  purpose: string
  serviceId: string
  name: string
  toolVersion: number
  version: number
  policy: ActionPolicy
  args: { sku: string; quantity: number }
  votes: number
  reviewed: boolean
  expiresMs: number
  digest: string
}
export async function reviewDetails(callId: string) {
  const item = await post<OrderCheck>(reviewReadPath, { callId })
  if (
    item?.state !== 'pending' ||
    item.callId !== callId ||
    !item.actor ||
    !item.digest ||
    !item.name ||
    !item.serviceId ||
    !item.args?.sku ||
    !Number.isSafeInteger(item.args.quantity) ||
    item.args.quantity < 1 ||
    !Number.isSafeInteger(item.version) ||
    !Number.isSafeInteger(item.toolVersion) ||
    !Number.isSafeInteger(item.expiresMs) ||
    ![0, 1, 2].includes(item.votes) ||
    typeof item.reviewed !== 'boolean' ||
    item.policy?.action !== 'stock.submit' ||
    !checkedPolicy(item.policy) ||
    item.policy.reviews !== 2
  )
    throw Error('无法核实原单内容，请按原单号重新查询。')
  return item
}
export async function reviewDecision(item: OrderCheck, decision: 'approved' | 'rejected') {
  if (item.reviewed || item.votes >= 2 || item.expiresMs <= Date.now())
    throw Error('该单当前无法复核，请按原单号刷新。')
  const { callId, digest, votes: expectedRevision } = item
  const command = { requestId: requestId(), callId, digest, expectedRevision, decision }
  type Confirmation = {
    state: string
    callId: string
    decision: string
    digest: string
    requestId: string
    votes: number
  }
  const reply = await post<Confirmation>(reviewDecisionPath, command).catch(() =>
    post<Confirmation>(reviewReadPath, { requestId: command.requestId }),
  )
  if (
    reply.state !== 'reviewed' ||
    reply.callId !== callId ||
    reply.decision !== decision ||
    reply.digest !== digest ||
    reply.requestId !== command.requestId ||
    reply.votes !== expectedRevision + 1
  )
    throw Error('暂未核实复核结果，请按原单号刷新后确认。')
  return reply
}
