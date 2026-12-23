import { boundResources } from '@mira/domain/knowledge'
import { beginImpact } from '../governance/public.ts'
import {
  dataFields,
  options,
  type Purpose,
  type EgressRule,
  type DataField,
  type EgressView,
  type Destination,
} from '@mira/domain/egress'
import type { Action, Space, Run } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import type { Connector } from '@mira/contracts/connections'
import {
  AppError,
  allow,
  check,
  credential,
  fingerprint,
  ids,
  number,
  required,
  text,
  uid,
} from '../../domain/core.ts'
import { emitEvent } from '../logs/public.ts'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { Identity } from './registry.ts'
import { publicPresets } from '../mcp/public.ts'
import { assertActive } from '../operations/public.ts'

const kindOf = (c: Connector): Purpose | undefined => {
  switch (c.kind) {
    case 'responses':
    case 'chat':
      return 'model'
    case 'business':
    case 'mcp':
      return c.target || c.sensitive ? undefined : 'public'
    case 'knowledge-api':
    case 'ragflow':
      return 'search'
    case 'a2a':
      return 'peer'
  }
}
// Shared knowledge still requires a separate egress decision in the calling
// team. Only the public destination name is projected, never a credential.
function recipients(store: Store, team: Space) {
  const local = store.registry.list(team.id)
  const shared = team.services
    .filter((s) => s.homeTeam && (s.index?.active || s.type === 'ragflow' || s.type === 'external'))
    .flatMap((s) =>
      store.registry
        .list(s.homeTeam!)
        .filter(
          (c) =>
            (c.kind === 'ragflow' || c.kind === 'knowledge-api') && c.id === (s.index?.source || s.source),
        ),
    )
  return [...local, ...shared]
}
function targets(store: Store, team: Space): Destination[] {
  const result = recipients(store, team).flatMap((c) => {
    const kind = kindOf(c)
    return kind ? [{ id: c.id, kind, name: c.name, enabled: c.enabled }] : []
  })
  if (store.enterprise)
    for (const s of team.services) {
      if (s.homeTeam === team.id && s.type === 'external')
        result.push({ id: s.source, name: s.name, kind: 'search', enabled: s.enabled })
    }
  const internal = team.agents.flatMap((a) =>
    a.live
      ? [
          {
            id: a.id,
            name: a.releases.find((r) => r.v === a.live)?.config.name || a.id,
            local: true,
            enabled: true,
            kind: 'peer' as const,
          },
        ]
      : [],
  )
  const models = store
    .providers(team.id)
    .filter((m) => m.provider !== 'local' && !result.some((c) => c.id === m.id))
    .map((m) => ({ id: m.id, name: m.name, kind: 'model' as const, enabled: m.ready }))
  // Preset ids already pin their registered URL and display name.
  const presets = publicPresets(team.id).map((s) => ({
    id: s.id,
    name: s.name,
    kind: 'public' as const,
    enabled: true,
  }))
  return [...result, ...models, ...presets, ...internal]
}
// A recipient change invalidates prior authorization, even if the logical id stays the same.
const stamp = (store: Store, t: Space, id: string) => {
  const c = recipients(store, t).find((c) => c.id === id)
  if (c) return fingerprint([c.kind, c.id, c.url, c.at, c.datasets, c.target, c.model])
  if (store.enterprise) {
    const s = t.services.find((s) => s.homeTeam === t.id && s.type === 'external' && s.source === id)
    if (s) return fingerprint(['enterprise', s.id, s.source, s.at])
  }
  const a = t.agents.find((a) => a.id === id)
  if (a) return fingerprint([id, a.live])
  return fingerprint([id, t.modelStamps?.[id]])
}
const scalarKeys = (v: unknown) => {
  const keys = ids(v || [], 50)
  for (const key of keys)
    check(
      /^[\p{L}_][\p{L}\p{N}_-]{0,49}$/u.test(key) &&
        !/^(?:constructor|prototype|__proto__|authorization|token|password|secret|api[-_]?key)$/i.test(key),
      '请填写允许交接的普通业务字段名',
    )
  return keys
}
export function egressApi(store: Store, user: string, x: Action): EgressView {
  return store.atomic(() => {
    const { team, me } = store.space(user, text(x.team))
    allow(me.role === 'owner' && !me.digital)
    const list = targets(store, team)
    const settings = (team.egress ??= { revision: 0, rules: [] })
    if (x.op !== 'list') {
      const finish = beginImpact(store, user, team, x)
      check(x.rev === settings.revision, '外发规则已变化，请刷新', 409)
      const id = text(x.target, 200)
      const prev = settings.rules.find((r) => r.target === id)
      if (x.op === 'disable') {
        check(prev && prev.enabled, '未找到生效规则')
        prev.enabled = false
        prev.revision = ++settings.revision
      } else {
        check(x.op === 'save')
        const dest = required(
          list.find((d) => d.id === id && d.enabled),
          '接收方已停用，请核对连接',
        )
        const kind = dest.kind
        const fields = ids(x.fields || []) as DataField[]
        check(
          fields.every((k) => options[kind].includes(k)),
          '存在不适用的资料类别',
        )
        const agents = ids(x.agents || [])
        const all = x.all === true
        check(
          agents.every((id) => team.agents.some((a) => a.id === id)),
          '请选择团队中的助手',
        )
        check(
          all || agents.length || (kind === 'search' && fields.includes('direct')),
          '请至少指定一个获准的助手',
        )
        if (kind === 'model') check(fields.includes('question'), '模型处理需要授权问题正文')
        if (kind === 'peer' || kind === 'search')
          check(fields.includes('question') !== fields.includes('orderId'), '请选择仅发订单号或允许问题全文')
        if (fields.includes('personal')) check(fields.includes('staff'), '请同时授权事项信息')
        const results = scalarKeys(x.results),
          params = scalarKeys(x.params)
        if (kind === 'peer' && !fields.includes('reply')) check(results.length, '请选择允许接收的回复字段')
        if (kind === 'public') check(x.confirmPublic === true, '请确认此连接仅访问公开资料')
        const until = number(x.until, Date.now() + 366 * 86400000, Date.now() + 1000)
        check(x.confirm === true, '请确认接收方、字段和授权期限')
        const rule: EgressRule = {
          kind,
          fields,
          target: id,
          agents,
          all,
          results,
          params,
          until,
          enabled: true,
          stamp: stamp(store, team, id),
          revision: ++settings.revision,
        }
        settings.rules = settings.rules.filter((r) => r.target !== id).concat(rule)
      }
      store.write(team)
      finish()
      store.audit(team.id, {
        by: me.name,
        action: x.op === 'disable' ? '停止外发' : '更新外发授权',
        at: Date.now(),
        target: id,
        detail: '规则版本 ' + settings.revision,
      })
    }
    // A repaired connection retains its target id but voids the prior consent.
    // Show this as a view property, never as a persisted authorization change.
    const byId = new Map(list.map((d) => [d.id, d]))
    for (const rule of settings.rules) {
      const d = byId.get(rule.target)
      if (rule.enabled && d && rule.stamp !== stamp(store, team, d.id)) d.needsReview = true
    }
    return { settings, targets: list }
  })
}

