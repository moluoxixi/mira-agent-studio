// The sandbox has its own directory. None of these identifiers refer to real Mira users or jobs.
export const enterprises: Record<string, string> = { east: '东区企业', west: '西区企业' }
export type Enterprise = string
export const gatewayServices = { inventory: '库存与订单', finance: '财务核对' }
export type GatewayService = keyof typeof gatewayServices
export const audiences = { internal: '内部团队', named: '指定应用', partner: '合作企业' }
export type Audience = keyof typeof audiences
export const receivers = { self: '实际主体', progress: '小王 · 仅进度', conclusion: '小林 · 仅结论' }
export type Receiver = keyof typeof receivers
export const gatewayPurposes = {
  query: '本人查询',
  delegate: '个人委托',
  position: '岗位工作',
  sync: '无人值守同步',
  public: '公共资料',
}
export const gatewayPeople = {
  verified: { name: '企业授权身份', purpose: 'query', store: '', actor: 'VERIFIED' },
  wang: { name: '小王 · 甲店', purpose: 'query', store: 'A', actor: 'W01' },
  lin: { name: '小林 · 乙店', purpose: 'query', store: 'B', actor: 'L02' },
  finance: { name: '财务专员 · 甲店', purpose: 'query', store: 'A', actor: 'F01' },
  supplier: { name: '合作企业 · 供货商甲', purpose: 'query', store: 'A', actor: 'S01' },
  personal: { name: '小王委托小采 · 甲店', purpose: 'delegate', store: 'A', actor: 'W01', employee: 'P01' },
  post: { name: '小采 · 采购岗', purpose: 'position', store: 'A', actor: 'P01', employee: 'P01' },
  sync: { name: '库存同步服务', purpose: 'sync', store: 'A', actor: 'SYNC' },
  shared: { name: '固定共享账号', purpose: 'public', store: '', actor: 'PUBLIC' },
} as const
export type Principal = keyof typeof gatewayPeople
export const gatewayCaps = {
  lookup_stock: { name: '商品查询', kind: '工具', desc: '按编码查本店可见的库存与状态' },
  lookup_cost: { name: '成本核对', kind: '工具', desc: '按编码核对获准的进货成本或结论' },
  lookup_expense: { name: '本人费用', kind: '工具', desc: '查询本人费用状态' },
  adjust_price: { name: '调价申请', kind: '工具', desc: '提交单件调价，独立审批前不写入' },
  receipt_status: { name: '回执核对', kind: '工具', desc: '按操作编号核对自己的执行状态' },
  handbook: { name: '公开制度', kind: '资源', desc: '门店交接规范' },
  attachment: { name: '订单附件', kind: '资源', desc: '下载本店已授权的签收单' },
  stock_prompt: { name: '盘点提示', kind: '提示模板', desc: '按门店复核库存' },
  finance_skill: { name: '财务核验', kind: 'Skill', desc: '获准的财务核对方法' },
} as const
export type GatewayCap = keyof typeof gatewayCaps
export const capabilityIds = Object.keys(gatewayCaps) as GatewayCap[]
export const gatewayKinds = { direct: '本机身份服务', gateway: '本机企业网关' }
export const gatewayVersions = [
  { version: 1, note: '库存、资料与回执查询。' },
  { version: 2, note: '保留原查询，新增调价申请。写操作需要重新申请授权。' },
  { version: 3, note: '商品查询改用商品编号 sku，需重新批准该项。其他能力沿用原授权。' },
]
export type GatewayLimit = { minute: number; concurrent: number; daily: number }
export type GatewayVersion = { version: number; at: number; retire: number; affected: string[] }
export type TrustedBinding = {
  id: string
  client: string
  label: string
  origin: string
  audience: Audience
  transport: keyof typeof gatewayKinds
  service: GatewayService
  purpose: keyof typeof gatewayPurposes
  receiver: Receiver
  caps: GatewayCap[]
}
export type GatewayApp = {
  client?: string
  id: string
  name: string
  owner: string
  access: string
  audience: Audience
  origin: Enterprise
  transport: keyof typeof gatewayKinds
  limit: GatewayLimit
  disabled: boolean
}
export type GatewayGrant = {
  binding?: TrustedBinding
  id: string
  app: string
  service: GatewayService
  principal: Principal
  receiver: Receiver
  applicant: string
  access: string
  at: number
  expires: number
  version: number
  requested: GatewayCap[]
  listed: GatewayCap[]
  approved: GatewayCap[]
  definitions: Partial<Record<GatewayCap, string>>
  revision: number
  state: 'pending' | 'active' | 'denied' | 'revoked' | 'replaced'
  replaces?: string
  previousRevision?: number
  verifiedScope?: GatewayCap[]
  verifiedUntil?: number
  reviewer?: string
  reviewed?: number
  verified?: number
  lastUsed?: number
}
export type GatewaySpace = {
  boundary?: string
  team: string
  enabled: boolean
  enterprise: Enterprise
  department: string
  owner: string
  ownerAccess: string
  epoch: number
  reviewers: string[]
  approvers: string[]
  memberships: Record<string, string>
  limits: Record<GatewayService, GatewayLimit>
  versions: GatewayVersion[]
  current: number
  apps: GatewayApp[]
  grants: GatewayGrant[]
  paused: Principal[]
}
export type GatewayEvent = {
  id: string
  at: number
  team: string
  action: string
  by: string
  decision: '允许' | '拒绝' | '限流' | '待核对'
  app?: string
  service?: GatewayService
  grant?: string
  call?: string
  version?: number
  revision?: number
  enterprise?: Enterprise
  principal?: Principal
  receiver?: Receiver
  capability?: GatewayCap
  reason?: string
  before?: string
  after?: string
  operation?: string
  ms?: number
}
export type GatewayReceipt = {
  id: string
  at: number
  grant: string
  app: string
  service: GatewayService
  principal: Principal
  version: number
  revision: number
  call: string
  expires: number
  status: 'pending' | 'approved' | 'rejected' | 'expired'
  reviewer?: string
  decided?: number
}
export type GatewayPreview = {
  id: string
  status: string
  flags: string[]
  listed: GatewayCap[]
  approved: GatewayCap[]
  range: string
  ceiling?: { listed: GatewayCap[]; approved: GatewayCap[]; range: string }
  endpoint: string
  migration: GatewayCap[]
}
export type GatewayUsage = { recent: number; active: number; total: number }
export type GatewayView = {
  usage: {
    enterprise?: GatewayUsage
    services: Partial<Record<GatewayService, GatewayUsage>>
    apps: Record<string, GatewayUsage>
  }
  trusted?: TrustedBinding[]
  space: GatewaySpace
  events: GatewayEvent[]
  previews: GatewayPreview[]
  receipts: (GatewayReceipt & { code?: string; from?: number; to?: number })[]
  members: { id: string; name: string; role: string }[]
  manage: boolean
  review: boolean
  business: boolean
  operator: boolean
  enterpriseLimit: GatewayLimit
  checkedAt: number
  available: boolean
  matched?: string[]
  trial?: { call: string; fields: string[]; receipt?: string }
  probe?: { tools: string[]; resources: string[]; call: string; verified: boolean }
}
export function gatewayPath(team: string, service: GatewayService, version: number) {
  return '/api/mcp/' + team + '/' + service + '/v' + version
}
export function gatewayOptions(service: GatewayService, version: number) {
  return capabilityIds.filter((id) => {
    if (id === 'adjust_price') return service === 'inventory' && version >= 2
    if (id === 'lookup_expense') return service === 'finance'
    return service === 'inventory' || ['lookup_cost', 'finance_skill', 'handbook'].includes(id)
  })
}

