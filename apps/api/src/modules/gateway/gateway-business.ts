import { gatewayQueries } from './repository.generated.ts'
// No sockets or configurable endpoints. The local issuer and the simulated ERP have different
// audiences and separate token stores. Only synthetic orders are ever created in this namespace.
import { randomBytes } from 'node:crypto'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { allow, AppError, check, digest, fingerprint, uid } from '@mira/runner/guards'
import {
  assertCap,
  assigned,
  authorize,
  day,
  gatewayEvent,
  policyText,
  receipts,
  saveReceipt,
  skillText,
  type BusinessReceipt,
  type GatewayContext,
} from './gateway-data.ts'
import { gatewayPeople, type GatewayCap, type GatewaySpace } from '@mira/domain/gateway'
import type { Member } from '@mira/contracts/identity'

export type GatewayArgs = Record<string, unknown>
type Evidence = {
  enterprise: string
  team: string
  app: string
  service: string
  version: number
  grant: string
  actor: string
  employee?: string
  task: string
  purpose: string
  receiver: string
  revision: number
  epoch: number
  cap: GatewayCap
  call: string
  audience: string
}
type Permit = Evidence & { until: number; hash: string }
const downstream = new WeakMap<Workspace, Map<string, Permit>>()

// Isolated fault injection for in-process integration tests. No request can provide an adapter or a URL.
type Harness = {
  exchange?: (evidence: Readonly<Evidence>) => boolean
  received?: (evidence: Readonly<Evidence>) => void
  complete?: (evidence: Readonly<Evidence>) => Promise<void>
}
const harnesses = new WeakMap<Workspace, Harness>()
export function gatewayLab(store: Workspace, hooks: Harness) {
  harnesses.set(store, hooks)
  return () => harnesses.delete(store)
}
export function seedGatewayOrders(store: Workspace, space: GatewaySpace) {
  const insert = gatewayQueries(store.db).saveGatewayOrders
  const offset = space.enterprise === 'west' ? 50 : 0
  insert({
    team: space.team,
    storeId: 'A',
    code: 'A01',
    supplier: 'S01',
    stock: 16 + offset,
    price: 3600 + offset,
    status: '已入库',
    revision: 1,
  })
  insert({
    team: space.team,
    storeId: 'A',
    code: 'A02',
    supplier: 'S02',
    stock: 4 + offset,
    price: 5400 + offset,
    status: '备货中',
    revision: 1,
  })
  insert({
    team: space.team,
    storeId: 'B',
    code: 'A01',
    supplier: 'S02',
    stock: 29 + offset,
    price: 2800 + offset,
    status: '已签收',
    revision: 1,
  })
}
function evidence(ctx: GatewayContext, cap: GatewayCap, call: string): Evidence {
  const { grant, app, space } = ctx
  const identity = gatewayPeople[grant.principal]
  return {
    enterprise: space.enterprise,
    team: space.team,
    app: app.id,
    service: grant.service,
    version: ctx.version,
    grant: grant.id,
    actor: identity.purpose === 'sync' ? app.id : identity.actor,
    ...('employee' in identity ? { employee: identity.employee } : {}),
    task: grant.id,
    purpose: identity.purpose,
    receiver: grant.receiver,
    revision: grant.revision,
    epoch: space.epoch,
    cap,
    call,
    audience: 'local-erp/' + space.enterprise + '/' + space.team + '/' + grant.service,
  }
}
function exchange(store: Workspace, ctx: GatewayContext, cap: GatewayCap, call: string, args: GatewayArgs) {
  assertCap(ctx, cap)
  const scope = evidence(ctx, cap, call)
  check(harnesses.get(store)?.exchange?.({ ...scope }) !== false, '下游授权不可用，请恢复身份服务后重试', 503)
  const token = randomBytes(32).toString('base64url')
  let tokens = downstream.get(store)
  if (!tokens) downstream.set(store, (tokens = new Map()))
  tokens.set(digest(token), {
    ...scope,
    until: Math.min(ctx.grant.expires, Date.now() + 5000),
    hash: fingerprint(args),
  })
  return { token, audience: scope.audience }
}
function order(store: Workspace, team: string, storeId: string, code: string) {
  return gatewayQueries(store.db).getGatewayOrdersByTeamStoreIdCode({ team, storeId, code })
}
function deny(): never {
  throw new AppError('业务端未批准这项请求，请核对授权范围', 403)
}
function receiptStatus(item: BusinessReceipt) {
  if (item.status === 'pending' && item.expires <= Date.now()) return '已过期'
  return { pending: '待审批', approved: '已执行', rejected: '已拒绝', expired: '已过期' }[item.status]
}
function submit(store: Workspace, ctx: GatewayContext, args: GatewayArgs, call: string) {
  const { space, grant, app, members } = ctx
  const code = String(args.code),
    to = Number(args.price)
  const actor = gatewayPeople[grant.principal]
  const operation = digest(String(args.operation))
  const existing = gatewayQueries(store.db).getGatewayReceiptsBodyByTeamAppOperation({
    team: space.team,
    app: app.id,
    operation,
  })
  if (existing) {
    const old = JSON.parse(String(existing.body)) as BusinessReceipt
    if (old.grant !== grant.id || old.code !== code || old.to !== to) deny()
    return { receipt: old.id, status: receiptStatus(old) }
  }
  const row = order(store, space.team, actor.store, code)
  if (
    !row ||
    !Number.isSafeInteger(to) ||
    to <= 0 ||
    to > 10000 ||
    row.price === to ||
    !members.some((m) => assigned(space, m, 'approvers') && m.id !== app.owner && m.id !== grant.applicant)
  )
    deny()
  const recent = receipts(store, space.team).filter(
    (r) =>
      r.at > Date.now() - day &&
      (r.status === 'approved' || (r.status === 'pending' && r.expires > Date.now())),
  )
  if (recent.length >= 10 || recent.reduce((sum, r) => sum + r.to, 0) + to > 50000) deny()
  const item: BusinessReceipt = {
    id: uid(),
    at: Date.now(),
    grant: grant.id,
    app: app.id,
    service: grant.service,
    principal: grant.principal,
    version: grant.version,
    revision: grant.revision,
    call,
    expires: Math.min(grant.expires, Date.now() + 900000),
    status: 'pending',
    operation,
    code,
    to,
    from: Number(row.price),
    orderRevision: Number(row.revision),
    actor: actor.actor,
  }
  saveReceipt(store, space.team, item)
  return { receipt: item.id, status: receiptStatus(item) }
}
export function decideGatewayOrder(
  store: Workspace,
  space: GatewaySpace,
  me: Member,
  id: string,
  approve: boolean,
) {
  allow(assigned(space, me, 'approvers'), '需要独立的业务审批权限')
  const item = receipts(store, space.team).find((r) => r.id === id)
  check(item?.status === 'pending' && item.expires > Date.now(), '操作已处理或过期，不能重复批准', 409)
  const ctx = authorize(store, space.team, item.grant, item.version)
  assertCap(ctx, 'adjust_price')
  const { grant, app } = ctx
  allow(me.id !== grant.applicant && me.id !== app.owner, '不能审批自己的调价申请')
  allow(
    item.revision === grant.revision &&
      grant.principal === item.principal &&
      item.actor === gatewayPeople[grant.principal].actor,
    '授权或版本已变更，请重新提交',
  )
  if (approve) {
    const row = gatewayQueries(store.db).updateGatewayOrdersPriceRevisionByTeamStoreIdCode({
      price: item.to,
      team: space.team,
      storeId: gatewayPeople[item.principal].store,
      code: item.code,
      from: item.from,
      revision: item.orderRevision,
    })
    check(row.changes === 1, '价格已变化，请核对当前价格后重新提交', 409)
  }
  item.status = approve ? 'approved' : 'rejected'
  item.reviewer = me.id
  item.decided = Date.now()
  saveReceipt(store, space.team, item)
  gatewayEvent(store, space.team, {
    action: '调价审批',
    decision: approve ? '允许' : '拒绝',
    by: me.id,
    operation: item.id,
    app: item.app,
    grant: item.grant,
    call: item.call,
    principal: item.principal,
    version: item.version,
    revision: item.revision,
  })
}

