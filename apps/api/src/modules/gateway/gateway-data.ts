import type { Store } from '../../infrastructure/storage/store.ts'
import type { Member } from '@mira/contracts/identity'
import {
  eligible,
  gatewayCaps,
  gatewayPath,
  gatewayPeople,
  type Enterprise,
  type GatewayApp,
  type GatewayCap,
  type GatewayEvent,
  type GatewayGrant,
  type GatewayLimit,
  type GatewayUsage,
  type GatewayPreview,
  type GatewayReceipt,
  type GatewaySpace,
  type Principal,
} from '@mira/domain/gateway'
import { allow, check, fingerprint, uid } from '@mira/runner/guards'
import { gatewayAvailable, gatewayTrust, namespace, trustRevision } from './gateway-trust.ts'
export { gatewayAvailable }
export const day = 86_400_000
export const accessOf = (member: Member) => member.access || member.id
export function responsible(member: Member | undefined, access: string) {
  return !!member && !member.digital && member.role !== 'member' && accessOf(member) === access
}
export function assigned(space: GatewaySpace, person: Member, role: 'reviewers' | 'approvers') {
  return (
    !person.digital && space[role].includes(person.id) && responsible(person, space.memberships[person.id])
  )
}
export function getSpace(store: Store, team: string): GatewaySpace {
  const trust = gatewayTrust(team)
  const boundary = trust ? trustRevision(trust) : undefined
  const row = store.db.prepare('SELECT body FROM gatewaySpaces WHERE team=?').get(namespace(team))
  if (row) {
    const saved: GatewaySpace = JSON.parse(String(row.body))
    if (saved.boundary === boundary) {
      const target = saved.versions.find((v) => v.version === saved.current)
      if (!target || (target.retire && target.retire <= Date.now()))
        saved.current = saved.versions.at(-1)!.version
      return saved
    }
  }
  return {
    team,
    boundary,
    enabled: false,
    enterprise: trust?.tenant || 'east',
    department: '门店运营',
    owner: '',
    ownerAccess: '',
    epoch: 0,
    reviewers: [],
    approvers: [],
    memberships: {},
    paused: [],
    limits: {
      inventory: { minute: 120, concurrent: 12, daily: 2000 },
      finance: { minute: 60, concurrent: 6, daily: 1000 },
    },
    versions: [{ version: 1, at: 0, retire: 0, affected: [] }],
    current: 1,
    apps: [],
    grants: [],
  }
}
export function saveSpace(store: Store, space: GatewaySpace) {
  store.db
    .prepare(
      'INSERT INTO gatewaySpaces(team,body) VALUES(?,?) ON CONFLICT(team) DO UPDATE SET body=excluded.body',
    )
    .run(namespace(space.team), JSON.stringify(space))
}
export function corporateLimit(store: Store, enterprise: Enterprise, next?: GatewayLimit): GatewayLimit {
  // Reserved namespace cannot match a team ID. The operator sets one shared budget across teams.
  const key = namespace('enterprise:' + enterprise)
  if (next)
    store.db
      .prepare(
        'INSERT INTO gatewaySpaces(team,body) VALUES(?,?) ON CONFLICT(team) DO UPDATE SET body=excluded.body',
      )
      .run(key, JSON.stringify(next))
  const row = store.db.prepare('SELECT body FROM gatewaySpaces WHERE team=?').get(key)
  return row ? JSON.parse(String(row.body)) : { minute: 300, concurrent: 30, daily: 10000 }
}
export function gatewayUsage(
  store: Store,
  enterprise: string,
  team?: string,
  service?: string,
  app?: string,
): GatewayUsage {
  const now = Date.now()
  const args: string[] = []
  let scope = ''
  for (const [name, value] of [
    ['team', team],
    ['service', service],
    ['app', app],
  ] as const) {
    if (value) {
      scope += ' AND ' + name + '=?'
      args.push(value)
    }
  }
  const row = store.db
    .prepare(
      'SELECT count(*) AS total,sum(CASE WHEN at>? THEN 1 ELSE 0 END) AS recent,' +
        'sum(CASE WHEN untilTime>? THEN 1 ELSE 0 END) AS active FROM gatewayCalls WHERE at>? AND enterprise=?' +
        scope,
    )
    .get(now - 60000, now, now - day, namespace(enterprise), ...args)!
  return { total: Number(row.total), recent: Number(row.recent), active: Number(row.active) }
}
export function gatewayEvent(store: Store, team: string, entry: Omit<GatewayEvent, 'id' | 'at' | 'team'>) {
  const event: GatewayEvent = { ...entry, team, at: Date.now(), id: uid() }
  store.db
    .prepare('INSERT INTO gatewayEvents VALUES(?,?,?,?)')
    .run(event.id, namespace(team), event.at, JSON.stringify(event))
}
export function gatewayEvents(store: Store, team: string, call?: string): GatewayEvent[] {
  const rows = call
    ? store.db
        .prepare(
          "SELECT body FROM gatewayEvents WHERE team=? AND json_extract(body,'$.call')=? ORDER BY rowid DESC LIMIT 100",
        )
        .all(namespace(team), call)
    : store.db
        .prepare('SELECT body FROM gatewayEvents WHERE team=? ORDER BY at DESC,rowid DESC LIMIT 100')
        .all(namespace(team))
  return rows.map((row) => JSON.parse(String(row.body)))
}

