import { operationPolicyQueries } from './repository.generated.ts'
import { boundResources } from '@mira/domain/knowledge'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Service, Capability } from '@mira/contracts/mcp'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { BusinessRule, Stop, OperationRecord } from '@mira/domain/business'
import {
  allow,
  check,
  definition,
  fingerprint,
  ids,
  list,
  number,
  required,
  text,
} from '../../domain/core.ts'
import { availableForReview } from '../../domain/agent-releases.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'

export type Operation = NonNullable<ChatRequest['operation']>
export const businessRule = (team: Space, op: Pick<Operation, 'service' | 'cap'>) =>
  team.business?.rules.find((r) => r.service === op.service && r.tool === op.cap)
const emergencyKey = (service: string, cap: string) => service + '/' + cap
const highImpact = /支付|付款|打款|批量删除|转账|pay(?:ment)?|transfer|delete|remove|purge|refund/i
export const stopMessage = '该范围已紧急停用，请联系负责人核对已发操作并解除限制'
export function assertActive(
  team: Space,
  agent?: string,
  user?: string,
  service?: Service,
  cap?: string,
  connection?: string,
) {
  allow(
    !team.business?.stops.some((s) => {
      if (s.kind === 'team') return true
      if (s.kind === 'agent') return s.key === agent
      if (s.kind === 'staff') return s.key === user
      if (s.kind === 'connection') return s.key === service?.source || s.key === connection
      return s.kind === 'tool' && service && cap && s.key === emergencyKey(service.id, cap)
    }),
    stopMessage,
  )
}
// Resolve only the bindings used by this post. A shared Agent may also
// contain a method that belongs exclusively to a different employee.
export function stopCoversPost(
  t: Space,
  staff: string,
  agent: string,
  stop: Pick<Stop, 'kind' | 'key'>,
  depth = 0,
  version?: number,
): boolean {
  const { kind, key } = stop
  if (kind === 'team' || (kind === 'staff' && key === staff) || (kind === 'agent' && key === agent))
    return true
  const employee = t.employees?.find((e) => e.id === staff)
  const v = version ?? employee?.agents.find((a) => a.id === agent)?.v
  const config = t.agents.find((a) => a.id === agent)?.releases.find((r) => r.v === v)?.config
  if (!config) return false
  if (kind === 'share') {
    const skill = t.skills.find((s) => s.id === key)
    if (
      config.skills.some((s) => s.id === key) &&
      (!skill?.employeeIds?.length || skill.employeeIds.includes(staff))
    )
      return true
  }
  if (kind === 'connection' && (config.model === key || config.links?.some((l) => l.id === key))) return true
  for (const b of boundResources(config)) {
    const service = t.services.find((s) => s.id === b.id)
    if (kind === 'connection' && (service?.source === key || service?.index?.source === key)) return true
    if (
      kind === 'tool' &&
      b.caps.some(
        (cap) =>
          emergencyKey(b.id, cap) === key &&
          (service?.capabilities.find((c) => c.id === cap)?.kind !== 'tool' ||
            employee?.tools.some((p) => p.service === b.id && p.cap === cap)),
      )
    )
      return true
  }
  return depth < 2 && !!config.links?.some((l) => stopCoversPost(t, staff, l.id, stop, depth + 1, l.v))
}
export function businessStamp(
  team: Space,
  agent: string,
  who: string,
  bindings: { id: string; caps: string[] }[],
  other: string[] = [],
) {
  const epoch = team.business?.epochs || {}
  const keys = [
    'team/' + team.id,
    'staff/' + who,
    'agent/' + agent,
    ...other,
    ...bindings.flatMap((b) => [
      'connection/' + team.services.find((s) => s.id === b.id)?.source,
      ...b.caps.map((id) => 'tool/' + emergencyKey(b.id, id)),
    ]),
  ]
  return fingerprint([
    keys.map((k) => epoch[k] || 0),
    bindings.flatMap((b) => b.caps.map((cap) => businessRule(team, { service: b.id, cap })?.revision)),
  ])
}
function finite(value: unknown, name: string) {
  check(
    typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1e12,
    name + '必须是正数',
  )
  return value
}
const field = (s: unknown) => {
  const id = text(s, 100)
  check(
    /^[\p{L}_][\p{L}\p{N}_-]*$/u.test(id) &&
      ![
        '__proto__',
        'constructor',
        'prototype',
        'token',
        'authorization',
        'apikey',
        'password',
        'secret',
      ].includes(id.toLowerCase()),
    '字段名称不合法或涉及凭据',
  )
  return id
}
function availableBusinessReviewer(team: Space, m: Member) {
  return !m.digital && !team.absences?.some((a) => a.user === m.id && a.until > Date.now())
}
export function saveBusinessSettings(store: Workspace, team: Space, me: Member, x: Action) {
  allow(me.role === 'owner' && !me.digital)
  const cfg = (team.business ??= { revision: 0, rules: [], stops: [] })
  const now = Date.now()
  check(x.rev === cfg.revision, '业务授权已变化，请刷新后重新核对', 409)
  const reason = text(x.reason, 180)
  let target = ''
  if (x.op === 'disable') {
    const rule = required(businessRule(team, { service: text(x.service), cap: text(x.tool, 300) }))
    check(rule.enabled, '此授权已关闭')
    rule.enabled = false
    rule.revision = cfg.revision + 1
    target = emergencyKey(rule.service, rule.tool)
  } else if (x.op === 'rule') {
    const service = required(team.services.find((s) => s.id === x.service))
    const cap = required(service.capabilities.find((c) => c.id === x.tool && c.kind === 'tool'))
    const prev = businessRule(team, { service: service.id, cap: cap.id })
    const kind = x.kind
    check(['query', 'write', 'critical'].includes(kind), '请选择操作风险')
    if (highImpact.test(cap.name + ' ' + cap.desc))
      allow(kind === 'critical', '高影响操作应单独授权并设置严格限额')
    if (kind === 'query') allow(cap.readOnly, '请服务提供方先将工具声明为只读')
    const agents = ids(x.agents),
      people = ids(x.people),
      approvers = ids(x.approvers)
    check(agents.length && agents.every((id) => team.agents.some((a) => a.id === id)), '请指定获准的助手')
    check(
      people.length && people.every((id) => team.members.some((m) => m.id === id)),
      '请选择执行身份，可同时选择工号和真人',
    )
    check(
      approvers.length &&
        approvers.every((id) => team.members.some((m) => m.id === id && availableBusinessReviewer(team, m))),
      '请选择在岗的业务审批人',
    )
    check(
      people.every((person) => approvers.some((id) => id !== person)),
      '需要一位不同于发起人的合格审批人',
    )
    const fields = list(x.fields || [], field, 80)
    const results = list(x.results || [], field, 80)
    const props = cap.schema?.properties || {}
    check(
      fields.every((id) => Object.hasOwn(props, id)),
      '请仅选择工具已声明的输入字段',
    )
    check(!x.enabled || (service.enabled && service.allowed.includes(cap.id)), '请先在 MCP 服务中授权工具')
    const rule: BusinessRule = {
      service: service.id,
      tool: cap.id,
      agents,
      people,
      approvers,
      kind,
      enabled: x.enabled === true,
      until: number(x.until, now + 366 * 86400000, now + 1000),
      fields,
      results,
      revision: cfg.revision + 1,
      definition: definition(cap),
    }
    if (x.scopeField) {
      const scopeField = field(x.scopeField)
      check(fields.includes(scopeField), '范围字段必须是允许的输入字段')
      const scopes: Record<string, string[]> = {}
      for (const id of people) {
        const entries = ids(x.scopes?.[id] || [], 200)
        check(entries.length, '请为每个执行身份设置可用的数据范围')
        scopes[id] = entries
      }
      Object.assign(rule, { scopeField, scopes })
    }
    if (x.amountField) {
      rule.amountField = field(x.amountField)
      rule.amountLimit = finite(x.amountLimit, '单笔金额')
      rule.dailyAmount = finite(x.dailyAmount, '每日金额')
    }
    if (x.quantityField) {
      rule.quantityField = field(x.quantityField)
      rule.quantityLimit = number(x.quantityLimit, 1e9)
    }
    for (const key of [rule.amountField, rule.quantityField])
      check(!key || fields.includes(key), '限额字段需列入工具可接收的字段')
    if (x.dayLimit) rule.dayLimit = number(x.dayLimit, 1e6)
    if (kind === 'critical')
      allow(
        x.confirmRisk === true && rule.dayLimit && (rule.amountField || rule.quantityField),
        '请确认高影响操作并设置单笔和每日上限',
      )
    if (service.type === 'http' && rule.enabled) {
      const ep = store.registry.get(team.id, service.source)
      allow(ep?.target, '涉及明细或业务变更的工具必须先绑定企业身份授权连接')
      check(results.length, '必须指定允许交付的结果字段')
      if (x.receiptTool) {
        const lookup = required(
          service.capabilities.find(
            (c) =>
              c.id === x.receiptTool && c.kind === 'tool' && c.readOnly && service.allowed.includes(c.id),
          ),
        )
        allow(
          lookup.id !== cap.id && Object.hasOwn(lookup.schema?.properties || {}, 'operationId'),
          '请选择接受 operationId 的只读查单工具',
        )
        rule.receiptTool = lookup.id
      }
    }
    cfg.rules = cfg.rules.filter((r) => r !== prev).concat(rule)
    target = emergencyKey(service.id, cap.id)
  } else {
    check(x.op === 'stop' || x.op === 'resume')
    const kind: Stop['kind'] = x.kind,
      key = text(x.key, 400)
    const previous = cfg.stops.find((s) => s.kind === kind && s.key === key)
    if (x.op === 'stop') {
      check(!previous, '已经暂停')
      check(
        (kind === 'team' && key === team.id) ||
          (kind === 'agent' && team.agents.some((a) => a.id === key)) ||
          (kind === 'staff' && team.employees?.some((e) => e.id === key)) ||
          (kind === 'connection' && store.registry.list(team.id).some((c) => c.id === key)) ||
          (kind === 'share' && team.skills.some((s) => s.id === key)) ||
          (kind === 'tool' &&
            team.services.some((s) => s.capabilities.some((c) => emergencyKey(s.id, c.id) === key))),
        '请选择有效停用范围',
      )
      cfg.stops.push({ kind, key, by: me.id, at: now, reason })
    } else {
      check(previous, '没有可恢复的暂停记录')
      cfg.stops = cfg.stops.filter((s) => s !== previous)
    }
    target = kind + '/' + key
    ;(cfg.epochs ??= {})[target] = cfg.revision + 1
  }
  cfg.revision++
  store.write(team)
  store.audit(team.id, {
    at: now,
    by: me.name,
    action: x.op === 'stop' ? '紧急停用' : x.op === 'resume' ? '人工恢复' : '业务操作授权',
    target,
    detail: '变更版本 ' + cfg.revision + ' · 原因校验 ' + fingerprint(reason).slice(0, 12),
  })
}
export function checkTool(team: Space, agent: string, actor: string, op: Operation, delegated?: string) {
  const service = required(team.services.find((s) => s.id === op.service))
  const cap = required(service.capabilities.find((c) => c.id === op.cap && c.kind === 'tool'))
  assertActive(team, agent, actor, service, cap.id)
  allow(service.enabled && service.allowed.includes(cap.id), '工具已停用或撤权')
  const rule = businessRule(team, op)
  if (!rule) {
    allow(
      service.type === 'sample' || (cap.readOnly && !highImpact.test(cap.name + ' ' + cap.desc)),
      '未设置此工具的业务权限，请管理员核对操作与审批范围',
    )
    return
  }
  allow(
    rule.enabled && rule.definition === definition(cap) && rule.until > Date.now(),
    '业务授权已变更或过期，请重新核对',
  )
  allow(rule.agents.includes(agent), '此助手不在业务授权范围')
  for (const person of new Set([actor, delegated].filter((id): id is string => !!id))) {
    allow(
      rule.people.includes(person) && team.members.some((m) => m.id === person),
      '当前执行身份没有此业务操作权限',
    )
    if (rule.scopeField) {
      const value = op.args[rule.scopeField]
      allow(
        (typeof value === 'string' || typeof value === 'number') &&
          rule.scopes?.[person]?.includes(String(value)),
        '操作超出获准的数据范围',
      )
    }
  }
  allow(
    Object.keys(op.args).every((k) => rule.fields.includes(k)),
    '参数包含未获准发送的字段',
  )
  if (rule.amountField) {
    const amount = finite(op.args[rule.amountField], '本次金额')
    allow(
      amount <= rule.amountLimit! && Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6,
      '本次金额超出授权或精度不合法',
    )
  }
  if (rule.quantityField) number(op.args[rule.quantityField], rule.quantityLimit!)
  return rule
}
export function eligibleForTool(team: Space, m: Member, op?: Pick<Operation, 'service' | 'cap'>) {
  if (!availableBusinessReviewer(team, m)) return false
  if (!op) return availableForReview(team, m)
  const rule = businessRule(team, op)
  if (rule) return rule.enabled && rule.until > Date.now() && rule.approvers.includes(m.id)
  const s = team.services.find((s) => s.id === op.service)
  return s?.type === 'sample'
    ? availableForReview(team, m)
    : !!s?.capabilities.find((c) => c.id === op.cap && c.readOnly) && m.role === 'owner'
}
export function dayCheck(store: Workspace, t: Space, rule: BusinessRule, amount: number) {
  if (!rule.dailyAmount && !rule.dayLimit) return
  const since = new Date().setHours(0, 0, 0, 0)
  const used = operationPolicyQueries(store.db)
    .listOperationsBodyByTeam({ team: t.id, at: since })
    .map((x) => JSON.parse(String(x.body)) as OperationRecord)
    .filter(
      (x) =>
        x.service === rule.service &&
        x.tool === rule.tool &&
        !['invalid', 'denied', 'unavailable'].includes(x.state),
    )
  allow(!rule.dayLimit || used.length < rule.dayLimit, '已达此工具每日操作上限')
  allow(
    !rule.dailyAmount ||
      used.reduce((n, x) => n + Math.round((x.amount || 0) * 100), Math.round(amount * 100)) <=
        Math.round(rule.dailyAmount * 100),
    '已达此工具每日金额上限',
  )
}
export function permittedResult(
  rule: BusinessRule | undefined,
  raw: unknown,
  op: Operation,
  cap: Capability,
) {
  if (!rule) return
  allow(
    raw && typeof raw === 'object' && !Array.isArray(raw) && definition(cap) === rule.definition,
    '无法核实结构化业务回执，请联系业务方',
  )
  const r = raw as Record<string, unknown>
  const scoped = rule.scopeField
  const rows = Array.isArray(r.rows) ? r.rows : [r]
  const safe = rows.flatMap((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return []
    const data = row as Record<string, unknown>
    if (scoped && data[scoped] !== op.args[scoped]) return []
    return [
      Object.fromEntries(
        rule.results
          .filter((k) => Object.hasOwn(data, k) && ['string', 'number', 'boolean'].includes(typeof data[k]))
          .map((k) => [k, data[k]]),
      ),
    ]
  })
  allow(
    safe.every((v) => Object.keys(v).length > 0),
    '业务回执不含可核对的授权字段',
  )
  if (!Array.isArray(r.rows)) allow(safe.length === 1, '业务回执超出允许范围')
  return JSON.stringify(Array.isArray(r.rows) ? safe : safe[0])
}