function execute(store: Workspace, ctx: GatewayContext, scope: Evidence, args: GatewayArgs): GatewayArgs {
  const { grant, space, app } = ctx
  const identity = gatewayPeople[grant.principal]
  switch (scope.cap) {
    case 'handbook':
      return { text: policyText }
    case 'finance_skill':
      return { text: skillText }
    case 'stock_prompt':
      return { text: '按本人获准门店复核商品库存，只列需补货的商品。' }
    case 'lookup_expense':
      return { status: '本人费用已核对' }
    case 'receipt_status': {
      const byRequest = typeof args.operation === 'string'
      const row = byRequest
        ? gatewayQueries(store.db).getGatewayReceiptsBodyByTeamAppGrantId({
            team: space.team,
            app: app.id,
            grantId: grant.id,
            operation: digest(String(args.operation)),
          })
        : gatewayQueries(store.db).getGatewayReceiptsBodyByTeamAppGrantIdForExecute({
            team: space.team,
            app: app.id,
            grantId: grant.id,
            id: String(args.receipt),
          })
      if (!row) deny()
      const item = JSON.parse(String(row.body)) as BusinessReceipt
      if (
        item.principal !== grant.principal ||
        item.actor !== scope.actor ||
        (ctx.receiptOnly && item.version !== scope.version)
      )
        deny()
      return { receipt: item.id, status: receiptStatus(item) }
    }
    case 'adjust_price':
      return submit(store, ctx, args, scope.call)
    default: {
      const code = scope.cap === 'attachment' ? 'A01' : String(args.code ?? args.sku)
      const row = order(store, space.team, identity.store, code)
      if (!row || (grant.principal === 'supplier' && row.supplier !== scope.actor)) deny()
      if (scope.cap === 'attachment') return { text: '签收单 · ' + row.code + ' · ' + row.status }
      if (scope.cap === 'lookup_stock') {
        if (grant.principal === 'supplier') return { code, status: row.status }
        return { code, status: row.status, stock: row.stock }
      }
      if (scope.cap !== 'lookup_cost') deny()
      if (grant.receiver === 'progress') return { status: '已核对' }
      const conclusion = Number(row.price) <= 5000 ? '符合核价标准' : '需复核'
      return grant.receiver === 'conclusion' ? { conclusion } : { code, conclusion, cost: row.price }
    }
  }
}

