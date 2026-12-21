import { recordCall, recordRun } from '../jobs/public.ts'
import type { Run, Space, Action } from '@mira/domain/types'
import type { Model } from '@mira/contracts/models'
import { scopeLabels, type Quota } from '@mira/domain/web'
import { check, text, number, required, uid } from '../../domain/core.ts'
import type { Store } from '../../infrastructure/storage/store.ts'
import {
  priceOf,
  roundMoney,
  scopes,
  type Charge,
  type External,
  type ExternalResult,
  type Purpose,
  type Rate,
  type Result,
  type Alert,
} from '@mira/domain/billing'
import {
  audit,
  charge,
  entry,
  entries,
  parseRow,
  rootOf,
  running,
  saveCharge,
  todayStart,
} from './billing-data.ts'
import {
  expireGrants,
  applies,
  balances,
  blocked,
  budgetRefused,
  chains,
  evaluate,
  issued,
  limits,
  recoverAlert,
  runTarget,
  snapshot,
  volumes,
} from './billing-policy.ts'
export { todayStart } from './billing-data.ts'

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

export const cost = (m: Model, input: number, output: number) =>
  priceOf(m) === 'priced' ? roundMoney((input * m.inputPrice! + output * m.outputPrice!) / 1e6) : 0

export function todayCalls(s: Store, t: string): number {
  return Number(
    s.db
      .prepare(
        "SELECT count(*) AS n FROM billingCalls WHERE team=? AND at>=? AND json_extract(body,'$.kind')='model' AND json_extract(body,'$.status') NOT IN ('void','reserved')",
      )
      .get(t, todayStart())!.n,
  )
}

export function admit(s: Store, t: Space, r: Run, m: Model) {
  s.atomic(() => {
    r.modelId ??= m.id
    const active = running(s, t.id)
    for (const q of limits(s, t)) {
      if (!q.concurrent || !applies(q, runTarget(t, r))) continue
      const occupied = chains(t, q, active)
      check(
        occupied.has(r.trace || r.id) || occupied.size < q.concurrent,
        scopes[q.scope] + '并发数已达上限，请稍后再试',
        429,
      )
    }
    r.calls ??= 0
    s.saveRun(t.id, r)
    recordRun(s.db, t.id, r)
  })
}

function root(s: Store, t: Space, r: Run) {
  if (!r.job && r.parent) {
    const row = s.db.prepare('SELECT body FROM runs WHERE team=? AND id=?').get(t.id, r.parent)
    if (row) return rootOf(parseRow<Run>(row))
  }
  return rootOf(r)
}
function newCharge(s: Store, t: Space, r: Run, kind: Charge['kind'], purpose?: Purpose): Charge {
  const task = root(s, t, r)
  const job =
    r.job &&
    s.db
      .prepare(
        "SELECT json_extract(body,'$.assignment.previous') AS previous FROM jobs WHERE team=? AND id=?",
      )
      .get(t.id, r.job)
  const staff =
    r.staffCase &&
    s.db
      .prepare(
        "SELECT json_extract(body,'$.trial') AS trial,json_extract(body,'$.reworks') AS reworks FROM staffCases WHERE team=? AND id=?",
      )
      .get(t.id, r.staffCase)
  const retried =
    !purpose &&
    r.job &&
    s.db
      .prepare(
        "SELECT 1 FROM runs WHERE team=? AND json_extract(body,'$.job')=? AND json_extract(body,'$.status')='error' LIMIT 1",
      )
      .get(t.id, r.job)
  return {
    id: uid(),
    at: Date.now(),
    run: r.id,
    root: task,
    trace: r.trace || r.id,
    parent: r.parent,
    staffCase: r.staffCase,
    ...runTarget(t, r),
    kind,
    purpose: purpose || (r.v === null || (staff && staff.trial) ? 'trial' : retried ? 'retry' : 'live'),
    rework: !!((job && job.previous) || (staff && staff.reworks)),
    status: 'running',
    reservedCost: 0,
    reservedTokens: 0,
    pricing: 'unknown',
  }
}
function modelCharge(c: Charge, m: Model) {
  c.model = m.id
  c.pricing = priceOf(m)
  c.inputPrice = c.pricing === 'free' ? 0 : m.inputPrice
  c.outputPrice = c.pricing === 'free' ? 0 : m.outputPrice
  c.reservedTokens = number(m.context, 1e10, 0)
  c.reservedCost =
    c.pricing === 'priced'
      ? roundMoney((c.reservedTokens * Math.max(m.inputPrice!, m.outputPrice!)) / 1e6)
      : 0
}
function syncRun(s: Store, t: string, r: Run) {
  const all = s.db
    .prepare('SELECT body FROM billingCalls WHERE team=? AND run=?')
    .all(t, r.id)
    .map(parseRow<Charge>)
    .filter((c) => c.kind === 'model' && c.status !== 'void')
  const requests = all.filter(issued)
  const { used, held } = volumes(all)
  r.calls = requests.length
  // A provider can report an actual zero. Preserve undefined until it has
  // reported a value, so the probe and runtime can detect a missing meter.
  r.inputTokens = requests.some((c) => c.input != null)
    ? requests.reduce((a, c) => a + (c.input || 0), 0)
    : undefined
  r.outputTokens = requests.some((c) => c.output != null)
    ? requests.reduce((a, c) => a + (c.output || 0), 0)
    : undefined
  r.tokens = used.tokens
  r.cost = requests.some((c) => c.amount != null) ? used.cost : undefined
  r.estimated = requests.some((c) => c.estimated && !c.receipt) || undefined
  r.reservedCost = held.cost || undefined
  r.reservedTokens = held.tokens || undefined
  s.saveRun(t, r)
}
export function syncStoredRun(s: Store, t: string, id: string) {
  const row = s.db.prepare('SELECT body FROM runs WHERE team=? AND id=?').get(t, id)
  if (row) syncRun(s, t, parseRow<Run>(row))
}