export type BusinessReceipt = GatewayReceipt & {
  operation: string
  code: string
  from: number
  to: number
  orderRevision: number
  actor: string
}
export function receipts(store: Store, team: string): BusinessReceipt[] {
  if (gatewayTrust(team)) return []
  return store.db
    .prepare('SELECT body FROM gatewayReceipts WHERE team=? ORDER BY rowid DESC')
    .all(team)
    .map((row) => JSON.parse(String(row.body)))
}
export function saveReceipt(store: Store, team: string, item: BusinessReceipt) {
  store.db
    .prepare(
      'INSERT INTO gatewayReceipts VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
    )
    .run(item.id, team, item.app, item.grant, item.operation, JSON.stringify(item))
}
export function gatewaySchema(id: GatewayCap, version: number) {
  const key = version >= 3 && id === 'lookup_stock' ? 'sku' : 'code'
  const code = { type: 'string', pattern: '^[A-Z][0-9]{2}$', description: '本店商品编号' }
  const operation = {
    type: 'string',
    pattern: '^[a-zA-Z0-9_-]{8,64}$',
    description: '本应用唯一的业务请求编号',
  }
  const properties =
    id === 'receipt_status'
      ? { receipt: { type: 'string', pattern: '^[a-zA-Z0-9_-]{16}$' }, operation }
      : id === 'adjust_price'
        ? {
            code,
            price: { type: 'integer', minimum: 1, maximum: 10000, description: '目标单价（分）' },
            operation,
          }
        : id === 'lookup_expense'
          ? {}
          : { [key]: code }
  return {
    type: 'object' as const,
    properties,
    required: id === 'receipt_status' ? [] : Object.keys(properties),
    additionalProperties: false,
    ...(id === 'receipt_status' ? { minProperties: 1, maxProperties: 1 } : {}),
  }
}
export const skillUri = 'skill://mira/finance-check/SKILL.md'
export const skillText =
  '---\nname: finance-check\ndescription: 财务核验\n---\n\n仅按已批准的商品范围核验。只向接收人返回获准的字段。'
export const policyText = '交接时登记日期、负责人、事项和进度。'
export const gatewayUris = {
  handbook: 'mira://inventory/handbook',
  attachment: 'mira://inventory/receipt/A01',
  finance_skill: skillUri,
}
export function definition(cap: GatewayCap, version: number) {
  const meta = gatewayCaps[cap]
  return fingerprint([
    cap,
    meta,
    meta.kind === '工具' ? gatewaySchema(cap, version) : null,
    cap === 'finance_skill' ? skillText : cap === 'handbook' ? policyText : null,
  ])
}
export function definitions(caps: GatewayCap[], version: number) {
  return Object.fromEntries(caps.map((cap) => [cap, definition(cap, version)]))
}
export function grantSummary(grant: GatewayGrant) {
  return [
    grant.state,
    'v' + grant.version,
    'r' + grant.revision,
    grant.expires,
    grant.listed.join(','),
    grant.approved.join(','),
  ].join(' / ')
}