// Receiver validates a single-use, exact-action permit and reconstructs the actor from the directory.
export function receiveGatewayErp(store: Workspace, token: string, audience: string, args: GatewayArgs) {
  const tokens = downstream.get(store)
  const key = digest(token),
    permit = tokens?.get(key)
  tokens?.delete(key)
  allow(
    permit && permit.until > Date.now() && permit.audience === audience && permit.hash === fingerprint(args),
    '下游授权无效',
  )
  const { until, hash, ...scope } = permit
  const g = authorize(store, scope.team, scope.grant, scope.version)
  assertCap(g, scope.cap)
  allow(fingerprint(scope) === fingerprint(evidence(g, scope.cap, scope.call)), '下游身份已失效')
  harnesses.get(store)?.received?.({ ...scope })
  const result = execute(store, g, scope, args)
  return { scope, result }
}
// An explicit outbound allowlist prevents new ERP columns from becoming part of the MCP response.
function project(ctx: GatewayContext, cap: GatewayCap, result: GatewayArgs) {
  const { principal, receiver } = ctx.grant
  const keys =
    cap === 'lookup_cost'
      ? receiver === 'progress'
        ? ['status']
        : receiver === 'conclusion'
          ? ['conclusion']
          : ['code', 'conclusion', 'cost']
      : cap === 'lookup_stock'
        ? principal === 'supplier'
          ? ['code', 'status']
          : ['code', 'status', 'stock']
        : cap === 'receipt_status' || cap === 'adjust_price'
          ? ['receipt', 'status']
          : cap === 'lookup_expense'
            ? ['status']
            : ['text']
  return Object.fromEntries(
    keys.map((key) => {
      const field = result[key]
      check(typeof field === 'string' || typeof field === 'number', '业务端响应无法核验', 503)
      return [key, field]
    }),
  )
}
export async function gatewayBusiness(
  store: Workspace,
  ctx: GatewayContext,
  cap: GatewayCap,
  args: GatewayArgs,
  call: string,
) {
  const { token, audience } = exchange(store, ctx, cap, call, args)
  const { scope, result } = store.atomic(() => receiveGatewayErp(store, token, audience, args))
  gatewayEvent(store, scope.team, {
    action: '业务端已受理',
    decision: '允许',
    by: scope.actor,
    enterprise: ctx.space.enterprise,
    service: ctx.grant.service,
    app: scope.app,
    grant: scope.grant,
    call,
    principal: ctx.grant.principal,
    receiver: ctx.grant.receiver,
    capability: cap,
    revision: scope.revision,
    version: ctx.grant.version,
    operation: typeof result.receipt === 'string' ? result.receipt : undefined,
  })
  const pending = harnesses.get(store)?.complete?.({ ...scope })
  if (pending) await pending
  return project(ctx, cap, result)
}