// Return a refusal from inside the transaction so its evidence commits before throwing 429.
function authorize(s: Store, t: Space, r: Run, c: Charge) {
  expireGrants(s, t, c.at)
  const { rules, rows, policies, active, grants } = snapshot(s, t, c.at, c.root)
  const previous = rows.filter((x) => x.id !== c.id)
  const budget = balances(t, policies, previous, active, grants, c.at, c.root)
  const matching = budget.filter((q) => applies(q, c))
  const restriction = evaluate(s, t, previous, budget, rules, c.at, c.root).find((a) => applies(a, c))
  let refusal = restriction
    ? '运营规则限制新增请求，' + restriction.title + '，请联系预算管理员或等待指标恢复'
    : ''
  for (const q of matching) {
    if (refusal) break
    refusal = blocked(q, c, previous, c.at)
    if (refusal) budgetRefused(s, t, q, refusal, c.at)
  }
  audit(s, t.id, {
    action: refusal ? '拦截调用' : c.status === 'reserved' ? '预留额度' : '放行调用',
    target: c.kind,
    by: c.user,
    reason: refusal || '已核对适用额度',
    root: c.root,
    run: c.run,
    staffCase: c.staffCase,
    call: c.id,
    before: matching,
    after: {
      pricing: c.pricing,
      inputPrice: c.inputPrice,
      outputPrice: c.outputPrice,
      cost: c.reservedCost,
      tokens: c.reservedTokens,
      restriction: restriction?.id,
    },
  })
  if (!refusal) {
    for (const a of entries<Alert>(s, t.id, 'alert')) {
      if (
        !a.recovered &&
        a.rule.startsWith('hard/') &&
        (!a.root || a.root === c.root) &&
        matching.some((b) => 'hard/' + b.id === a.rule && (!b.cost || c.reservedCost > 0))
      )
        recoverAlert(s, t, a, '本次额度校验已通过')
    }
    saveCharge(s, t.id, c)
    recordCall(s.db, t.id, c)
    if (c.kind === 'model') syncRun(s, t.id, r)
  }
  return { id: c.id, refusal }
}
function checked(result: { id: string; refusal: string }) {
  check(!result.refusal, result.refusal, 429)
  return result.id
}
export function beginCall(s: Store, t: Space, r: Run, m: Model, purpose?: Purpose): string {
  return checked(
    s.atomic(() => {
      const c = newCharge(s, t, r, 'model', purpose)
      modelCharge(c, m)
      return authorize(s, t, r, c)
    }),
  )
}
// Optional split phase for dispatchers which must acquire an upstream slot first.
// Unsent holds never appear in request counts. Dispatch rechecks all live limits and prices.
export function reserveCall(s: Store, t: Space, r: Run, m: Model, purpose?: Purpose): string {
  return checked(
    s.atomic(() => {
      const c = newCharge(s, t, r, 'model', purpose)
      modelCharge(c, m)
      c.status = 'reserved'
      c.expires = c.at + 60000
      return authorize(s, t, r, c)
    }),
  )
}
export function dispatchCall(s: Store, t: Space, r: Run, m: Model, id: string) {
  return checked(
    s.atomic(() => {
      const c = required(charge(s, t.id, id))
      check(
        c.run === r.id && c.model === m.id && c.status === 'reserved' && Number(c.expires) > Date.now(),
        '预留已过期或已使用，请重新申请',
      )
      c.status = 'running'
      c.at = Date.now()
      delete c.expires
      modelCharge(c, m)
      return authorize(s, t, r, c)
    }),
  )
}
export function releaseReservation(s: Store, t: Space, r: Run, id: string) {
  s.atomic(() => {
    const c = required(charge(s, t.id, id))
    check(c.run === r.id && c.status === 'reserved', '只能释放未发出的预留')
    saveCharge(s, t.id, { ...c, status: 'void', end: Date.now() })
    syncRun(s, t.id, r)
    audit(s, t.id, {
      action: '释放预留',
      by: c.user,
      target: id,
      reason: '请求尚未发出',
      root: c.root,
      run: r.id,
      call: id,
      staffCase: c.staffCase,
    })
  })
}
export function refreshAlerts(s: Store, t: Space, task?: string) {
  const now = Date.now()
  expireGrants(s, t, now)
  const { rules, rows, policies, active, grants } = snapshot(s, t, now, task)
  const budget = balances(t, policies, rows, active, grants, now, task)
  evaluate(s, t, rows, budget, rules, now, task)
  return budget
}

