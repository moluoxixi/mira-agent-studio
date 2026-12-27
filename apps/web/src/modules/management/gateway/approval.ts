import { actionPolicies, actionPolicy } from '@mira/contracts/tool-policy'

const gatewayRights = ['tools.manage', 'tools.review', 'policy.manage', 'policy.review'] as const
export type GatewayRight = (typeof gatewayRights)[number]
export const gatewayPermissions = [
  'enterprise.admin',
  'enterprise.review',
  ...gatewayRights.map((r) => 'enterprise.' + r),
]
export function managementFor(can: (key: string) => boolean) {
  return gatewayRights.filter((right) => {
    const duty = right.endsWith('.manage') ? '.manage' : '.review'
    if (can('enterprise.tools' + duty) || can('enterprise.policy' + duty)) return can('enterprise.' + right)
    return can(duty === '.manage' ? 'enterprise.admin' : 'enterprise.review')
  })
}
export type Rule = {
  mode: string
  action: string
  adapter: string
  digest: string
  enabled: boolean
  reuseMode: 'A' | 'C'
  readReuseSeconds: number
  writeReuseSeconds: number
  writeReuse: boolean
  coalesceReads: boolean
  evidenceReuseSeconds: number
  refreshSeconds?: number
}
export type Opening = {
  mode: string
  tool: string
  version: number
  enabled: boolean
  fields: string[]
  lookupOnly?: boolean
  clients: string[]
}
const progress = ['operationId', 'status', 'revision']
export const availableReceiptFields = (fields: string[]) => fields.filter((key) => !progress.includes(key))
export const changeReceiptScope = (all: string[], selected: string[], lookupOnly: boolean) =>
  all.filter((key) => progress.includes(key) || (!lookupOnly && selected.includes(key)))
type Usage = {
  channel: 'external' | 'internal' | 'reconcile'
  sent: number
  received: number
  unconfirmed: number
  cacheHits: number
  merged: number
  rotations: number
}
export type Policy = {
  management: GatewayRight[]
  usage: Usage[]
  measurements: { kind: string; count: number }[]
  checks?: { login: boolean; mcp: boolean; warehouse: boolean; writeReuse: boolean }
  allowWriteReuse: boolean
  upgradeRequired: boolean
  remoteStock?: string
  holderBound?: boolean
  rotateReads: boolean
  rules: Rule[]
  version: number
  issuer: string
  resource: string
  client: string
  toolVersion: number
  tools: Opening[]
  eligible: Pick<Opening, 'mode' | 'tool' | 'clients' | 'fields'>[]
  pendingTools: null | { digest: string; version: number; tools: Opening[]; author: string }
  pending: null | { digest: string; version: number; rules: Rule[]; author: string }
  packages: { name: string; digest: string; installed: boolean }[]
}
export const write = (r: Pick<Rule, 'action'>) =>
  !Object.hasOwn(actionPolicies, r.action) || actionPolicy(r.action).effect === 'write'
const windowValid = (value: number) => Number.isInteger(value) && value >= 0 && value <= 300
const policyFields = new Set([
  'mode',
  'action',
  'adapter',
  'digest',
  'enabled',
  'reuseMode',
  'readReuseSeconds',
  'writeReuseSeconds',
  'writeReuse',
  'coalesceReads',
  'evidenceReuseSeconds',
  'refreshSeconds',
])
export function ruleWarning(r: Rule) {
  if (
    !r ||
    (r.reuseMode !== 'A' && r.reuseMode !== 'C') ||
    Object.keys(r).some((key) => !policyFields.has(key)) ||
    !['portal', 'machine', 'user', 'position', 'delegated', 'reconcile'].includes(r.mode) ||
    !['stock.read', 'stock.submit', 'stock.receipt', 'stock.cancel'].includes(r.action) ||
    !['oauth', 'existing', 'exchange', 'enterprise', 'machine'].includes(r.adapter) ||
    !r.digest ||
    [r.enabled, r.coalesceReads, r.writeReuse].some((value) => typeof value !== 'boolean')
  )
    return '复用策略含旧版或未知字段，请按现行范围重新核对'
  if (![r.readReuseSeconds, r.writeReuseSeconds, r.evidenceReuseSeconds].every(windowValid))
    return '请将复用时长设为 0 到 300 之间的整数秒'
  if (
    r.refreshSeconds !== undefined &&
    (!Number.isInteger(r.refreshSeconds) || r.refreshSeconds < 10 || r.refreshSeconds > 300)
  )
    return '续签期限须为 10 到 300 之间的整数秒'
  if (write(r)) {
    if (r.coalesceReads || r.readReuseSeconds || r.evidenceReuseSeconds)
      return '写入不能使用读复用或并发合并，请关闭后再提交'
    if (r.writeReuse ? r.adapter !== 'existing' || r.writeReuseSeconds < 1 : r.writeReuseSeconds !== 0)
      return '写入复用需选择企业保管并设置复用时长'
  } else if (r.writeReuse || r.writeReuseSeconds) return '请先关闭写入复用'
  if (
    ['position', 'delegated'].includes(r.mode) &&
    (r.readReuseSeconds || r.coalesceReads || r.evidenceReuseSeconds)
  )
    return '岗位凭据必须逐次获取，请关闭复用和并发合并'
  return ''
}
export function toolWarning(value: Pick<Opening, 'enabled' | 'clients'>) {
  return value.enabled && !value.clients.length ? '启用工具前，请选择至少一个已登记的应用' : ''
}
