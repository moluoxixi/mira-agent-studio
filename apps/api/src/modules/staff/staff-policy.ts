import { pinHash } from '../../domain/impact-pins.ts'
import { stopCoversPost, stopMessage } from '../operations/public.ts'
import { liveOf, serving, type Space, type Action } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Model } from '@mira/contracts/models'
import type { ChatRequest } from '@mira/contracts/sessions'
import { needsAttention, type Employee, type ToolGrant } from '@mira/domain/staff'
import type { CaseStatus, Badge, Lane, StaffRecipient } from '@mira/contracts/staff'
import {
  allow,
  canUse,
  check,
  ids,
  list,
  number,
  required,
  text,
  trialHash,
  uid,
  fingerprint,
  resolveConfig,
} from '../../domain/core.ts'

export const manages = (m: Member, e: Employee) => !m.digital && (m.role === 'owner' || e.manager === m.id)
export const visible = (m: Member, e: Employee) =>
  manages(m, e) || (!m.digital && (e.status === 'active' || !!e.activated) && e.dispatchers.includes(m.id))
export function badge(e: Employee): Badge {
  const { id, name, code, title, department, status, rev } = e
  return { id, name, code, title, department, status, rev }
}
export const privateScope = (m: Member) => fingerprint([m.id, m.role, m.access])
export const postVisible = (m: Member, e: Employee, item: { postGrant?: string }) =>
  manages(m, e) && (m.role === 'owner' || item.postGrant === e.postGrant)

// A role may be renamed or handed over. A different job, set of releases or
// permitted operation range must be demonstrated again before it can run live.
export const trialGrant = (e: Employee) =>
  fingerprint([
    e.id,
    e.code,
    e.title,
    e.department,
    e.duties,
    e.agents.map((a) => [a.id, a.v, a.hash]).sort(),
    e.tools.map((t) => [t.service, t.cap, t.field, t.values?.slice().sort()]).sort(),
  ])
export function qualified(e: Employee) {
  return (
    !!e.trial &&
    e.trial.staff === e.id &&
    e.trial.code === e.code &&
    e.trial.grant === trialGrant(e) &&
    e.agents.some((a) => a.id === e.trial!.agent && a.v === e.trial!.v)
  )
}
export function recipients(team: Space, e: Employee, input: unknown, lane: Lane) {
  const result = list(
    input ?? [],
    (r): StaffRecipient => {
      const member = person(team, text(r.id))
      allow(!manages(member, e), '主管和管理员已有岗位处理权限，请选择其他真人成员')
      check(r.level === 'progress' || r.level === 'conclusion', '请选择进度或结论权限')
      return { id: member.id, level: r.level }
    },
    30,
  )
  allow(
    !result.length || (lane === 'post' && e.status === 'active' && current(e)),
    '只能为在岗的岗位工作指定接收人，个人委托仅本人可见',
  )
  return result
}
export function laneFor(m: Member, e: Employee, lane: Lane) {
  allow(visible(m, e), '没有该数字员工的使用权限')
  if (lane === 'personal') return privateScope(m)
  allow(lane === 'post' && manages(m, e), '岗位工作仅对负责人和管理员开放')
  return 'post'
}
export function current(e: Employee, now = Date.now()) {
  return (e.status === 'trial' || (e.status === 'active' && qualified(e))) && (!e.until || e.until > now)
}
export function staffOf(team: Space, id: string) {
  return required(
    team.employees?.find((e) => e.id === id),
    '未找到该数字员工',
  )
}
export function version(rev: number, input: Action) {
  check(input.rev === rev, '内容已更新，请刷新后重试', 409)
}
export function person(team: Space, id: string) {
  return required(
    team.members.find((m) => m.id === id && !m.digital),
    '请指定本团队的真人成员',
  )
}

// A profile edit must authorize exactly the releases represented when the form was opened.
export function staffStamp(team: Space) {
  return fingerprint(
    team.agents.flatMap((a) => {
      const r = liveOf(a)
      if (!r) return []
      const pilot = a.pilot && a.releases.find((item) => item.v === a.pilot?.v)
      return [
        [
          a.id,
          r.v,
          r.audience,
          r.members,
          a.revoked,
          trialHash(team, r.config, a.id),
          a.pilot,
          pilot && [pilot.audience, pilot.members, trialHash(team, pilot.config, a.id)],
        ],
      ]
    }),
  )
}