export function endCall(s: Store, t: Space, r: Run, id: string, result: Result): void {
  s.atomic(() => {
    const c = required(charge(s, t.id, id))
    check(c.kind === 'model' && c.run === r.id && issued(c), '调用与运行不匹配')
    if (c.status !== 'running') return
    c.status = result.status
    c.end = Date.now()
    if (result.input != null) c.input = number(result.input, 1e12, 0)
    if (result.output != null) c.output = number(result.output, 1e12, 0)
    c.estimated = !!result.estimated
    c.pending = c.input == null || c.output == null
    if (c.pricing === 'free') c.amount = 0
    else if (c.pricing === 'priced' && !c.pending)
      c.amount = roundMoney((c.input! * c.inputPrice! + c.output! * c.outputPrice!) / 1e6)
    c.original = c.amount
    saveCharge(s, t.id, c)
    recordCall(s.db, t.id, c)
    syncRun(s, t.id, r)
    refreshAlerts(s, t, c.root)
  })
}
export function beginExternal(s: Store, t: Space, r: Run, x: External): string {
  return checked(
    s.atomic(() => {
      const c = newCharge(s, t, r, x.kind)
      c.service = text(x.service, 240)
      if (x.id) {
        c.id = text(x.id, 180)
        const prior = charge(s, t.id, c.id)
        if (prior) {
          check(
            prior.kind === x.kind && prior.service === c.service && prior.root === c.root,
            '外部计量编号冲突',
          )
          return { id: prior.id, refusal: '' }
        }
      }
      const rate =
        entry<Rate>(s, t.id, 'rate', x.kind + '/' + c.service) || entry<Rate>(s, t.id, 'rate', x.kind + '/*')
      c.source = rate?.source
      c.price = rate?.price
      c.unit = rate?.unit || '次'
      c.units = x.units ?? 1
      check(Number.isFinite(c.units) && c.units >= 0, '计量单位无效')
      c.pricing = c.price == null ? 'unknown' : c.price === 0 ? 'free' : 'priced'
      c.reservedCost = roundMoney((c.price || 0) * c.units)
      return authorize(s, t, r, c)
    }),
  )
}
export function endExternal(s: Store, t: Space, r: Run, id: string, result: ExternalResult): void {
  s.atomic(() => {
    const c = required(charge(s, t.id, id))
    check(c.kind !== 'model' && c.root === root(s, t, r), '外部调用与任务不匹配')
    if (c.status !== 'running') return
    c.status = result.status
    c.end = Date.now()
    c.units = result.units ?? c.units
    check(c.units != null && Number.isFinite(c.units) && c.units >= 0, '计量数量无效')
    if (result.amount != null) {
      check(Number.isFinite(result.amount) && result.amount >= 0, '服务回传金额无效')
      c.amount = roundMoney(result.amount)
      c.source = 'provider'
      c.pricing = 'priced'
    } else if (c.price != null) {
      c.amount = roundMoney(c.price * c.units)
      c.estimated = c.price > 0
      c.source = 'estimate'
    } else c.pending = c.source === 'provider'
    c.original = c.amount
    saveCharge(s, t.id, c)
    recordCall(s.db, t.id, c, r.isolation)
    refreshAlerts(s, t, c.root)
  })
}
// Called after Store.recoverInterruptedRuns. Never infer that an interrupted request was free.
export function recoverBilling(s: Store): void {
  if (!s.db.isTransaction) return s.atomic(() => recoverBilling(s))
  const rows = s.db
    .prepare(
      "SELECT team,body FROM billingCalls WHERE json_extract(body,'$.status') IN ('reserved','running')",
    )
    .all()
  for (const row of rows) {
    const c = parseRow<Charge>(row)
    const sent = c.status === 'running'
    const next: Charge = { ...c, end: Date.now(), status: sent ? 'error' : 'void', pending: sent }
    saveCharge(s, String(row.team), next)
    recordCall(s.db, String(row.team), next)
    if (c.kind === 'model') syncStoredRun(s, String(row.team), c.run)
  }
}

export { metrics } from './billing-report.ts'
