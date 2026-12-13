import type { Run, Space, Model, Member, Action } from '../shared/types.ts'
import { canPublish, effectiveBudget } from '../shared/types.ts'
import { scopeLabels, type Quota, type Aggregate, type Metrics } from '../shared/web.ts'
import { check, text, number, allow } from './core.ts'
import type { Store } from './store.ts'

export function setQuota(team: Space, models: Model[], x: Action) {
  const scope: Quota['scope'] = x.scope
  check(Object.hasOwn(scopeLabels, scope), '请选择配额类型')
  const id = scope === 'team' ? team.id : text(x.id, 120)
  const obj =
    scope === 'member' ? team.members : scope === 'agent' ? team.agents : scope === 'model' ? models : [team]
  const target = obj.find((a) => a.id === id)
  check(target || x.op === 'quota.remove', '配额对象不可用')
  const next = (team.quotas || []).filter((q) => q.scope !== scope || q.id !== id)
  if (x.op === 'quota.save') {
    check(typeof x.cost === 'number' && Number.isFinite(x.cost) && x.cost >= 0 && x.cost <= 1e8, '请检查金额')
    const quota: Quota = {
      scope,
      id,
      calls: number(x.calls, 1e6, 0),
      tokens: number(x.tokens, 1e10, 0),
      rpm: number(x.rpm, 60000, 0),
      concurrent: number(x.concurrent, 200, 0),
      cost: x.cost,
    }
    check(quota.calls || quota.tokens || quota.rpm || quota.concurrent || quota.cost, '请设置至少一项限制')
    next.push(quota)
  } else check(x.op === 'quota.remove')
  team.quotas = next
  return (
    scopeLabels[scope] + ' · ' + (!target ? '已删除' : 'draft' in target ? target.draft.name : target.name)
  )
}

export const todayStart = (d = new Date()) => d.setHours(0, 0, 0, 0)
const applies = (q: Quota, r: Run) =>
  q.scope === 'team' || (q.scope === 'member' ? r.user : q.scope === 'agent' ? r.agentId : r.modelId) === q.id
const money = (n: number) => Math.round(n * 1e8) / 1e8
export const cost = (m: Model, input: number, output: number) =>
  money((input * (m.inputPrice || 0) + output * (m.outputPrice || 0)) / 1e6)