// A grant pins the entire published graph, including services, nested releases and model revisions.
function grantFor(team: Space, member: Member, id: string, providers: Model[]) {
  const agent = required(
    team.agents.find((a) => a.id === id),
    '未找到所选 Agent',
  )
  const live = required(serving(agent, member.id), '请先发布所选 Agent')
  allow(canUse(agent, member, live), '请先确认发布范围包含使用者和这位数字员工')
  resolveConfig(team, live.config, providers, member.id, 'live', { path: [id], count: { n: 0 } })
  return { id, v: live.v, hash: trialHash(team, live.config, id) }
}
export function capability(
  team: Space,
  e: Employee,
  actor: Member,
  agent: string,
  lane: Lane,
  providers: Model[],
) {
  laneFor(actor, e, lane)
  allow(!team.business?.stops.some((s) => stopCoversPost(team, e.id, agent, s)), stopMessage)
  allow(lane !== 'personal' || e.status === 'active', '请先完成试岗并上岗，再提交个人委托')
  allow(current(e), '数字员工已停用、离岗或授权到期')
  const pinned = required(
    e.agents.find((a) => a.id === agent),
    '岗位未获此 Agent 授权',
  )
  const latest = grantFor(
    team,
    required(team.members.find((m) => m.id === e.id && m.digital)),
    agent,
    providers,
  )
  allow(
    pinned.v === latest.v && pinHash(pinned) === latest.hash,
    'Agent 版本或资源已变更，请管理员重新核对岗位授权',
  )
  if (lane === 'personal') {
    const personal = grantFor(team, actor, agent, providers)
    allow(
      personal.v === pinned.v && personal.hash === pinHash(pinned),
      '个人与岗位可用的发布版本不一致，请重新核对范围',
    )
  }
  return pinned
}
export function permitTool(e: Employee, operation?: ChatRequest['operation']) {
  if (!operation) return
  allow(e.status === 'active' && current(e), '试岗时不能执行 MCP 操作，请在上岗后重试')
  const g = e.tools.find((t) => t.service === operation.service && t.cap === operation.cap)
  allow(g, '此岗位未获该 MCP 操作授权')
  if (g.field) {
    const a = operation.args
    allow(
      a &&
        Object.hasOwn(a, g.field) &&
        ['number', 'string'].includes(typeof a[g.field]) &&
        g.values?.includes(String(a[g.field])),
      '操作参数超出岗位获准的数据范围',
    )
  }
}
function toolList(input: Action, team: Space, agents: Employee['agents']) {
  const result = list(
    input.tools ?? [],
    (tool): ToolGrant => {
      const service = text(tool.service),
        cap = text(tool.cap, 300)
      const s = required(
        team.services.find((s) => s.id === service && s.enabled && s.allowed.includes(cap)),
        '请选择已授权的 MCP 操作',
      )
      const c = required(s.capabilities.find((c) => c.id === cap && c.kind === 'tool'))
      allow(
        agents.some((a) =>
          required(team.agents.find((x) => x.id === a.id))
            .releases.find((r) => r.v === a.v)
            ?.config.services.some((l) => l.id === service && l.caps.includes(cap)),
        ),
        '操作必须来自所选 Agent',
      )
      if (!tool.field) return { service, cap }
      const field = text(tool.field, 128)
      const properties = c.schema?.properties as Record<string, { type?: string }> | undefined
      check(
        properties &&
          Object.hasOwn(properties, field) &&
          ['string', 'integer', 'number'].includes(properties[field].type || ''),
        '请选择有效的操作参数',
      )
      const values = ids(tool.values, 200)
      check(values.length, '请填写允许的参数值')
      return { service, cap, field, values }
    },
    30,
  )
  check(
    new Set(result.map((t) => JSON.stringify([t.service, t.cap]))).size === result.length,
    '不能重复授权同一操作',
  )
  return result
}