export function egressStamp(t: Space, agent: string, config: AgentConfig) {
  const ids = [
    config.model,
    ...(config.links || []).map((b) => b.id),
    ...boundResources(config).map((b) => {
      const s = t.services.find((s) => s.id === b.id)
      return s?.index?.source || s?.source
    }),
  ]
  return ids.map((id) => {
    const rule = t.egress?.rules.find((r) => r.target === id && (r.all || r.agents.includes(agent)))
    return rule ? [rule.revision, rule.enabled, rule.until > Date.now()] : null
  })
}
type Target = {
  target: string
  kind: Purpose
  owner: string
  actor: Identity
  agent?: string
  run?: Run
  fields: DataField[]
  content?: unknown
  internal?: boolean
  service?: string
  tool?: string
  step?: string
  operation?: string
}
// Only categories recognised by the log collector. Never pass parameter names,
// selected values, the connector URL or a transport error to the audit sink.
const categories: Record<DataField, string> = {
  question: 'query',
  orderId: 'order',
  history: 'context',
  files: 'attachment',
  skills: 'reference',
  staff: 'post',
  personal: 'delegate',
  knowledge: 'document',
  tools: 'result',
  collaboration: 'summary',
  reply: 'answer',
  direct: 'scope',
}
import type { Delivery } from '@mira/runner/ports'
export type { Delivery } from '@mira/runner/ports'

