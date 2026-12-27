import { gatewayQueries } from './repository.generated.ts'
import type { McpAccessPage, McpAccessView, McpAccessStatus, McpClientView } from '@mira/contracts/mcp-access'
import type { McpServer } from '@mira/contracts/mcp'
import type { Member } from '@mira/contracts/identity'
import type { Space, Action } from '@mira/domain/types'
import { matchingTool, serverPath } from '@mira/domain/mcp-servers'
import {
  allow,
  check,
  required,
  text,
  number,
  credential,
  uid,
  ids,
  definition,
  fingerprint,
  capabilityStamp,
} from '../../domain/core.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { permitted } from '../identity/public.ts'
import { registeredRoute } from '../connections/public.ts'
import { assertActive, businessRule, businessStamp } from '../operation-policy/public.ts'
import { directory, boundary, type Application, type Directory } from './server-trust.ts'

type Signer = { id: string; name: string; stamp: string }
type Grant = {
  id: string
  team: string
  server: string
  version: number
  client: string
  application: string
  identity: string
  recipient: string
  purpose: string
  tools: string[]
  requester: Signer
  reviewer?: Signer
  reason: string
  policy: string
  status: 'pending' | 'approved' | 'rejected' | 'revoked'
  expires: number
  at: number
  limit: number
  day: string
  used: number
}
function person(m: Member): Signer {
  return { id: m.id, name: m.name, stamp: fingerprint([m.id, m.role, m.access]) }
}
function signer(team: Space, p: Signer) {
  return team.members.find((m) => m.id === p.id && !m.digital && person(m).stamp === p.stamp)
}
function canReview(team: Space, requester: Member, reviewer: Member) {
  return (
    !reviewer.digital &&
    requester.id !== reviewer.id &&
    permitted(reviewer, team.id, 'agent', 'publish') &&
    [requester, reviewer].some((m) => permitted(m, team.id, 'workspace', 'administer'))
  )
}
// Internal restrictions do not become public privileges. A rule requiring a specific
// Mira agent or an employee cannot be met by an external client.
export function destination(
  store: Workspace,
  team: Space,
  server: McpServer,
  app: Application,
  name: string,
) {
  const ref = server.tools.find((t) => t.name === name)
  const resolved = ref && matchingTool(team.services, ref)
  const route = app.tools.find((t) => t.name === name)
  if (!resolved || !route) return
  const { service: s, cap } = resolved
  const api = s.api
  if (
    !s.managedApi ||
    !s.enabled ||
    !s.allowed.includes(cap.id) ||
    !cap.readOnly ||
    !api ||
    api.spec.method !== 'GET' ||
    cap.name !== name ||
    api.version !== ref.v ||
    definition(cap) !== ref.definition ||
    businessRule(team, { service: s.id, cap: cap.id })
  )
    return
  try {
    assertActive(team, undefined, undefined, s, cap.id)
  } catch {
    return
  }
  const ep = store.registry.get(team.id, s.source)
  if (
    !ep ||
    ep.team !== team.id ||
    ep.kind !== 'business' ||
    ep.method !== 'GET' ||
    ep.at !== api.sourceAt ||
    ep.target !== route.target ||
    ep.url !== route.url ||
    ep.keySet ||
    ep.viaContextForge
  )
    return
  try {
    registeredRoute(route.target, ep.url, true)
  } catch {
    return
  }
  return { s, cap, api, ep, route }
}
function policy(store: Workspace, team: Space, s: McpServer, c: Directory, b: Application, tools: string[]) {
  if (!s.enabled) return
  const stamps = []
  const bindings = []
  for (const name of tools) {
    const linked = destination(store, team, s, b, name)
    if (!linked) return
    stamps.push(capabilityStamp(linked.s, linked.cap.id))
    bindings.push({ id: linked.s.id, caps: [linked.cap.id] })
  }
  return fingerprint([
    boundary(c, b),
    team.id,
    s.id,
    s.v,
    s.accessRev,
    stamps,
    businessStamp(team, '', '', bindings),
  ])
}
function state(
  store: Workspace,
  team: Space,
  s: McpServer,
  c: Directory | undefined,
  g: Grant,
): McpAccessStatus {
  if (g.status === 'rejected' || g.status === 'revoked') return g.status
  if (g.expires <= Date.now()) return 'expired'
  const app = c?.bindings.find((b) => b.id === g.client)
  const applicant = signer(team, g.requester)
  if (
    !c ||
    !app ||
    !applicant ||
    !permitted(applicant, team.id, 'workspace', 'edit') ||
    g.version !== s.v ||
    policy(store, team, s, c, app, g.tools) !== g.policy
  )
    return 'stale'
  const reviewer = g.reviewer && signer(team, g.reviewer)
  if (g.status === 'approved' && (!reviewer || !canReview(team, applicant, reviewer))) return 'stale'
  return g.status
}
function write(store: Workspace, g: Grant) {
  gatewayQueries(store.db).saveMcpAccess({
    id: g.id,
    team: g.team,
    server: g.server,
    at: g.at,
    body: JSON.stringify(g),
  })
}
const day = () => new Date().toISOString().slice(0, 10)
function visibleGrant(
  store: Workspace,
  team: Space,
  s: McpServer,
  c: Directory | undefined,
  g: Grant,
  me: Member,
): McpAccessView {
  const status = state(store, team, s, c, g)
  const pending = status === 'pending'
  const from = signer(team, g.requester)
  return {
    id: g.id,
    application: g.application,
    identity: g.identity,
    recipient: g.recipient,
    purpose: g.purpose,
    tools: g.tools,
    version: g.version,
    status,
    at: g.at,
    requester: g.requester.name,
    reviewer: g.reviewer?.name,
    expires: g.expires,
    limit: g.limit,
    used: g.day === day() ? g.used : 0,
    reason: g.reason,
    canReview: pending && !!from && canReview(team, from, me),
    canRevoke:
      (pending || status === 'approved' || status === 'stale') &&
      (me.id === g.requester.id ||
        me.id === g.reviewer?.id ||
        permitted(me, team.id, 'workspace', 'administer')),
  }
}
export function manageAccess(store: Workspace, user: string, x: Action): McpAccessPage {
  return store.atomic(() => {
    const { team, me } = store.space(user, x.team)
    allow(!me.digital && permitted(me, team.id, 'workspace', 'edit'))
    const s = required(
      team.mcpServers?.find((v) => v.id === x.server),
      'MCP 服务已变化，请刷新',
    )
    const c = directory(team.id)
    const grants = gatewayQueries(store.db)
      .listMcpAccessBodyByTeamServer({ team: team.id, server: s.id })
      .map((r) => JSON.parse(String(r.body)) as Grant)
    const now = Date.now()
    const canRequest = team.members.some((m) => canReview(team, me, m))
    if (x.op !== 'list') {
      let action: string
      let g: Grant
      if (x.op === 'request') {
        allow(canRequest, '至少需要两位不同成员，一位为团队管理员，另一位具备相应申请或复核权限')
        check(c && s.enabled && x.version === s.v, '服务未开放或版本已变更，请刷新', 409)
        const b = required(
          c.bindings.find((b) => b.id === x.client),
          '请先在部署端登记应用',
        )
        const tools = ids(x.tools, 64)
        check(tools.length, '请至少选择一个只读工具')
        const stamp = policy(store, team, s, c, b, tools)
        allow(stamp, '请重新核对工具版本、连接和允许的只读范围')
        const reason = text(x.reason, 200)
        check(!credential.test(reason), '请从说明中移除访问凭据')
        check(
          !grants.some(
            (g) => g.client === b.id && ['pending', 'approved'].includes(state(store, team, s, c, g)),
          ),
          '此应用和身份已有申请或有效授权，请先收回',
          409,
        )
        g = {
          id: uid(),
          team: team.id,
          server: s.id,
          version: s.v,
          client: b.id,
          application: b.name,
          identity: b.identity,
          recipient: b.recipient,
          purpose: b.purpose,
          tools,
          reason,
          policy: stamp,
          requester: person(me),
          status: 'pending',
          expires: now + number(x.days, 90) * 86400000,
          at: now,
          limit: number(x.limit, 1000),
          day: day(),
          used: 0,
        }
        grants.unshift(g)
        action = '申请开放 MCP'
      } else {
        g = required(grants.find((g) => g.id === x.id))
        check(g.at === x.at, '授权已变化，请重新核对', 409)
        const view = visibleGrant(store, team, s, c, g, me)
        if (x.op === 'revoke') {
          allow(view.canRevoke, '授权已失效或没有收回权限')
          g.status = 'revoked'
          action = '收回 MCP 授权'
        } else {
          check(x.op === 'approve' || x.op === 'reject')
          allow(view.canReview, '请由独立复核人确认有效的申请')
          if (x.op === 'approve') {
            // A temporarily unavailable registry entry must not revive an older
            // grant for the same identity after its replacement is approved.
            for (const previous of grants) {
              if (
                previous.id === g.id ||
                previous.client !== g.client ||
                (previous.status !== 'approved' && previous.status !== 'pending')
              )
                continue
              previous.status = 'revoked'
              previous.at = Math.max(previous.at + 1, now)
              write(store, previous)
              store.audit(team.id, {
                at: now,
                by: me.name,
                action: '替换 MCP 授权',
                target: s.name,
                detail: previous.id + ' → ' + g.id,
              })
            }
          }
          g.status = x.op === 'approve' ? 'approved' : 'rejected'
          g.reviewer = person(me)
          action = x.op === 'approve' ? '批准 MCP 开放' : '驳回 MCP 开放'
        }
        g.at = Math.max(g.at + 1, now)
      }
      write(store, g)
      store.audit(team.id, {
        at: now,
        by: me.name,
        action,
        target: s.name,
        detail: g.application + ' · v' + g.version + ' · ' + g.id + ' · ' + g.tools.join('、'),
      })
    }
    const clients: McpClientView[] = (c?.bindings || [])
      .map((b) => ({
        id: b.id,
        name: b.name,
        identity: b.identity,
        recipient: b.recipient,
        purpose: b.purpose,
        tools: s.tools.filter((t) => destination(store, team, s, b, t.name)).map((t) => t.name),
      }))
      .filter((b) => b.tools.length)
    const views = grants.map((g) => visibleGrant(store, team, s, c, g, me))
    const issue = !s.enabled
      ? '请先启用服务。'
      : !s.tools.some(
            (t) =>
              matchingTool(team.services, t)?.service.managedApi &&
              matchingTool(team.services, t)?.cap.readOnly,
          )
        ? '当前没有可开放的接口工具。只支持已授权的业务 GET 接口，本地示例和写入工具不能对外开放。'
        : !c
          ? '尚未配置可信应用目录。请部署管理员登记 HTTPS 入口、应用和身份服务后再申请。'
          : !clients.length
            ? '没有匹配的受信应用。请核对工具授权、接口地址、业务身份和部署许可。'
            : !canRequest
              ? '缺少独立复核人。申请人与复核人中至少一位是团队管理员，复核人须有发布权限。'
              : ''
    return {
      enabled: s.enabled,
      version: s.v,
      clients,
      grants: views,
      canRequest,
      issue,
      ...(c && views.some((v) => v.status === 'approved')
        ? { address: c.origin + serverPath(team.id, s) }
        : {}),
    }
  })
}

export function checkAccess(
  store: Workspace,
  teamId: string,
  serverId: string,
  version: number,
  grantId: string,
  client: string,
  initial: string,
  reserve = false,
) {
  store.control?.assertOnline()
  const row = gatewayQueries(store.db).getMcpAccessBodyByIdTeamServer({
    id: grantId,
    team: teamId,
    server: serverId,
  })
  allow(row, '授权不可用')
  const g = JSON.parse(String(row.body)) as Grant
  const { team } = store.space(g.requester.id, teamId)
  const s = team.mcpServers?.find((s) => s.id === serverId)
  const c = directory(teamId)
  const b = c?.bindings.find((b) => b.id === client)
  allow(
    c &&
      b &&
      s &&
      s.v === version &&
      g.client === client &&
      boundary(c, b) === initial &&
      state(store, team, s, c, g) === 'approved',
    '未获授权或服务已变化',
  )
  if (reserve) {
    if (g.day !== day()) {
      g.day = day()
      g.used = 0
    }
    check(g.used < g.limit, '已达到当日调用限额', 429)
    g.used++
    write(store, g)
  }
  return { team, s, c, b, g }
}
