import { logSignals } from '../logs/public.ts'
import { logComponents, type LogSignal } from '@mira/domain/logs'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { Run, Space } from '@mira/domain/types'
import {
  type Charge,
  type Limit,
  type Target,
  type Alert,
  type Rule,
  type Balance,
  type Grant,
  type Volume,
  scopes,
  periods,
  signals,
  roundMoney,
} from '@mira/domain/billing'
import {
  entries,
  put,
  audit,
  todayStart,
  monthStart,
  charges,
  running,
  employeeOf,
  entry,
} from './billing-data.ts'
import { fingerprint } from '@mira/runner/guards'

export const emptyVolume = (): Volume => ({ cost: 0, tokens: 0, calls: 0 })
export const limitKey = (x: Target, period: Limit['period']) => [period, x.scope, x.target].join('/')
export function limits(s: Store, t: Space) {
  // A caller may have been queued during a settings change. Read the current
  // daily allocation and quotas in the same transaction as the reservation.
  const stored = s.db
    .prepare(
      "SELECT json_extract(body,'$.budget') AS budget,json_extract(body,'$.ceiling') AS ceiling,json_extract(body,'$.quotas') AS quotas FROM spaces WHERE id=?",
    )
    .get(t.id)
  const daily = stored ? Number(stored.budget) : t.budget
  const ceiling = stored ? Number(stored.ceiling) : t.ceiling
  const quotas: Space['quotas'] = stored ? JSON.parse(String(stored.quotas || '[]')) : t.quotas
  const base: Limit = {
    scope: 'team',
    target: t.id,
    period: 'day',
    id: 'daily',
    calls: daily,
    tokens: 0,
    cost: 0,
    rpm: 0,
    concurrent: 0,
  }
  const result = [
    base,
    ...(quotas || []).map((q) => ({
      ...q,
      period: 'day' as const,
      target: q.id,
      id: limitKey({ ...q, target: q.id }, 'day'),
    })),
    ...entries<Limit>(s, t.id, 'limit'),
  ]
  if (ceiling) result.push({ ...base, scope: 'platform', id: 'ceiling', calls: ceiling })
  return result
}
export function applies(q: Target, c: Pick<Charge, 'user' | 'employee' | 'agent' | 'model'>) {
  switch (q.scope) {
    case 'platform':
    case 'team':
      return true
    case 'member':
      return q.target === c.user || q.target === c.employee
    case 'employee':
      return q.target === c.employee
    case 'agent':
      return q.target === c.agent
    case 'model':
      return q.target === c.model
  }
}
export const runTarget = (t: Space, r: Run) => ({
  user: r.commissionedBy || r.user,
  employee: employeeOf(t, r),
  agent: r.agentId,
  model: r.modelId || r.model,
})
export function chains(t: Space, q: Target, runs: Run[]) {
  return new Set(runs.filter((r) => applies(q, runTarget(t, r))).map((r) => r.trace || r.id))
}
export const issued = (c: Charge) => c.status !== 'void' && c.status !== 'reserved'
export const unsettled = (c: Charge) => c.status === 'reserved' || c.status === 'running' || !!c.pending
export function volumes(rows: Charge[], now = Date.now()) {
  const used = emptyVolume(),
    held = emptyVolume()
  for (const c of rows) {
    if (c.status === 'void' || (c.status === 'reserved' && Number(c.expires) <= now)) continue
    if (c.kind === 'model') {
      if (c.status === 'reserved') held.calls++
      else used.calls++
      used.tokens += (c.input || 0) + (c.output || 0)
      if (unsettled(c) && (c.input == null || c.output == null))
        held.tokens += Math.max(0, c.reservedTokens - (c.input || 0) - (c.output || 0))
    }
    used.cost = roundMoney(used.cost + (c.amount || 0))
    if (unsettled(c) && c.amount == null) held.cost = roundMoney(held.cost + c.reservedCost)
  }
  return { used, held }
}
export const startOf = (period: Limit['period'], now = Date.now()) =>
  period === 'task' ? 0 : period === 'month' ? monthStart(now) : todayStart(new Date(now))