// One attempt owns all checks from preparation to the receipt. A successful
// permission check is never evidence of a send. Late revocation may suppress
// the result but cannot undo a delivery that the recipient already confirmed.
export function beginEgress(store: Store, t: Space, x: Target) {
  const { target, kind, run, actor } = x
  const start = Date.now()
  let revision: number | undefined,
    recorded = false
  let state: 'unsent' | 'unknown' | 'confirmed' = 'unsent'
  const fields = x.fields.map((k) => categories[k])
  if (kind === 'public') fields.push(x.operation ? 'parameter' : 'metadata')
  function finish(call?: string, failure?: 'blocked' | 'unsent') {
    if (recorded || x.internal) return
    recorded = true
    const delivery = failure || state
    const status =
      delivery === 'confirmed'
        ? 'done'
        : delivery === 'unknown'
          ? 'uncertain'
          : delivery === 'blocked'
            ? 'denied'
            : 'unavailable'
    const staff = actor.authority?.employeeId || (run?.staffCase ? x.owner : undefined)
    emitEvent(store, t.id, {
      kind: 'audit',
      source: 'egress',
      action: 'send',
      status,
      delivery,
      code: 'OUTBOUND_' + delivery.toUpperCase(),
      target,
      fields,
      policy: kind,
      policyVersion: revision,
      owner: x.owner,
      actor: actor.user,
      staff,
      caseId: actor.authority?.caseId || run?.staffCase,
      lane: actor.authority?.lane || (staff ? (actor.user === staff ? 'post' : 'personal') : undefined),
      agent: x.agent,
      version: run?.v ?? undefined,
      run: run?.id || actor.invocation?.run,
      trace: run?.trace || actor.trace,
      job: run?.job || actor.invocation?.job,
      service: x.service,
      tool: x.tool,
      step: x.step,
      operation: x.operation,
      library: kind === 'search' ? x.service : undefined,
      model: kind === 'model' ? target : undefined,
      origin: 'external',
      ms: Date.now() - start,
      call: call || uid(),
    })
  }
  function permit(validate?: (rule: EgressRule | undefined) => void) {
    try {
      const team = store.space(x.owner, t.id).team
      const rule = team.egress?.rules.find((r) => r.target === target && r.kind === kind)
      if (revision === undefined && (kind === 'peer' || kind === 'search')) {
        const category = rule?.fields.includes('orderId') ? 'order' : 'query'
        fields.push(category)
      }
      revision ??= rule?.revision
      assertActive(team, x.agent, x.owner, undefined, undefined, target)
      if (x.content !== undefined)
        allow(!credential.test(JSON.stringify(x.content)), '资料包含疑似访问凭据，请删除后重试')
      if (!rule && x.internal && kind === 'peer') {
        validate?.(undefined)
        return
      }
      allow(
        rule?.enabled &&
          rule.revision === revision &&
          rule.until > Date.now() &&
          rule.stamp === stamp(store, team, target),
        '该接收方尚未获准、已变更或授权过期，请在业务权限中核对外发规则',
      )
      if (x.agent) allow(rule.all || rule.agents.includes(x.agent), '此助手未获准向该接收方发送资料')
      else allow(kind === 'search' && rule.fields.includes('direct'), '未授权直接检索')
      if (kind === 'peer' || kind === 'search')
        allow(
          rule.fields.includes('question') !== rule.fields.includes('orderId'),
          '请重新确认外发的问题范围',
        )
      const missing = x.fields.find((k) => !rule.fields.includes(k))
      if (missing)
        throw new AppError('接收方未获准处理「' + dataFields[missing] + '」，请在业务权限中调整外发范围', 403)
      validate?.(rule)
      return rule
    } catch (error) {
      if (state === 'unsent') finish(undefined, 'blocked')
      throw error
    }
  }
  const delivery: Delivery = {
    dispatch() {
      if (state === 'unsent') state = 'unknown'
    },
    confirmed() {
      if (state === 'unknown') state = 'confirmed'
    },
  }
  return { permit, finish, delivery }
}

// Permission-only callers do not own a transport or a delivery receipt.
export function permitDestination(
  store: Store,
  team: Space,
  x: Omit<Target, 'actor'> & { actor?: Identity },
) {
  return beginEgress(store, team, { ...x, actor: x.actor ?? { user: x.owner, team: team.id } }).permit()
}

export function projectQuestion(message: string, rule: EgressRule | undefined) {
  if (!rule?.fields.includes('orderId')) return message
  const ids = [
    ...message.matchAll(
      /(?:订单(?:号|编号)?|单号|order(?:Id|[ _-]?no)?)\s*[：:#=]?\s*([a-z0-9][a-z0-9_-]{1,63})(?![a-z0-9_-])/gi,
    ),
  ].map((m) => m[1])
  check(ids.length === 1 && /\d/.test(ids[0]), '本次只允许转交一个订单号，请明确填写编号')
  allow(!credential.test(ids[0]), '订单号包含疑似访问凭据，请删除后重试')
  return '订单号 ' + ids[0]
}
export function projectReply(reply: string, rule: EgressRule | undefined) {
  if (!rule || rule.fields.includes('reply')) return reply
  let result: unknown
  try {
    result = JSON.parse(reply)
  } catch {
    throw new AppError('协作者未返回可核对的结构化字段，已停止接收')
  }
  allow(result && typeof result === 'object' && !Array.isArray(result), '协作者返回格式不符')
  const obj = result as Record<string, unknown>
  const safe = Object.fromEntries(
    rule.results
      .filter((k) => Object.hasOwn(obj, k) && ['string', 'number', 'boolean'].includes(typeof obj[k]))
      .map((k) => [k, obj[k]]),
  )
  allow(Object.keys(safe).length && !credential.test(JSON.stringify(safe)), '协作回执缺少获准字段')
  return JSON.stringify(safe)
}
