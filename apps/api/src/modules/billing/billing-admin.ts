import type { Store } from '../../infrastructure/storage/store.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import {
  scopes,
  periods,
  dimensions,
  services,
  signals,
  sourceNames,
  roundMoney,
  type Rule,
  type Rate,
  type Target,
  type Alert,
  type Baseline,
  type Limit,
  type Grant,
  type Invoice,
} from '@mira/domain/billing'
import { allow, check, text, number, uid, required } from '../../domain/core.ts'
import { audit, entries, entry, charge, saveCharge, put, remove } from './billing-data.ts'
import { limits, limitKey, resetOf, recoverAlert, issued } from './billing-policy.ts'
import { refreshAlerts, setQuota, syncStoredRun } from './usage.ts'
import { canReadRoot, caseScope } from './billing-access.ts'

function amount(v: unknown, min = 0) {
  check(
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= 1e8 && roundMoney(v) >= min,
    '金额或阈值超出可选范围',
  )
  return roundMoney(v)
}
function ref(v: unknown) {
  const id = text(v, 180)
  check(/^[a-zA-Z0-9_.:/-]+$/.test(id) && !id.includes('://') && !/^sk-/i.test(id), '请填写有效编号')
  return id
}
function note(v: unknown) {
  const a = text(v, 240)
  check(
    !/https?:\/\/|bearer\s|sk-[\w-]{8,}|password|api[_ -]?key|cookie|authorization|密钥|密码|令牌|凭据|[\u0000-\u001f]/i.test(
      a,
    ),
    '请移除链接或敏感信息后再提交',
  )
  return a
}
function target(s: Store, t: Space, x: Action): Target {
  check(Object.hasOwn(scopes, x.scope), '请选择预算对象')
  const scope: Target['scope'] = x.scope
  const id = scope === 'platform' || scope === 'team' ? t.id : text(x.target, 180)
  const valid =
    scope === 'agent'
      ? t.agents
      : scope === 'employee'
        ? t.employees
        : scope === 'model'
          ? s.providers(t.id)
          : scope === 'member'
            ? t.members.filter((m) => !m.digital)
            : [t]
  check(
    valid?.some((v) => v.id === id),
    '预算对象不可用',
  )
  return { scope, target: id }
}
function changeLimit(s: Store, t: Space, user: string, x: Action, platform: boolean) {
  const old = limits(s, t)
  const del = x.op === 'limit.remove'
  const previous = del ? required(old.find((q) => q.id === x.id)) : undefined
  const object = previous || target(s, t, x)
  const period: Limit['period'] = previous?.period || x.period
  check(Object.hasOwn(periods, period), '请选择限制周期')
  allow((object.scope === 'platform') === platform && (!platform || period === 'month'))
  const id = limitKey(object, period)
  check(!del || previous?.id === id, '每日总额度请在团队或平台管理中调整')
  const before = old.find((q) => q.id === id)
  const reason = note(x.reason)
  const next: Limit | undefined = del
    ? undefined
    : {
        scope: object.scope,
        target: object.target,
        period,
        id,
        calls: number(x.calls ?? 0, 1e6, 0),
        tokens: number(x.tokens ?? 0, 1e10, 0),
        cost: amount(x.cost ?? 0),
        rpm: period === 'day' ? number(x.rpm ?? 0, 60000, 0) : 0,
        concurrent: period === 'day' ? number(x.concurrent ?? 0, 200, 0) : 0,
      }
  check(!next || next.calls || next.cost || next.tokens || next.rpm || next.concurrent, '请设置至少一项限制')
  if (period === 'day' && object.scope !== 'employee') {
    setQuota(t, s.providers(t.id), {
      ...next,
      op: del ? 'quota.remove' : 'quota.save',
      scope: object.scope,
      id: object.target,
    })
    s.write(t)
  } else if (next) put(s, t.id, 'limit', next)
  else remove(s, t.id, 'limit', id)
  audit(s, t.id, {
    by: user,
    action: del ? '移除预算限制' : '调整预算限制',
    target: id,
    reason,
    before,
    after: next,
  })
  for (const g of entries<Grant>(s, t.id, 'grant')) {
    if (g.limit === id && !next?.[g.metric] && ['pending', 'approved'].includes(g.state)) {
      const after = { ...g, state: 'expired' as const }
      put(s, t.id, 'grant', after)
      audit(s, t.id, {
        by: user,
        action: '收回临时额度',
        target: g.id,
        reason: '原预算已移除',
        before: g,
        after,
      })
    }
  }
  for (const a of entries<Alert>(s, t.id, 'alert'))
    if (a.rule === 'hard/' + id) recoverAlert(s, t, a, '预算已调整，下一次请求重新校验')
  refreshAlerts(s, t)
  return { id }
}
function decide(s: Store, t: Space, user: string, x: Action, platform: boolean) {
  const g = required(entry<Grant>(s, t.id, 'grant', ref(x.id)))
  allow((g.scope === 'platform') === platform)
  check(g.state === 'pending' && g.until > Date.now(), '申请已处理或已到期', 409)
  check(typeof x.approve === 'boolean', '请选择审批结论')
  if (x.approve) {
    check(
      limits(s, t).some((v) => v.id === g.limit && v[g.metric]),
      '原预算已变更，请重新申请',
    )
    check(
      t.members.some((m) => m.id === g.user && !m.digital),
      '申请人已离开团队',
    )
  }
  const after: Grant = {
    ...g,
    by: user,
    decided: Date.now(),
    note: note(x.reason),
    state: x.approve ? 'approved' : 'rejected',
  }
  put(s, t.id, 'grant', after)
  audit(s, t.id, {
    by: user,
    target: g.id,
    action: x.approve ? '批准临时提额' : '驳回临时提额',
    reason: after.note!,
    before: g,
    after,
    root: g.root,
  })
  if (x.approve) {
    for (const a of entries<Alert>(s, t.id, 'alert'))
      if (a.rule === 'hard/' + g.limit && a.root === g.root)
        recoverAlert(s, t, a, '临时提额已获批，下一次请求重新校验')
    refreshAlerts(s, t, g.root)
  }
  return { id: g.id }
}
export function platformChange(s: Store, t: Space, user: string, x: Action) {
  allow(s.registry.operator(user))
  if (x.op === 'grant.decide') return decide(s, t, user, x, true)
  check(['limit.save', 'limit.remove'].includes(x.op), '请选择平台预算操作')
  return changeLimit(s, t, user, x, true)
}
function request(s: Store, t: Space, me: Member, x: Action) {
  const q = required(
    limits(s, t).find((v) => v.id === x.limit),
    '请先设置预算',
  )
  allow(me.role === 'owner' || (q.scope === 'member' && q.target === me.id) || q.scope === 'team')
  const metric: Grant['metric'] = x.metric
  check((metric === 'cost' || metric === 'calls') && q[metric] > 0, '该对象没有对应限额')
  const now = Date.now()
  const until = number(x.until, Math.min(resetOf(q.period) || Infinity, now + 366 * 86400000), now + 1)
  const root = q.period === 'task' ? ref(x.root) : undefined
  if (root) {
    const stored = s.db
      .prepare(
        "SELECT json_extract(body,'$.user') AS owner,json_extract(body,'$.staffCase') AS staffCase FROM runs WHERE team=? AND coalesce(json_extract(body,'$.job'),json_extract(body,'$.trace'),id)=? LIMIT 1",
      )
      .get(t.id, root)
    allow(
      stored &&
        (me.role === 'owner' || stored.owner === me.id) &&
        caseScope(s, t, me).canRead(stored.staffCase as string),
    )
  }
  const g: Grant = {
    id: uid(),
    limit: q.id,
    scope: q.scope,
    target: q.target,
    metric,
    root,
    amount: metric === 'cost' ? amount(x.amount, 1e-8) : number(x.amount, 1e6),
    at: now,
    until,
    user: me.id,
    reason: note(x.reason),
    state: 'pending',
  }
  put(s, t.id, 'grant', g)
  audit(s, t.id, { by: me.id, action: '申请临时额度', target: g.id, reason: g.reason, after: g, root })
  return { id: g.id }
}
export const assigned = (t: Space, a: Alert) =>
  t.members.find((m) => m.id === a.owner && !m.digital) || t.members.find((m) => m.role === 'owner')!