export function resetOf(period: Limit['period'], now = Date.now()) {
  const d = new Date(now)
  return period === 'task'
    ? 0
    : period === 'month'
      ? new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime()
      : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
}
export function expireGrants(s: Store, t: Space, now: number) {
  const expired = s.db
    .prepare(
      "SELECT id FROM billingEntries WHERE team=? AND kind='grant' AND json_extract(body,'$.state') IN ('pending','approved') AND json_extract(body,'$.until')<=?",
    )
    .all(t.id, now)
  for (const row of expired) {
    const g = entry<Grant>(s, t.id, 'grant', String(row.id))!
    const after = { ...g, state: 'expired' as const }
    put(s, t.id, 'grant', after)
    audit(s, t.id, {
      by: '系统',
      action: '临时额度到期',
      target: g.id,
      root: g.root,
      reason: '有效期结束，收回剩余临时额度',
      before: g,
      after,
    })
  }
}
export function balances(
  t: Space,
  policies: Limit[],
  rows: Charge[],
  active: Run[],
  grants: Grant[],
  now: number,
  root?: string,
): Balance[] {
  return policies.map((q) => {
    const match = rows.filter((c) => applies(q, c))
    const from = startOf(q.period, now)
    const relevant = match.filter((c) => (q.period === 'task' ? c.root === root : c.at >= from))
    const extra = emptyVolume()
    const ids: string[] = []
    for (const g of grants)
      if (g.limit === q.id && g.state === 'approved' && g.until > now && (!g.root || g.root === root)) {
        extra[g.metric] = roundMoney(extra[g.metric] + g.amount)
        ids.push(g.id)
      }
    return {
      ...q,
      ...volumes(relevant, now),
      root: q.period === 'task' ? root : undefined,
      extra,
      grants: ids,
      reset: resetOf(q.period, now),
      minute: match.filter((c) => c.kind === 'model' && issued(c) && c.at > now - 60000 && c.at <= now)
        .length,
      running: chains(t, q, active).size,
    }
  })
}
export function snapshot(s: Store, t: Space, now: number, root?: string) {
  const policies = limits(s, t)
  const rules = entries<Rule>(s, t.id, 'rule')
  const from = Math.min(
    policies.some((v) => v.period === 'month') ? monthStart(now) : todayStart(new Date(now)),
    now - 60000,
    ...rules.map((r) => now - r.window * 60000),
  )
  const rows = charges(s, t.id, from, policies.some((q) => q.period === 'task') ? root : undefined)
  const grants = entries<Grant>(s, t.id, 'grant')
  return { rules, rows, grants, active: running(s, t.id), policies }
}
export function blocked(b: Balance, c: Charge, rows: Charge[], now: number) {
  const label = scopes[b.scope] + (b.period === 'day' ? '今日' : periods[b.period])
  if (c.kind === 'model') {
    if (b.calls && b.used.calls + b.held.calls >= b.calls + b.extra.calls) return label + '调用次数已达上限'
    if (b.tokens && b.used.tokens + b.held.tokens + c.reservedTokens > b.tokens)
      return label + ' Token 剩余额度不足以预留本次上下文'
    const held = rows.filter(
      (x) => x.kind === 'model' && x.status === 'reserved' && Number(x.expires) > now && applies(b, x),
    ).length
    if (b.rpm && b.minute + held >= b.rpm) return scopes[b.scope] + '请求过快，请稍后再试'
  }
  if (b.cost && c.pricing === 'unknown' && (c.kind === 'model' || c.source))
    return (
      label + '费用有硬上限，请先为' + (c.kind === 'model' ? '模型' : '外部服务') + '补齐价格或明确标记免费'
    )
  if (
    b.cost &&
    c.reservedCost > 0 &&
    roundMoney(b.used.cost + b.held.cost + c.reservedCost) > roundMoney(b.cost + b.extra.cost)
  )
    return label + '费用额度不足以预留本次请求'
  return ''
}
function notice(s: Store, t: Space, a: Alert) {
  const old = entry<Alert>(s, t.id, 'alert', a.id)
  if (old && !old.recovered) {
    // A polling refresh changes the observation, never a live handover.
    // If the assignee has left, return the incident to the team owner.
    const owner =
      t.members.find((m) => !m.digital && m.id === old.owner)?.id ||
      t.members.find((m) => m.role === 'owner')!.id
    if (
      old.owner === owner &&
      old.restricted === a.restricted &&
      old.event === a.event &&
      old.value === a.value
    )
      return old
    const updated = {
      ...old,
      owner,
      event: a.event,
      from: a.from,
      to: a.to,
      restricted: a.restricted,
      value: a.value,
      claimed: old.owner === owner ? old.claimed : undefined,
      ack: old.owner === owner || old.resolved ? old.ack : undefined,
      by: old.owner === owner || old.resolved ? old.by : undefined,
    }
    put(s, t.id, 'alert', updated)
    return updated
  }
  if (old) {
    // A budget band only notifies once in its period. A second crossing still enforces its rule.
    const again = { ...a, at: old.at, ack: old.ack, by: old.by }
    put(s, t.id, 'alert', again)
    return again
  }
  put(s, t.id, 'alert', a)
  audit(s, t.id, {
    action: '触发运营告警',
    by: '系统',
    target: a.id,
    reason: a.title,
    after: a,
    root: a.root,
  })
  return a
}
export function recoverAlert(s: Store, t: Space, a: Alert, reason: string, at = Date.now()) {
  if (a.recovered) return
  const after = { ...a, recovered: at, reason }
  put(s, t.id, 'alert', after)
  audit(s, t.id, { action: '恢复运营告警', by: '系统', target: a.id, reason, before: a, after, root: a.root })
}
export function budgetRefused(s: Store, t: Space, b: Balance, reason: string, now: number) {
  const owner = t.members.find((m) => m.role === 'owner')!.id
  const id = fingerprint(['hard', b.id, b.root, b.reset, reason])
  notice(s, t, {
    id,
    scope: b.scope,
    target: b.target,
    owner,
    at: now,
    title: reason,
    rule: 'hard/' + b.id,
    root: b.root,
    value: 0,
    threshold: 0,
    restricted: true,
    until: reason.includes('过快') ? now + 60000 : b.reset,
  })
}
type Observation = Pick<Alert, 'value' | 'event' | 'source' | 'from' | 'to'>
// A timeout is also a failed request. Use the failure aggregate for the ratio,
// and the disjoint timeout / unavailable counts for service availability.
function serviceObservations(rule: Rule, rows: LogSignal[]) {
  const result = new Map<string, Observation>()
  for (const v of rows) {
    if (v.recoveredAt || (rule.logSource !== '*' && rule.logSource !== v.source)) continue
    if (rule.signal === 'failure') {
      if (v.type !== 'failure' || v.total < rule.minimum) continue
    } else if (v.type !== 'timeout' && v.type !== 'unavailable') continue
    const old = result.get(v.source)
    const start = v.consecutiveFrom ?? v.from
    result.set(v.source, {
      source: v.source,
      event: old?.event || v.event,
      from: Math.min(old?.from ?? start, start),
      to: v.to,
      value: rule.signal === 'failure' ? v.rate * 100 : (old?.value || 0) + (v.consecutive ?? v.count),
    })
  }
  return [...result.values()]
}
export function evaluate(
  s: Store,
  t: Space,
  rows: Charge[],
  balances: Balance[],
  rules: Rule[],
  now: number,
  root?: string,
) {
  const active = entries<Alert>(s, t.id, 'alert').filter((a) => !a.recovered)
  const triggered = new Set<string>()
  const hits: Alert[] = []
  const byWindow = new Map<number, LogSignal[]>()
  const restored = new Map<string, number>()
  for (const r of rules) {
    const b = balances.find((q) => q.id === r.limit)
    if (r.signal === 'budget' && (!b || (b.period === 'task' && !root) || !b[r.metric])) continue
    const affected =
      r.signal === 'budget' || r.logSource
        ? []
        : rows.filter((c) => issued(c) && applies(r, c) && c.at > now - r.window * 60000 && c.at <= now)
    const results = affected.filter((c) => c.status !== 'running')
    let value = 0
    switch (r.signal) {
      case 'budget':
        value = (100 * b!.used[r.metric]) / (b![r.metric] + b!.extra[r.metric])
        break
      case 'spend':
        value = volumes(affected, now).used.cost
        break
      case 'failure':
        if (results.length >= r.minimum)
          value = (100 * results.filter((c) => c.status === 'error').length) / results.length
        break
      case 'offline':
        for (const c of results) {
          if (c.status !== 'error') break
          value++
        }
        break
    }
    let observations: Observation[] = [{ value }]
    if (r.logSource) {
      if (!byWindow.has(r.window)) byWindow.set(r.window, logSignals(s, t.id, now - r.window * 60000))
      const signals = byWindow.get(r.window)!
      observations = serviceObservations(r, signals)
      for (const a of active) {
        if (a.rule !== r.id || !a.source) continue
        const signal = signals.find(
          (v) =>
            v.source === a.source &&
            (r.signal === 'failure'
              ? v.type === 'failure'
              : v.type === 'timeout' || v.type === 'unavailable'),
        )
        const at = signal?.recoveredAt ?? signal?.lastRecovery
        if (at && at > a.at) restored.set(a.id, at)
      }
    }
    for (const observation of observations)
      for (const threshold of r.thresholds) {
        const { source } = observation
        if (roundMoney(observation.value) < threshold) continue
        const task = b?.period === 'task' ? root : undefined
        const old = active.find(
          (a) =>
            a.rule === r.id &&
            !restored.has(a.id) &&
            a.source === source &&
            a.threshold === threshold &&
            a.root === task &&
            (!b?.reset || b.reset === a.until),
        )
        const identity = [r.id, threshold, task, b ? b.reset : now]
        const id = old?.id || fingerprint(source ? [...identity, source] : identity)
        triggered.add(id)
        const a = notice(s, t, {
          id,
          at: now,
          scope: r.scope,
          target: r.target,
          rule: r.id,
          root: task,
          title:
            (source ? logComponents[source] || source : scopes[r.scope]) +
            ' · ' +
            signals[r.signal] +
            ' 达到 ' +
            threshold,
          owner: r.owner,
          ...observation,
          value: roundMoney(observation.value),
          threshold,
          restricted: r.restrict && threshold === r.thresholds.at(-1),
          until: b?.reset || 0,
        })
        if (a.restricted) hits.push(a)
      }
  }
  for (const a of active) {
    if (a.rule === 'collection' || (a.root && a.root !== root)) continue
    if (a.rule.startsWith('hard/')) {
      if ((a.until && a.until <= now) || !balances.some((b) => 'hard/' + b.id === a.rule))
        recoverAlert(s, t, a, '周期已重置或配额已解除')
    } else if (!triggered.has(a.id)) recoverAlert(s, t, a, '指标恢复或规则已调整', restored.get(a.id))
  }
  return hits
}