const businessRights: Record<Exclude<Principal, 'personal' | 'verified'>, GatewayCap[]> = {
  wang: ['handbook', 'lookup_stock', 'lookup_expense', 'attachment', 'stock_prompt'],
  lin: ['handbook', 'lookup_stock', 'stock_prompt', 'attachment'],
  finance: [
    'handbook',
    'lookup_stock',
    'lookup_cost',
    'finance_skill',
    'adjust_price',
    'receipt_status',
    'stock_prompt',
    'attachment',
  ],
  supplier: ['lookup_stock'],
  post: ['handbook', 'lookup_cost', 'adjust_price', 'receipt_status'],
  sync: ['lookup_stock'],
  shared: ['handbook'],
}
export function eligible(
  grant: Pick<GatewayGrant, 'service' | 'principal' | 'receiver' | 'version' | 'binding'>,
) {
  if (grant.principal === 'verified') return grant.binding?.caps || []
  const allowed =
    grant.principal === 'personal'
      ? businessRights.wang.filter((cap) => businessRights.post.includes(cap))
      : businessRights[grant.principal]
  return gatewayOptions(grant.service, grant.version).filter(
    (cap) =>
      allowed.includes(cap) && (grant.receiver === 'self' || ['lookup_cost', 'receipt_status'].includes(cap)),
  )
}

export type GatewayPanel = {
  mode: 'configure' | 'apply' | 'review' | 'limit' | 'publish' | 'trial'
  grant?: GatewayGrant
  app?: GatewayApp
  scope?: 'enterprise' | 'app' | 'service'
  service?: GatewayService
}