function configureRule(s: Store, t: Space, user: string, x: Action) {
  const before = x.id ? required(entry<Rule>(s, t.id, 'rule', ref(x.id))) : undefined
  const id = before?.id || uid()
  let after: Rule | undefined
  if (x.op === 'rule.remove') {
    check(before, '找不到规则')
    remove(s, t.id, 'rule', id)
  } else {
    check(
      Object.hasOwn(signals, x.signal) &&
        Array.isArray(x.thresholds) &&
        x.thresholds.length > 0 &&
        x.thresholds.length <= 10,
      '请填写告警类型和阈值',
    )
    const thresholds: number[] = x.thresholds.map((v: unknown) =>
      x.signal === 'offline' ? number(v, 10000) : amount(v, 1e-8),
    )
    check(new Set(thresholds).size === thresholds.length, '告警档位不能重复')
    check(
      !['budget', 'failure'].includes(x.signal) || thresholds.every((v) => v <= 100),
      '百分比应大于 0 且不超过 100',
    )
    const metric: Rule['metric'] = x.metric || 'cost'
    const limit =
      x.signal === 'budget'
        ? required(
            limits(s, t).find((v) => v.id === x.limit),
            '请指定预算',
          )
        : undefined
    check(Object.hasOwn(dimensions, metric) && (!limit || limit[metric] > 0), '该对象未设置此预算')
    const o = limit || target(s, t, x)
    allow(o.scope !== 'platform' || !!limit)
    const owner = required(
      t.members.find((m) => m.id === x.owner && !m.digital),
      '请选择团队内的责任人',
    )
    after = {
      id,
      scope: o.scope,
      target: o.target,
      limit: limit?.id,
      thresholds: thresholds.sort((a, b) => a - b),
      signal: x.signal,
      metric,
      window: number(x.window ?? 60, 1440),
      minimum: number(x.minimum ?? 1, 1e6),
      restrict: x.restrict === true,
      owner: owner.id,
    }
    if (x.logSource) {
      check(
        (x.signal === 'offline' || x.signal === 'failure') && o.scope === 'team',
        '日志信号仅适用于团队的服务不可用或失败率告警',
      )
      after.logSource = x.logSource === '*' ? '*' : ref(x.logSource)
    }
    put(s, t.id, 'rule', after)
  }
  for (const a of entries<Alert>(s, t.id, 'alert')) if (a.rule === id) recoverAlert(s, t, a, '告警规则已调整')
  audit(s, t.id, {
    by: user,
    target: id,
    action: after ? '更新告警规则' : '移除告警规则',
    reason: note(x.reason),
    before,
    after,
  })
  refreshAlerts(s, t)
  return { id }
}
function invoice(s: Store, t: Space, me: Member, x: Action) {
  const reason = note(x.reason)
  const { canRead } = caseScope(s, t, me)
  const now = Date.now()
  const manual = x.op === 'invoice.match'
  const rows = manual ? [x] : x.rows
  check(Array.isArray(rows) && rows.length > 0 && rows.length <= 500, '每批请提交 1 到 500 条账单')
  let adjusted = 0,
    unmatched = 0,
    duplicates = 0
  for (const row of rows) {
    check(row && typeof row === 'object')
    const id = ref(row.id)
    const before = entry<Invoice>(s, t.id, 'invoice', id)
    if (manual) check(before && !before.matched, '这笔账单已处理或不存在')
    else if (before) {
      check(
        before.amount === amount(row.amount) &&
          before.call === ref(row.call) &&
          before.input === row.input &&
          before.output === row.output,
        '同一回执存在不同账单，请核对',
        409,
      )
      duplicates++
      continue
    }
    const call = ref(row.call)
    const bill: Invoice = before || {
      id,
      at: now,
      call,
      amount: amount(row.amount),
      input: row.input == null ? undefined : number(row.input, 1e12, 0),
      output: row.output == null ? undefined : number(row.output, 1e12, 0),
      by: me.id,
    }
    const c = charge(s, t.id, call)
    if (!c || !canRead(c.staffCase) || !issued(c) || c.status === 'running') {
      check(!manual, '未找到可对账的已结束调用')
      put(s, t.id, 'invoice', bill)
      audit(s, t.id, { action: '账单待匹配', target: id, by: me.id, receipt: id, reason, after: bill })
      unmatched++
      continue
    }
    if (c.receipt) {
      const prior = entry<Invoice>(s, t.id, 'invoice', c.receipt)
      if (
        !manual &&
        prior?.amount === bill.amount &&
        prior.input === bill.input &&
        prior.output === bill.output
      ) {
        duplicates++
        continue
      }
      check(row.corrects === c.receipt, '本调用已核对，如需更正请指定上一次回执编号', 409)
    }
    const prior = { ...c }
    bill.matched = call
    bill.prior = c.amount
    bill.delta = roundMoney(bill.amount - (c.amount ?? 0))
    c.amount = bill.amount
    c.receipt = id
    if (c.kind === 'model') {
      c.input = bill.input ?? c.input
      c.output = bill.output ?? c.output
      c.pending = c.input == null || c.output == null
    } else c.pending = false
    saveCharge(s, t.id, c)
    put(s, t.id, 'invoice', bill)
    if (c.kind === 'model') syncStoredRun(s, t.id, c.run)
    audit(s, t.id, {
      action: '账单差额调整',
      target: id,
      by: me.id,
      receipt: id,
      run: c.run,
      call,
      root: c.root,
      staffCase: c.staffCase,
      reason,
      before: prior,
      after: { bill, charge: c },
    })
    adjusted = roundMoney(adjusted + bill.delta)
  }
  refreshAlerts(s, t)
  return { adjusted, unmatched, duplicates }
}
export function manage(s: Store, t: Space, me: Member, x: Action) {
  const user = me.id
  if (x.op === 'grant.request') return request(s, t, me, x)
  if (['alert.ack', 'alert.claim', 'alert.transfer', 'alert.resolve'].includes(x.op)) {
    const a = required(entry<Alert>(s, t.id, 'alert', ref(x.id)))
    const owner = assigned(t, a)
    allow((me.role === 'owner' || owner.id === user) && canReadRoot(s, t, me, a.root))
    const now = Date.now()
    check(!a.resolved && !a.recovered && (!a.until || a.until > now), '告警已经解决、恢复或到期', 409)
    check(x.revision == null || x.revision === (a.revision || 0), '告警已更新，请刷新后重试', 409)
    const after: Alert = { ...a, owner: owner.id, revision: (a.revision || 0) + 1 }
    let action = '确认运营告警'
    if (x.op === 'alert.claim') {
      check(!a.claimed && !a.ack, '告警已经认领或确认，请刷新后查看', 409)
      after.owner = user
      after.claimed = now
      action = '认领运营告警'
    } else if (x.op === 'alert.transfer') {
      const next = t.members.find((m) => m.id === x.owner && !m.digital && m.id !== owner.id)
      check(next, '请选择其他团队成员接手')
      allow(canReadRoot(s, t, next, a.root), '接收人无权查看该任务')
      after.owner = next.id
      after.transferredBy = user
      after.transferred = now
      delete after.claimed
      delete after.ack
      delete after.by
      action = '转交运营告警'
    } else {
      if (x.op === 'alert.resolve') {
        // Resolution records the operator's work. Only a fresh policy
        // evaluation may recover the signal or lift a restriction.
        after.resolvedBy = user
        after.resolved = now
        action = '解决运营告警'
      } else check(!a.ack, '告警已确认', 409)
      after.ack ??= now
      after.by ??= user
    }
    put(s, t.id, 'alert', after)
    audit(s, t.id, {
      action,
      by: user,
      target: a.id,
      reason: note(x.reason),
      before: a,
      after,
      root: a.root,
    })
    return { id: a.id }
  }
  allow(me.role === 'owner')
  switch (x.op) {
    case 'limit.save':
    case 'limit.remove':
      return changeLimit(s, t, user, x, false)
    case 'grant.decide':
      return decide(s, t, user, x, false)
    case 'invoice.import':
    case 'invoice.match':
      return invoice(s, t, me, x)
    case 'rule.save':
    case 'rule.remove':
      return configureRule(s, t, user, x)
    case 'rate.save': {
      check(Object.hasOwn(services, x.kind) && Object.hasOwn(sourceNames, x.source), '请选择外部计费来源')
      const service = x.service === '*' ? '*' : ref(x.service)
      const id = x.kind + '/' + service
      const before = entry<Rate>(s, t.id, 'rate', id)
      const after: Rate = {
        id,
        kind: x.kind,
        service,
        unit: note(x.unit),
        source: x.source,
        price:
          x.source === 'unknown' || (x.source === 'provider' && x.price == null)
            ? undefined
            : amount(x.price),
      }
      check(after.unit.length <= 16, '计费单位不超过 16 字')
      put(s, t.id, 'rate', after)
      audit(s, t.id, { action: '调整外部单价', by: user, target: id, before, after, reason: note(x.reason) })
      return { id }
    }
    case 'baseline.save': {
      const id = ref(x.id)
      check(
        t.employees?.some((e) => e.id === id),
        '请选择数字员工',
      )
      const before = entry<Baseline>(s, t.id, 'baseline', id)
      const from = number(x.from, Date.now())
      const after: Baseline = {
        id,
        minutes: amount(x.minutes, 0.01),
        hourly: amount(x.hourly, 0.01),
        reviewMinutes: amount(x.reviewMinutes),
        sample: number(x.sample, 1e6),
        from,
        to: number(x.to, Date.now(), from),
      }
      put(s, t.id, 'baseline', after)
      audit(s, t.id, { action: '更新人工对照', by: user, target: id, before, after, reason: note(x.reason) })
      return { id }
    }
    default:
      check(false, '未知的运营操作')
  }
}