// Collection gaps are raised once per incident, even if several log batches were lost.
// Log-based service rules are opt-in, separate from request-ledger rules.
export function collectGaps(s: Store, t: Space) {
  const now = Date.now()
  const open = entries<Alert>(s, t.id, 'alert').filter((a) => a.rule === 'collection' && !a.recovered)
  const from = Math.min(now - 86400000, ...open.map((a) => a.at))
  const gaps = logSignals(s, t.id, from).filter((v) => v.type === 'collection')
  for (const a of open) {
    const gap = gaps.find((v) => v.event === a.event)
    if (!gap || gap.recoveredAt) recoverAlert(s, t, a, '日志采集已恢复', gap?.recoveredAt)
  }
  for (const gap of gaps) {
    if (gap.recoveredAt) continue
    const id = fingerprint(['collection', gap.event])
    const a: Alert = {
      id,
      rule: 'collection',
      event: gap.event,
      source: gap.source,
      from: gap.from,
      to: gap.to,
      owner: t.members.find((m) => m.role === 'owner')!.id,
      title: '日志采集缺口 · ' + (logComponents[gap.source] || gap.source),
      value: gap.count,
      threshold: 1,
      restricted: false,
      scope: 'team',
      target: t.id,
      at: gap.from,
      until: 0,
    }
    notice(s, t, a)
  }
}