const group = (id: string, name: string): Aggregate => ({
  id,
  name,
  calls: 0,
  errors: 0,
  ms: 0,
  cost: 0,
  tokens: 0,
  completed: 0,
  stopped: 0,
  good: 0,
  bad: 0,
})
function add(sum: Aggregate, r: Run, reserve = false) {
  sum.calls += r.calls || 1
  sum.errors += Number(r.status === 'error')
  sum.completed += Number(r.status === 'done')
  sum.stopped += Number(r.status === 'cancelled')
  sum.ms += r.ms
  sum.tokens += reserve && r.status === 'running' ? r.reservedTokens || 0 : r.tokens
  sum.cost = money(sum.cost + (reserve && r.status === 'running' ? r.reservedCost || 0 : r.cost || 0))
  if (r.rating) sum[r.rating]++
}
function since(store: Store, team: string, at: number, includeActive = false) {
  return store.db
    .prepare(
      "SELECT body FROM runs WHERE team=? AND (at>=? OR (?=1 AND json_extract(body,'$.status')='running')) ORDER BY at DESC",
    )
    .all(team, at, Number(includeActive))
    .map((r) => JSON.parse(String(r.body)) as Run)
}
function summarize(q: Quota, all: Run[]) {
  const current = all.filter((r) => applies(q, r))
  const usage = group(q.id, '今日占用')
  const midnight = todayStart(),
    cutoff = Date.now() - 60000
  let minute = 0
  const active = new Set<string>()
  for (const r of current) {
    if (r.at >= midnight || r.status === 'running') add(usage, r, true)
    if (r.at >= cutoff) minute += r.calls || 1
    if (r.status === 'running') active.add(r.trace || r.id)
  }
  return { ...q, usage, minute, running: active.size }
}
// Synchronous check and insert in the same SQLite transaction. Reserve a full
// context for the in-flight request, settle provider usage when it finishes.
export function admit(store: Store, team: Space, run: Run, m: Model) {
  store.atomic(() => {
    check(
      store.today(team.id) < effectiveBudget(team),
      team.ceiling && team.ceiling <= team.budget
        ? '今日运行次数已达平台分配上限，请联系部署管理员'
        : '今日运行次数已达团队上限，请联系管理员调整额度',
      429,
    )
    run.reservedTokens = m.context
    run.reservedCost = money((m.context * Math.max(m.inputPrice || 0, m.outputPrice || 0)) / 1e6)
    const policies = team.quotas?.filter((q) => applies(q, run))
    if (policies?.length) {
      const all = since(store, team.id, Math.min(todayStart(), Date.now() - 60000), true)
      for (const q of policies) {
        const { usage, minute, running } = summarize(q, all)
        const label = scopeLabels[q.scope]
        check(!q.calls || usage.calls < q.calls, label + '今日次数已达上限', 429)
        check(
          !q.tokens || usage.tokens + run.reservedTokens <= q.tokens,
          label + '今日 Token 剩余额度不足以预留本次上下文',
          429,
        )
        check(
          !q.cost || money(usage.cost + run.reservedCost) <= q.cost,
          label + '今日费用额度不足以预留本次请求',
          429,
        )
        check(!q.rpm || minute < q.rpm, label + '请求过快，请稍后再试', 429)
        const sameChain = all.some((r) => r.status === 'running' && r.trace === run.trace && applies(q, r))
        check(!q.concurrent || sameChain || running < q.concurrent, label + '并发数已达上限，请稍后再试', 429)
      }
    }
    store.saveRun(team.id, run)
  })
}
export function metrics(store: Store, team: Space, me: Member, x: Action): Metrics {
  const days = number(x.days || 7, 90)
  const dates = new Map<string, Aggregate>()
  const start = new Date(todayStart())
  start.setDate(start.getDate() - days + 1)
  for (let i = 0; i < days; i++) {
    const date = new Date(start)
    date.setDate(date.getDate() + i)
    const key = String(date.getTime())
    dates.set(key, group(key, date.getMonth() + 1 + '/' + date.getDate()))
  }
  const totals = group('all', '合计'),
    members = new Map<string, Aggregate>(),
    models = new Map<string, Aggregate>(),
    agents = new Map<string, Aggregate>(),
    durations: number[] = []
  const all = since(store, team.id, Math.min(start.getTime(), Date.now() - 60000), true)
  const manager = canPublish(me.role)
  if (x.user && !manager) allow(x.user === me.id)
  function record(map: Map<string, Aggregate>, id: string, name: string, r: Run) {
    if (!map.has(id)) map.set(id, group(id, name))
    add(map.get(id)!, r)
  }
  for (const r of all) {
    if (
      r.at < start.getTime() ||
      (!manager && r.user !== me.id) ||
      (x.agent && r.agentId !== x.agent) ||
      (x.user && r.user !== x.user) ||
      (x.model && x.model !== (r.modelId || r.model))
    )
      continue
    add(totals, r)
    add(dates.get(String(todayStart(new Date(r.at)))) || group('', ''), r)
    record(members, r.user, r.by, r)
    record(models, r.modelId || r.model, r.model, r)
    record(agents, r.agentId, r.agent, r)
    if (r.status === 'done') durations.push(r.ms)
  }
  const ranked = (map: Map<string, Aggregate>) => [...map.values()].sort((a, b) => b.calls - a.calls)
  const quotas = (team.quotas || [])
    .filter((q) => manager || (q.scope === 'member' && q.id === me.id))
    .map((q) => summarize(q, all))
  durations.sort((a, b) => a - b)
  return {
    since: start.getTime(),
    totals,
    days: [...dates.values()],
    members: ranked(members),
    agents: ranked(agents),
    models: ranked(models),
    quotas,
    p95: durations[Math.ceil(durations.length * 0.95) - 1] || 0,
  }
}

// Each extra turn reserves one more context against the live limits. The
// existing execution still occupies just one concurrency slot.
export function reserveNext(store: Store, team: Space, r: Run, m: Model) {
  store.atomic(() => {
    check(store.today(team.id) < effectiveBudget(team), '团队运行额度已用完', 429)
    const all = since(store, team.id, Math.min(todayStart(), Date.now() - 60000), true).filter(
      (x) => x.id !== r.id,
    )
    const tokens = r.tokens + m.context,
      budget = money((r.cost || 0) + (m.context * Math.max(m.inputPrice || 0, m.outputPrice || 0)) / 1e6)
    for (const q of team.quotas || []) {
      if (!applies(q, r)) continue
      const { usage, minute } = summarize(q, all)
      check(!q.calls || usage.calls + (r.calls || 1) < q.calls, '今日次数已达上限', 429)
      check(!q.rpm || minute + (r.calls || 1) < q.rpm, '请求过快，请稍后再试', 429)
      check(!q.tokens || usage.tokens + tokens <= q.tokens, '剩余 Token 不足以执行下一步', 429)
      check(!q.cost || money(usage.cost + budget) <= q.cost, '费用额度不足以执行下一步', 429)
    }
    r.calls = (r.calls || 1) + 1
    r.reservedTokens = tokens
    r.reservedCost = budget
    store.saveRun(team.id, r)
  })
}