function nextCode(team: Space) {
  const codes = new Set(team.employees?.map((e) => e.code))
  let n = 1,
    code = ''
  do {
    code = 'AI-' + String(n++).padStart(4, '0')
  } while (codes.has(code))
  return code
}
export function saveProfile(team: Space, me: Member, input: Action, providers: Model[]) {
  allow(me.role === 'owner', '仅团队管理员可以配置数字员工')
  const prev = input.id ? staffOf(team, text(input.id)) : undefined
  const id = prev?.id || uid()
  if (prev) {
    version(prev.rev, input)
    check(prev.status !== 'retired', '已离岗的档案不可修改')
  }
  const name = text(input.name, 24)
  check(!team.members.some((m) => m.name === name && m.id !== id), '该团队内已有同名成员，请换一个名字')
  const manager = person(team, text(input.manager)).id
  const dispatchers = ids(input.dispatchers ?? [])
  for (const u of dispatchers) person(team, u)
  const digital: Member = { id, name, digital: true, role: 'member', access: uid() }
  check(input.stamp === staffStamp(team), '发布版本、可见范围或服务已变化，请刷新并重新核对岗位授权', 409)
  const scope = prev ? team : { ...team, members: [...team.members, digital] }
  const agents = ids(input.agents, 16).map((id) => grantFor(scope, digital, id, providers))
  const code = text(input.code || prev?.code || nextCode(team), 24).toUpperCase()
  check(/^[A-Z0-9_-]+$/.test(code), '工号请使用字母、数字、短横线和下划线')
  check(!team.employees?.some((e) => e.code === code && e.id !== id), '工号已被使用')
  check(!prev || prev.code === code, '不能修改历史工号')
  const profile: Employee = {
    ...prev,
    id,
    name,
    manager,
    code,
    department: text(input.department, 40),
    title: text(input.title, 40),
    duties: text(input.duties, 1000),
    rev: (prev?.rev || 0) + 1,
    sealedThrough: prev?.rev,
    status: prev?.status || 'trial',
    dispatchers,
    agents,
    tools: toolList(input, team, agents),
    until: input.until ? number(input.until, Date.now() + 5 * 366 * 86400000, Date.now() + 1000) : undefined,
  }
  if (prev) {
    if (!qualified(profile) || (!prev.activated && prev.trial)) {
      profile.trial = undefined
      profile.activated = false
      if (prev.status === 'active') profile.status = 'trial'
    }
    Object.assign(prev, profile)
    Object.assign(required(team.members.find((m) => m.id === id && m.digital)), digital)
  } else {
    team.employees ??= []
    check(team.employees.length < 300, '团队最多可创建 300 份数字员工档案')
    team.employees.push(profile)
    team.members.push(digital)
  }
  return profile
}

// The menu badge and the employee roster count the same set of visible cases.
// Aggregate metadata once per board, including the grant generation for handovers.
export function staffCounts(team: Space, me: Member, db: import('node:sqlite').DatabaseSync) {
  const counts = new Map<string, { open: number; attention: number }>()
  const scopes = new Map((team.employees || []).filter((e) => visible(me, e)).map((e) => [e.id, e]))
  if (!scopes.size) return counts
  const now = Date.now()
  const rows = db
    .prepare(
      `SELECT employee,lane,json_extract(body,'$.postGrant') AS grantId,
            json_extract(body,'$.status') AS status,
            json_extract(body,'$.escalated') IS NOT NULL AS escalated, count(*) AS n
       FROM staffCases
       WHERE team=? AND (lane='post' OR (lane=? AND coalesce(json_extract(body,'$.delegatedUntil'),json_extract(body,'$.deadline'))>?))
       AND json_extract(body,'$.status') NOT IN ('closed','cancelled')
       GROUP BY employee,lane,grantId,status,escalated`,
    )
    .all(team.id, privateScope(me), now)
  for (const r of rows) {
    const e = scopes.get(String(r.employee))
    if (!e) continue
    if (r.lane === 'post') {
      if (!postVisible(me, e, { postGrant: r.grantId ? String(r.grantId) : undefined })) continue
    } else if (e.status !== 'active' || !current(e, now)) continue
    const total = counts.get(e.id) || { open: 0, attention: 0 }
    total.open += Number(r.n)
    if (needsAttention({ status: r.status as CaseStatus, escalated: r.escalated ? 1 : undefined }))
      total.attention += Number(r.n)
    counts.set(e.id, total)
  }
  return counts
}
export function staffAttention(team: Space, me: Member, db: import('node:sqlite').DatabaseSync) {
  let total = 0
  for (const count of staffCounts(team, me, db).values()) total += count.attention
  return total
}