// Simulated enterprise directory. These permissions are an upper bound, independent of an app's grants.
export function disabledPrincipal(space: GatewaySpace, principal: Principal) {
  return (
    space.paused.includes(principal) ||
    (principal === 'personal' && (space.paused.includes('post') || space.paused.includes('wang')))
  )
}
export function ownerValid(members: Member[], id: string, access: string) {
  return responsible(
    members.find((m) => m.id === id),
    access,
  )
}
export function grantStatus(
  space: GatewaySpace,
  g: GatewayGrant,
  app: GatewayApp,
  members: Member[],
  now: number,
) {
  if (g.state === 'revoked') return '已收回'
  if (g.state === 'denied') return '已驳回'
  if (g.state === 'replaced') return '已替换'
  if (g.expires <= now) return '已到期'
  if (app.disabled) return '应用已停用'
  if (disabledPrincipal(space, g.principal)) return '身份已停用'
  if (!ownerValid(members, app.owner, app.access) || !ownerValid(members, g.applicant, g.access))
    return '责任人失效'
  if (g.state === 'pending') {
    if (g.replaces && space.grants.find((old) => old.id === g.replaces)?.revision !== g.previousRevision)
      return '原授权已变更'
    return '待审批'
  }
  if (!space.enabled || !gatewayAvailable()) return '入口已关闭'
  if (!ownerValid(members, space.owner, space.ownerAccess)) return '服务负责人失效'
  const version = space.versions.find((v) => v.version === g.version)
  if (!version || (version.retire && version.retire <= now)) return '版本已下线'
  return '生效中'
}
export function approvedNow(g: GatewayGrant, list = false) {
  const allowed = eligible(g)
  return (list ? g.listed : g.approved).filter(
    (cap) => allowed.includes(cap) && g.definitions[cap] === definition(cap, g.version),
  )
}
export function dataRange(g: GatewayGrant) {
  if (!g.approved.length) return '未获数据使用权'
  if (g.binding) {
    if (g.receiver === 'progress') return '仅办理状态'
    if (g.receiver === 'conclusion') return '仅核对结论'
    if (g.binding.audience === 'partner') return '仅本供应商商品编号与状态'
    const fields = []
    if (g.approved.includes('lookup_stock')) fields.push('商品编号、库存与状态')
    if (g.approved.includes('lookup_cost')) fields.push('商品编号、核对结论与成本')
    if (g.approved.includes('lookup_expense')) fields.push('本人费用状态')
    return fields.join('，')
  }
  if (g.receiver === 'progress') return '仅办理状态'
  if (g.receiver === 'conclusion') return '仅核对结论'
  const fields: string[] = []
  if (g.approved.includes('lookup_stock'))
    fields.push(g.principal === 'supplier' ? '仅本供应商商品状态' : '库存与状态')
  if (g.approved.includes('lookup_cost')) fields.push('核对结论与成本')
  if (g.approved.includes('lookup_expense')) fields.push('本人费用状态')
  if (g.approved.includes('attachment')) fields.push('本店签收单')
  if (g.approved.includes('adjust_price')) fields.push('单件调价申请')
  if (g.approved.includes('receipt_status')) fields.push('本应用回执')
  if (!fields.length) return '仅获准的目录与资料'
  return (gatewayPeople[g.principal].store === 'B' ? '乙店' : '甲店') + ' · ' + fields.join('、')
}
export function preview(
  space: GatewaySpace,
  g: GatewayGrant,
  app: GatewayApp,
  members: Member[],
  now: number,
): GatewayPreview {
  const status = grantStatus(space, g, app, members, now)
  const valid = status === '生效中'
  const listedLimit = valid ? approvedNow(g, true) : []
  const approvedLimit = valid ? approvedNow(g) : []
  const ceiling =
    valid && g.binding
      ? { listed: listedLimit, approved: approvedLimit, range: dataRange({ ...g, approved: approvedLimit }) }
      : undefined
  const checked = !!g.verified && !!g.verifiedScope && (g.verifiedUntil ?? 0) > now
  const flags: string[] = []
  if (!ownerValid(members, app.owner, app.access)) flags.push('无人负责')
  if (g.state === 'active' && (g.lastUsed || g.reviewed || g.at) < now - 30 * day)
    flags.push('闲置超过 30 天')
  if (
    g.approved.length > approvedNow(g).length ||
    (ceiling && checked && g.approved.some((cap) => !g.verifiedScope?.includes(cap))) ||
    (g.state === 'active' && disabledPrincipal(space, g.principal))
  )
    flags.push('超出职责')
  if (g.expires <= now + 7 * day && g.expires > now) flags.push('即将到期')
  const verified = (cap: GatewayCap) => !g.binding || (checked && g.verifiedScope?.includes(cap))
  const listed = listedLimit.filter(verified)
  const approved = approvedLimit.filter(verified)
  return {
    id: g.id,
    status,
    flags,
    listed,
    approved,
    ceiling,
    range: !valid
      ? '暂无生效数据范围'
      : ceiling && !checked
        ? g.verified
          ? '核验已过期，待重新核验'
          : '待企业客户端核验'
        : dataRange({ ...g, approved }),
    endpoint: gatewayPath(space.team, g.service, g.version),
    migration: g.listed.filter((cap) => g.definitions[cap] !== definition(cap, space.current)),
  }
}
export type GatewayContext = {
  space: GatewaySpace
  app: GatewayApp
  grant: GatewayGrant
  members: Member[]
  version: number
  receiptOnly: boolean
  scope?: GatewayCap[]
}
export function authorize(store: Store, team: string, id: string, version: number): GatewayContext {
  const space = getSpace(store, team)
  const grant = space.grants.find((g) => g.id === id)
  const app = space.apps.find((a) => a.id === grant?.app)
  allow(
    gatewayAvailable() && space.enabled && grant && app && space.versions.some((v) => v.version === version),
    '接入授权不可用，请联系服务负责人',
  )
  const members = store.space(space.owner, team).team.members
  const status = grantStatus(space, grant, app, members, Date.now())
  const receiptOnly = status === '版本已下线' || grant.version !== version
  allow(status === '生效中' || status === '版本已下线', '授权已失效，请重新申请')
  if (receiptOnly)
    allow(
      approvedNow(grant).includes('receipt_status') &&
        receipts(store, team).some((r) => r.grant === id && r.version === version),
      '该版本已下线，请迁移后重试',
    )
  return { space, grant, app, members, version, receiptOnly }
}
export function accessible(ctx: GatewayContext, cap: GatewayCap, listing = false) {
  return (
    (!ctx.scope || ctx.scope.includes(cap)) &&
    (!ctx.receiptOnly || cap === 'receipt_status') &&
    approvedNow(ctx.grant, listing).includes(cap)
  )
}
export function assertCap(ctx: GatewayContext, cap: GatewayCap) {
  check(accessible(ctx, cap), '该操作不在当前授权范围内，请联系应用负责人', 403)
}
