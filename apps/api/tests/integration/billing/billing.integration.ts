import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { privateScope, uid, AppError } from '../../../src/domain/core.ts'
import { trialGrant } from '../../../src/domain/staff-access.ts'
import {
  admit,
  beginCall,
  reserveCall,
  releaseReservation,
  dispatchCall,
  endCall,
  beginExternal,
  endExternal,
  todayCalls,
} from '../../../src/modules/billing/usage.ts'
import { metrics } from '../../../src/modules/billing/billing-report.ts'
import { billingTodos } from '../../../src/modules/billing/billing.ts'
import { recordModelPrice, charge, entries } from '../../../src/modules/billing/billing-data.ts'
import { billingApi } from '../../../src/modules/billing/billing-api.ts'
import { logGap, logRecovered, emitEvent } from '../../../src/modules/logs/logs-data.ts'
import { logsApi } from '../../../src/modules/logs/logs-query.ts'
import { billingCsv, overviewCsv } from '@mira/domain/billing-csv'
import { billingFilters, billingLogPath, billingPath, emptyFilters } from '@mira/domain/billing-navigation'
import {
  priceOf,
  ratio,
  type Report,
  type Panel,
  type PlatformRow,
  type Decision,
} from '@mira/domain/billing'
import type { Action, Run } from '@mira/domain/types'
import type { Model } from '@mira/contracts/models'
import type { Employee } from '@mira/domain/staff'
import type { LogPage, LogRow } from '@mira/domain/logs'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
const limited = (e: unknown) => e instanceof AppError && e.status === 429
function fixture(t: TestContext) {
  const original = Date.now
  let now = new Date(2026, 2, 15, 10, 0).getTime()
  Date.now = () => now
  const model: Model = {
    id: 'local',
    name: '测试计价',
    provider: 'chat',
    ready: true,
    context: 1000,
    inputPrice: 1000,
    outputPrice: 1000,
  }
  const s = new Store(':memory:', () => [model])
  t.after(() => {
    Date.now = original
    s.db.close()
  })
  const owner = s.onboard().user
  const team = s.profile(owner).teams[0].id
  const member = s.onboard().user
  const space = () => s.space(owner, team).team
  const save = (change: Parameters<Store['write']>[0]) => s.write(change)
  const setup = space()
  setup.members.push({ id: member, role: 'member', name: '员工', access: uid() })
  setup.budget = 200
  save(setup)
  const run = (patch: Partial<Run> = {}) => {
    const id = uid()
    const r: Run = {
      id,
      trace: id,
      user: owner,
      agentId: setup.agents[0].id,
      agent: '办理',
      by: '负责人',
      v: 1,
      rev: 1,
      model: model.name,
      modelId: model.id,
      at: now,
      status: 'running',
      tokens: 0,
      ms: 0,
      skills: [],
      mcp: [],
      ...patch,
    }
    admit(s, space(), r, model)
    return r
  }
  const end = (r: Run, status: Run['status'] = 'done') => {
    r.status = status
    r.ms = Date.now() - r.at
    s.saveRun(team, r)
  }
  const submit = (r: Run, n = 1000, m = model) => {
    const id = beginCall(s, space(), r, m)
    endCall(s, space(), r, id, { status: 'done', input: n, output: 0 })
    return id
  }
  const api = (x: Action, u = owner) => billingApi(s, u, { reason: '核对运营规则', team, ...x })
  const report = (q: Record<string, unknown> = {}, u = owner) => api({ op: 'report', ...q }, u) as Report
  const panel = (root?: string, u = owner) => api({ op: 'panel', root }, u) as Panel
  const set = (x: Record<string, unknown>) =>
    (api({ op: 'limit.save', scope: 'team', period: 'month', ...x }) as { id: string }).id
  const tick = (ms: number) => {
    now += ms
  }
  return { s, team, owner, member, space, model, save, run, end, submit, api, report, panel, set, tick }
}

test('问题 08 · 同一运行按请求时间限流，59 秒拦截，61 秒重新放行', (t) => {
  const f = fixture(t)
  f.set({ period: 'day', rpm: 1 })
  const r = f.run()
  const minute = () => metrics(f.s, f.space(), f.space().members[0], { op: 'stats' }).quotas[0].minute
  f.tick(90000)
  f.submit(r)
  f.tick(59000)
  assert.equal(minute(), 1)
  assert.throws(() => f.submit(r), limited)
  assert.equal(f.s.today(f.team), 1)
  f.tick(2000)
  assert.equal(minute(), 0)
  f.submit(r)
  assert.equal(minute(), 1)
  assert.equal(f.report().minute, 1)
  assert.equal(f.s.today(f.team), 2)
})
test('问题 12 · 子调用后主任务等待，恢复不计次，限制只拦截新增请求', (t) => {
  const f = fixture(t)
  const t0 = f.space()
  t0.budget = 2
  f.save(t0)
  f.set({ period: 'day', concurrent: 1 })
  const parent = f.run({ job: 'root' })
  const child = f.run({ job: 'root', trace: parent.trace, parent: parent.id })
  assert.throws(() => f.run(), limited)
  f.submit(child)
  f.end(child)
  parent.isolation = { state: 'released' }
  f.end(parent, 'waiting')
  const waiting = f.report()
  assert.equal(waiting.running, 0)
  assert.equal(waiting.monitor[0].active, 0)
  assert.equal(waiting.monitor[0].cost, 1)
  assert.equal(waiting.monitor[0].runs.find((v) => v.id === parent.id)?.workspace, '已回收')
  assert.equal(waiting.totals.waiting, 1)
  assert.deepEqual(waiting.rates.runs, { pass: 1, total: 1 })
  assert.deepEqual(waiting.rates.tasks, { pass: 0, total: 1 })
  const resume = f.run({ job: 'root' })
  assert.equal(todayCalls(f.s, f.team), 1)
  const hold = reserveCall(f.s, f.space(), resume, f.model)
  assert.equal(f.s.today(f.team), 1)
  assert.equal(f.panel().limits.find((b) => b.id === 'daily')!.held.calls, 1)
  releaseReservation(f.s, f.space(), resume, hold)
  const id = reserveCall(f.s, f.space(), resume, f.model)
  dispatchCall(f.s, f.space(), resume, f.model, id)
  endCall(f.s, f.space(), resume, id, { status: 'done', input: 7, output: 3 })
  endCall(f.s, f.space(), resume, id, { status: 'done', input: 800, output: 100 })
  assert.equal(resume.calls, 1)
  assert.equal(resume.tokens, 10)
  assert.equal(f.s.today(f.team), 2)
  assert.throws(() => f.submit(resume), limited)
  f.end(resume)
  assert.deepEqual(f.report().rates.tasks, { pass: 1, total: 1 })
})
test('问题 15 · 按运行、调用、任务区分样本量，导出不把未验收项计为通过', (t) => {
  const f = fixture(t)
  const r = f.run()
  for (const purpose of ['live', 'retry', 'live'] as const) {
    const id = beginCall(f.s, f.space(), r, f.model, purpose)
    endCall(f.s, f.space(), r, id, { status: 'done', input: 200, output: 50 })
  }
  f.end(r)
  let d = f.report()
  assert.equal(d.totals.runs, 1)
  assert.equal(d.totals.calls, 3)
  assert.equal(d.totals.input, 600)
  assert.equal(d.totals.output, 150)
  assert.equal(d.retry, 0.25)
  assert.equal(r.cost, 0.75)
  assert.equal(ratio(d.rates.runs), '100%')
  f.end(f.run(), 'error')
  f.end(f.run(), 'waiting')
  d = f.report()
  assert.equal(ratio(d.rates.runs), '50%')
  assert.deepEqual(d.rates.calls, { pass: 3, total: 3 })
  assert.equal(ratio(d.rates.accepted), '暂无数据')
  assert.deepEqual(
    billingCsv(d).find((row) => row[0] === '运行成功率'),
    ['运行成功率', '50%', 1, 2],
  )
  assert.deepEqual(
    billingCsv(d).find((row) => row[0] === '模型调用成功率'),
    ['模型调用成功率', '100%', 3, 3],
  )
})
test('未定价、免费与历史价格分离，评审和试跑只计入实际请求', (t) => {
  const f = fixture(t)
  const m = { ...f.model, inputPrice: undefined, outputPrice: undefined }
  const r = f.run({ v: null })
  f.submit(r, 5, m)
  const rows = billingCsv(f.report())
  assert.equal(
    rows.find((r) => r[0] === '总计')![rows.find((r) => r[0] === '统计范围')!.indexOf('已计费用（元）')],
    '未计价',
  )
  const platform = overviewCsv(f.api({ op: 'platform' }) as PlatformRow[])
  for (const label of ['区间费用', '今日费用', '本月费用']) {
    assert.equal(platform.find((row) => row[0] === f.space().name)![platform[0].indexOf(label)], '未计价')
  }
  const costed = f.submit(r, 250)
  f.model.inputPrice = 6000
  assert.equal(charge(f.s, f.team, costed)!.amount, 0.25)
  assert.equal(f.report().totals.unpriced, 1)
  assert.equal(f.report().charges.find((c) => c.pricing === 'unknown')!.amount, undefined)
  f.set({ cost: 2 })
  assert.throws(() => f.submit(r, 5, m), /补齐价格/)
  assert.equal(priceOf({ ...m, inputPrice: 0, outputPrice: 0 }), 'unknown')
  const id = beginCall(f.s, f.space(), r, { ...m, free: true }, 'review')
  endCall(f.s, f.space(), r, id, { status: 'done', input: 1, output: 1 })
  f.end(r)
  const d = f.report()
  assert.equal(d.charges.find((c) => c.purpose === 'review')!.pricing, 'free')
  assert.equal(d.charges.filter((c) => c.purpose === 'trial').length, 2)
  assert.equal(d.totals.cost, 0.25)
  assert.equal(d.totals.tasks, 0)
})
test('同一根任务 4 元已用加两笔 0.8 元，并发仅放行一笔；续办按余量校验', (t) => {
  const f = fixture(t)
  const key = f.set({ period: 'task', cost: 5, tokens: 6000 })
  const r = f.run({ job: 'root' })
  for (let i = 0; i < 4; i++) f.submit(r)
  const a = f.run({ job: 'root', parent: r.id, trace: r.trace })
  const b = f.run({ job: 'root', parent: r.id, trace: r.trace })
  const m = { ...f.model, context: 800 }
  const id = beginCall(f.s, f.space(), a, m)
  assert.throws(() => beginCall(f.s, f.space(), b, m), /费用/)
  const view = () => f.panel('root').limits.find((b) => b.id === key)!
  assert.equal(view().held.cost, 0.8)
  endCall(f.s, f.space(), a, id, { status: 'done', input: 250, output: 250 })
  assert.equal(view().held.cost, 0)
  assert.equal(view().used.cost, 4.5)
  assert.equal(view().cost - view().used.cost, 0.5)
  const retry = f.run({ job: 'root' })
  assert.throws(() => beginCall(f.s, f.space(), retry, m, 'retry'), limited)
  const next = f.run({ job: 'another' })
  f.submit(next)
  f.set({ period: 'task', tokens: 4800 })
  assert.throws(() => beginCall(f.s, f.space(), retry, m), /Token/)
})
test('未知用量在恢复后继续占额度，未发出预留可以回收，实收只调差额', (t) => {
  const f = fixture(t)
  f.set({ cost: 2 })
  const r = f.run()
  const held = reserveCall(f.s, f.space(), r, f.model)
  const id = beginCall(f.s, f.space(), r, f.model)
  f.s.recoverInterruptedRuns()
  assert.equal(charge(f.s, f.team, held)!.status, 'void')
  assert.equal(charge(f.s, f.team, id)!.pending, true)
  assert.equal(f.s.today(f.team), 1)
  const monthly = () => f.panel().limits.find((v) => v.period === 'month')!
  assert.equal(monthly().held.cost, 1)
  const bill = {
    op: 'invoice.import',
    rows: [{ id: 'receipt', call: id, amount: 0.4, input: 300, output: 100 }],
  }
  f.api(bill)
  assert.equal(monthly().used.cost, 0.4)
  assert.equal(monthly().held.cost, 0)
  assert.equal(monthly().used.tokens, 400)
  assert.equal(f.s.runs(f.team)[0].cost, 0.4)
  assert.deepEqual(f.api(bill), { adjusted: 0, unmatched: 0, duplicates: 1 })
})
test('平台月度额度不可由团队修改，跨月重新计算而旧账仍可查', (t) => {
  const f = fixture(t)
  const x = { op: 'limit.save', scope: 'platform', platform: true, period: 'month', cost: 1 }
  assert.throws(() => f.api(x, f.member), denied)
  assert.throws(() => f.api({ ...x, platform: false }), denied)
  f.api(x)
  f.set({ period: 'day', scope: 'member', target: f.member, calls: 10 })
  const r = f.run({ user: f.member })
  f.submit(r)
  assert.throws(() => f.submit(r), limited)
  const then = Date.now()
  f.tick(20 * 86400000)
  f.submit(r)
  assert.equal(f.report({ from: then - 1000, to: then + 1000 }).totals.cost, 1)
  assert.equal(f.s.today(f.team), 1)
  assert.equal(f.report({ days: 30 }).totals.cost, 2)
})
test('70%、90%、100% 每档只通知一次，确认不解除限制，恢复留痕', (t) => {
  const f = fixture(t)
  const limit = f.set({ cost: 10 })
  f.api({
    op: 'rule.save',
    signal: 'budget',
    metric: 'cost',
    limit,
    thresholds: [70, 90, 100],
    owner: f.member,
    restrict: true,
  })
  const r = f.run()
  for (let i = 0; i < 10; i++) f.submit(r)
  const todos = () => billingTodos(f.s, f.team, f.member)
  assert.equal(todos().length, 3)
  assert.equal(todos().length, 3)
  assert.equal(billingTodos(f.s, f.team, f.owner).length, 0)
  assert.throws(() => f.submit(r), /运营规则/)
  for (const a of todos()) f.api({ op: 'alert.ack', id: a.id }, f.member)
  assert.equal(todos().length, 0)
  assert.throws(() => f.submit(r), limited)
  f.set({ cost: 20 })
  assert.equal(f.panel().alerts.filter((a) => a.recovered).length, 3)
  assert.equal(f.s.today(f.team), 10)
  f.submit(r)
})
test('异常消费规则只限制命中的成员，失败率含失败请求，提醒不阻断', (t) => {
  const f = fixture(t)
  f.api({
    op: 'rule.save',
    signal: 'spend',
    scope: 'member',
    target: f.member,
    thresholds: [1],
    owner: f.owner,
    restrict: true,
    window: 5,
  })
  f.api({ op: 'rule.save', signal: 'failure', scope: 'team', thresholds: [25], owner: f.owner, window: 5 })
  const r = f.run({ user: f.member }),
    other = f.run()
  f.submit(r)
  assert.throws(() => f.submit(r), limited)
  const id = beginCall(f.s, f.space(), other, f.model)
  endCall(f.s, f.space(), other, id, { status: 'error', input: 10, output: 0 })
  f.submit(other)
  assert.deepEqual(f.report().rates.calls, { pass: 2, total: 3 })
  assert.ok(f.panel().alerts.some((a) => a.title.includes('失败率')))
  f.tick(301000)
  f.submit(r)
})
test('日志中心的服务故障与采集缺口按事件去重，恢复后自动解除，保留历史', (t) => {
  const f = fixture(t)
  f.api({
    op: 'rule.save',
    scope: 'team',
    signal: 'offline',
    thresholds: [1],
    logSource: 'queue',
    window: 5,
    restrict: true,
    owner: f.owner,
  })
  const event = emitEvent(f.s, f.team, {
    kind: 'system',
    status: 'unavailable',
    source: 'queue',
    id: 'queue-failure',
  })
  logGap(f.s, f.team, 'collector', 2)
  logGap(f.s, f.team, 'collector', 3)
  const list = () => billingTodos(f.s, f.team, f.owner)
  assert.equal(list().length, 2)
  assert.equal(list().length, 2)
  assert.equal(f.panel().alerts.find((v) => v.event === event)!.restricted, true)
  assert.equal(f.panel().alerts.find((v) => v.rule === 'collection')!.value, 5)
  const r = f.run()
  assert.throws(() => f.submit(r), limited)
  f.tick(1)
  emitEvent(f.s, f.team, { kind: 'system', status: 'recovered', source: 'queue' })
  logRecovered(f.s, f.team, 'collector')
  assert.equal(list().length, 0)
  assert.equal(f.panel().alerts.filter((v) => v.recovered).length, 2)
  f.submit(r)
})
test('日志规则按来源分别告警，超时不重复计入失败率，恢复仅解除对应服务的待办', (t) => {
  const f = fixture(t)
  const rule = { op: 'rule.save', scope: 'team', owner: f.owner, logSource: '*', window: 5, restrict: false }
  f.api({ ...rule, signal: 'failure', thresholds: [60], minimum: 3 })
  f.api({ ...rule, signal: 'offline', thresholds: [1] })
  const at = Date.now()
  emitEvent(f.s, f.team, { kind: 'system', source: 'queue', status: 'done' })
  f.tick(100)
  emitEvent(f.s, f.team, { kind: 'system', source: 'queue', status: 'timeout' })
  const mcp = emitEvent(f.s, f.team, { kind: 'system', source: 'mcp', status: 'unavailable' })
  assert.equal(f.panel().alerts.length, 2)
  f.tick(100)
  emitEvent(f.s, f.team, { kind: 'system', source: 'queue', status: 'unavailable' })
  const alerts = f.panel().alerts
  assert.equal(alerts.length, 3)
  assert.equal(alerts.find((a) => a.source === 'queue' && a.threshold === 1)?.value, 2)
  const failure = alerts.find((a) => a.threshold === 60)!
  assert.equal(failure.value, 66.66666667)
  assert.equal(failure.from, at + 100)
  assert.equal(failure.to, at + 200)
  assert.equal(billingTodos(f.s, f.team, f.owner).length, 3)
  assert.equal(billingTodos(f.s, f.team, f.member).length, 0)
  const linked = logsApi(f.s, f.owner, {
    op: 'detail',
    team: f.team,
    id: failure.event,
    filter: { from: failure.from, to: failure.to },
  }) as LogRow
  assert.ok(linked.alerts?.some((a) => a.id === failure.id))
  f.tick(100)
  emitEvent(f.s, f.team, { kind: 'system', source: 'queue', status: 'recovered' })
  assert.deepEqual(
    billingTodos(f.s, f.team, f.owner).map((a) => a.id),
    [alerts.find((a) => a.event === mcp)!.id],
  )
  assert.equal(f.panel().alerts.filter((a) => a.recovered).length, 2)
})
test('临时额度的审批、到期和每次拦截决定可通过相同审计编号回查', (t) => {
  const f = fixture(t)
  const limit = f.set({ cost: 1, scope: 'member', target: f.member })
  const r = f.run({ user: f.member, job: 'task' })
  f.submit(r)
  assert.throws(() => f.submit(r), limited)
  const request = () =>
    (
      f.api(
        { op: 'grant.request', limit, amount: 1, metric: 'cost', until: Date.now() + 60000 },
        f.member,
      ) as { id: string }
    ).id
  const rejected = request()
  assert.throws(() => f.api({ op: 'grant.decide', id: rejected, approve: true }, f.member), denied)
  f.api({ op: 'grant.decide', id: rejected, approve: false })
  assert.throws(() => f.submit(r), limited)
  const id = request()
  f.api({ op: 'grant.decide', id, approve: true })
  assert.equal(f.s.today(f.team), 1)
  f.submit(r, 100)
  f.tick(60001)
  assert.throws(() => f.submit(r), limited)
  f.set({ cost: 5, scope: 'member', target: f.member })
  const decisions = entries<Decision>(f.s, f.team, 'audit').filter((a) => a.root === 'task' && a.call)
  assert.equal(decisions.filter((a) => a.action === '拦截调用').length, 3)
  const granted = decisions.find((d) => JSON.stringify(d.before).includes(id))!
  assert.ok(granted)
  const logs = logsApi(f.s, f.owner, { op: 'list', team: f.team, filter: { id: granted.id } }) as LogPage
  assert.ok(logs.items.some((e) => e.id === granted.id && e.rules?.some((r) => r.grants.includes(id))))
  const activity = (f.api({ op: 'panel', section: 'audit' }) as Panel).audits
  assert.equal(activity.filter((a) => a.id === granted.id).length, 1)
  assert.ok(activity.some((a) => a.target === id && a.action === '临时额度到期'))
  assert.deepEqual((f.api({ op: 'panel', section: 'audit' }, f.member) as Panel).audits, [])
  assert.deepEqual((f.api({ op: 'panel', section: 'basic' }) as Panel).audits, [])
  assert.equal(f.panel().grants.find((g) => g.id === id)!.state, 'expired')
})

test('外部计量和上游差额按调用幂等；重复导入、人工匹配与更正均可追溯', (t) => {
  const f = fixture(t)
  const r = f.run({ job: 'root' })
  f.api({ op: 'rate.save', kind: 'mcp', service: 'orders', source: 'estimate', price: 0.6, unit: '次' })
  const id = beginExternal(f.s, f.space(), r, { kind: 'mcp', service: 'orders', units: 2, id: 'call001' })
  endExternal(f.s, f.space(), r, id, { status: 'done' })
  endExternal(f.s, f.space(), r, id, { status: 'done', amount: 5 })
  assert.equal(charge(f.s, f.team, id)!.amount, 1.2)
  const job = beginExternal(f.s, f.space(), r, { kind: 'workspace', service: 'dev' })
  endExternal(f.s, f.space(), r, job, { status: 'done', amount: 2 })
  const a2a = beginExternal(f.s, f.space(), r, { kind: 'a2a', service: 'peer' })
  endExternal(f.s, f.space(), r, a2a, { status: 'done' })
  const kb = beginExternal(f.s, f.space(), r, { kind: 'knowledge', service: 'rag' })
  endExternal(f.s, f.space(), r, kb, { status: 'done', amount: 3 })
  f.submit(r)
  f.end(r)
  assert.equal(f.report().totals.cost, 7.2)
  const rows = [
    { id: 'upstream', call: id, amount: 1 },
    { id: 'repair', call: 'no-such-call', amount: 2 },
  ]
  assert.throws(() => f.api({ op: 'invoice.import', rows }, f.member), denied)
  assert.deepEqual(f.api({ op: 'invoice.import', rows }), { adjusted: -0.2, unmatched: 1, duplicates: 0 })
  assert.deepEqual(f.api({ op: 'invoice.import', rows }), { adjusted: 0, unmatched: 0, duplicates: 2 })
  assert.equal(f.report().totals.cost, 7)
  assert.equal(f.panel().invoices.filter((i) => !i.matched).length, 1)
  f.api({ op: 'invoice.match', id: 'repair', call: a2a })
  const d = f.report()
  assert.equal(d.totals.calls, 1)
  assert.equal(d.totals.external, 4)
  assert.equal(d.roots[0].cost, 9)
  assert.equal(d.totals.externalCost, 8)
  assert.equal(d.totals.unpriced, 0)
  assert.equal(d.charges.find((c) => c.id === id)!.original, 1.2)
  assert.equal(
    billingCsv(d)
      .find((v) => v[0] === id)!
      .at(-1),
    -0.2,
  )
  assert.throws(
    () => f.api({ op: 'invoice.import', rows: [{ id: 'edit', call: id, amount: 0.75 }] }),
    /上一次回执/,
  )
  f.api({ op: 'invoice.import', rows: [{ id: 'edit', call: id, amount: 0.75, corrects: 'upstream' }] })
  assert.equal(f.report().totals.cost, 8.75)
  assert.equal(f.panel().invoices.length, 3)
  assert.equal(f.s.today(f.team), 1)
})
test('十件正式任务七件办成，排队、暂停与待核对步骤分列，不复制业务正文', (t) => {
  const f = fixture(t)
  for (let i = 0; i < 10; i++) {
    const id = 'job' + i
    const status = i < 7 ? 'done' : i === 7 ? 'approval' : i === 8 ? 'paused' : 'error'
    const body = {
      id,
      status,
      owner: f.owner,
      agent: f.space().agents[0].id,
      created: Date.now(),
      updated: Date.now(),
      text: '密文标记',
      answer: '密文标记',
      progress: {
        steps:
          i === 9
            ? [
                {
                  id: 'read',
                  kind: 'library',
                  status: 'done',
                  args: { password: '密文标记' },
                  at: 10,
                  updated: 14,
                },
                {
                  id: 'write',
                  kind: 'operation',
                  status: 'uncertain',
                  detail: '密文标记',
                  at: 12,
                  updated: 17,
                },
              ]
            : [],
      },
    }
    f.s.db
      .prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)')
      .run(id, f.team, f.owner, 'session', status, 0, Date.now(), JSON.stringify(body))
    if (i === 8) continue
    const r = f.run({ job: id })
    f.submit(r)
    if (i === 0) {
      const child = f.run({ job: id, parent: r.id, trace: r.id })
      f.submit(child)
      f.end(child)
    }
    f.tick(10 + i)
    f.end(r, i === 7 ? 'waiting' : i === 9 ? 'error' : 'done')
  }
  const d = f.report()
  assert.deepEqual(d.rates.tasks, { pass: 7, total: 10 })
  assert.equal(d.totals.calls, 10)
  assert.equal(d.totals.tasks, 10)
  assert.equal(ratio(d.rates.tasks), '70%')
  // Seven successful parent runs (10–16 ms), a zero-duration child and one
  // failed run (19 ms). Waiting and paused work have no finished duration.
  assert.deepEqual(d.rates.runs, { pass: 8, total: 9 })
  assert.equal(d.mean, Math.round(110 / 9))
  assert.equal(d.p95, 19)
  assert.deepEqual(
    billingCsv(d).find((row) => row[0] === '业务任务完成率'),
    ['业务任务完成率', '70%', 7, 10],
  )
  assert.equal(d.monitor.length, 10)
  assert.equal(d.monitor.find((m) => m.id === 'job9')!.pending, 1)
  assert.equal(d.monitor.find((m) => m.id === 'job9')!.steps[0].ms, 4)
  assert.equal(d.monitor.find((m) => m.id === 'job8')!.status, '已暂停')
  assert.doesNotMatch(JSON.stringify(d), /密文标记/)
  const teams = f.api({ op: 'platform', target: f.team }) as PlatformRow[]
  assert.equal(teams.length, 1)
  assert.deepEqual(teams[0].rates.tasks, { pass: 7, total: 10 })
  assert.equal(teams[0].mean, d.mean)
  assert.equal(teams[0].p95, d.p95)
  const exported = overviewCsv(teams)
  assert.equal(exported[1][exported[0].indexOf('业务任务完成率')], '70%')
  assert.equal(teams[0].totals.cost, d.totals.cost)
  assert.doesNotMatch(JSON.stringify(teams), /密文标记|job9|session|password/)
  assert.throws(() => f.api({ op: 'platform' }, f.member), denied)
  assert.throws(() => f.api({ op: 'platform.export', employee: 'a' }), /仅支持团队/)
})
type Fixture = ReturnType<typeof fixture>
function staff(f: Fixture) {
  const space = f.space()
  const e: Employee = {
    id: 'worker001',
    name: '运营专员',
    code: 'W001',
    manager: f.owner,
    dispatchers: [f.member],
    title: '专员',
    department: '运营',
    rev: 1,
    status: 'active',
    tools: [],
    agents: [],
    duties: '',
  }
  const agent = space.agents[0].id
  e.agents = [{ id: agent, v: 1, hash: uid() }]
  e.trial = {
    staff: e.id,
    code: e.code,
    caseId: uid(),
    job: uid(),
    agent,
    v: 1,
    grant: trialGrant(e),
    proof: uid(),
    by: f.owner,
    name: e.name,
    at: Date.now(),
  }
  space.employees = [e]
  space.members.push({ id: e.id, name: e.name, digital: true, role: 'member' })
  f.save(space)
  return e
}
function storeCase(f: Fixture, id: string, e: Employee, data: Record<string, unknown>) {
  const body = {
    id,
    staff: e.id,
    events: [{ at: Date.now(), job: 'job' + id, by: '经办', action: '办理' }],
    deadline: Date.now() + 3600000,
    status: 'closed',
    created: Date.now(),
    updated: Date.now(),
    lane: 'post',
    scope: 'post',
    ...data,
  }
  f.s.db
    .prepare('INSERT INTO staffCases VALUES(?,?,?,?,?,?,?,?)')
    .run(id, f.team, e.id, body.scope, uid(), null, Date.now(), JSON.stringify(body))
}
test('报表、按人和工号筛选、导出及审计隔离私人委托，访问权限变更后失效', (t) => {
  const f = fixture(t)
  const e = staff(f)
  const scope = privateScope(f.s.space(f.member, f.team).me)
  storeCase(f, 'case-private', e, {
    lane: 'personal',
    scope,
    title: '私密事项标题',
    instruction: '私密委托正文',
  })
  const r = f.run({
    user: e.id,
    commissionedBy: f.member,
    staffCase: 'case-private',
    job: 'job-private',
    error: '私密错误',
  })
  const call = f.submit(r)
  f.end(r)
  const own = f.report({}, f.member)
  assert.equal(own.charges[0].id, call)
  assert.equal(f.report().restricted.cost, 1)
  assert.equal(f.report().charges.length, 0)
  for (const q of [{}, { user: f.member }, { employee: e.id }, { root: 'job-private' }, { call }]) {
    const d = f.api({ op: 'export', ...q }) as Report
    assert.doesNotMatch(JSON.stringify([d, billingCsv(d), f.panel()]), /case-private|job-private|私密/)
    if (Object.keys(q).length) assert.equal(d.totals.calls, 0)
  }
  assert.throws(() => f.report({ user: f.owner }, f.member), denied)
  assert.throws(
    () => f.api({ op: 'limit.save', scope: 'team', period: 'month', cost: 100 }, f.member),
    denied,
  )
  const space = f.space()
  space.members.find((v) => v.id === f.member)!.access = uid()
  f.save(space)
  assert.equal(f.report({}, f.member).charges.length, 0)
  assert.equal(f.panel(undefined, f.member).audits.length, 0)
})
test('委托权限到期并清理运行记录后，原回执和更正回执均不可从账单或审计反查', (t) => {
  const f = fixture(t)
  const e = staff(f)
  const scope = privateScope(f.s.space(f.owner, f.team).me)
  storeCase(f, 'sensitive-case', e, { lane: 'personal', scope, delegatedUntil: Date.now() + 30000 })
  const run = f.run({ user: e.id, commissionedBy: f.owner, job: 'private-root', staffCase: 'sensitive-case' })
  const call = f.submit(run)
  f.end(run)
  f.api({ op: 'invoice.import', rows: [{ id: 'bill-before', call, amount: 0.98 }] })
  f.api({ op: 'invoice.import', rows: [{ id: 'bill-after', call, amount: 0.97, corrects: 'bill-before' }] })
  assert.equal(f.panel().invoices.length, 2)
  f.tick(31000)
  f.s.db.prepare('DELETE FROM runs WHERE team=? AND id=?').run(f.team, run.id)
  assert.throws(() => f.panel('private-root'), denied)
  const panel = f.api({ op: 'panel', section: 'audit' }) as Panel
  assert.deepEqual(panel.invoices, [])
  assert.doesNotMatch(JSON.stringify(panel), /sensitive-case|private-root|bill-before|bill-after/)
  assert.ok(!JSON.stringify(panel).includes(call))
  assert.equal(f.report({ employee: e.id }).totals.calls, 0)
  assert.equal(f.report().restricted.cost, 0.97)
})
test('实际验收按事项去重，全部 120 元除以成功 8 件；缺少人工对照不推算节省', (t) => {
  const f = fixture(t)
  const e = staff(f)
  f.model.context = 12000
  for (let i = 0; i < 10; i++) {
    const id = 'case' + i
    storeCase(f, id, e, { reviewed: { by: f.owner, at: Date.now(), passed: i < 8 }, reworks: i < 2 ? 1 : 0 })
    const r = f.run({ user: e.id, commissionedBy: f.owner, staffCase: id, job: 'job' + i })
    f.submit(r, 12000)
    f.end(r)
  }
  storeCase(f, 'unreviewed', e, { status: 'review' })
  storeCase(f, 'still-open', e, {
    status: 'working',
    reviewed: { by: f.owner, at: Date.now(), passed: false },
    reworks: 1,
  })
  let d = f.report()
  assert.deepEqual(d.rates.accepted, { pass: 8, total: 10 })
  assert.deepEqual(d.rates.first, { pass: 6, total: 10 })
  assert.equal(d.staffing[0].operation, 96)
  assert.equal(d.staffing[0].rework, 24)
  assert.equal(d.staffing[0].perSuccess, 15)
  assert.equal(d.staffing[0].net, undefined)
  assert.equal(d.staffing[0].minutes, undefined)
  f.api({
    op: 'baseline.save',
    id: e.id,
    minutes: 30,
    reviewMinutes: 3,
    hourly: 60,
    sample: 20,
    from: Date.now() - 86400000,
    to: Date.now(),
  })
  d = f.report()
  assert.equal(d.staffing[0].review, 30)
  assert.equal(d.staffing[0].perSuccess, 18.75)
  assert.equal(d.staffing[0].minutes, 210)
  assert.equal(d.staffing[0].net, 90)
  assert.equal(f.report({ staffCase: 'case9' }).staffing[0].perSuccess, undefined)
})
test('模型实收更正保留原账，按筛选条件导出与账单一致，旧记录不虚构调用结果', (t) => {
  const f = fixture(t)
  const r = f.run()
  const id = beginCall(f.s, f.space(), r, { ...f.model, context: 1500 })
  endCall(f.s, f.space(), r, id, { status: 'done', input: 1000, output: 200, estimated: true })
  f.end(r)
  assert.equal(f.report().totals.estimated, 1)
  const bill = { id: 'p-01', call: id, amount: 1 }
  assert.deepEqual(f.api({ op: 'invoice.import', rows: [bill] }), {
    adjusted: -0.2,
    unmatched: 0,
    duplicates: 0,
  })
  const legacy = f.run({ user: f.member })
  Object.assign(legacy, { calls: 2, tokens: 40, cost: 2 })
  f.end(legacy)
  const personal = f.api({ op: 'export', user: f.owner }) as Report
  assert.equal(personal.totals.cost, 1)
  assert.equal(personal.charges[0].original, 1.2)
  assert.equal(personal.totals.estimated, 0)
  assert.equal(f.report().totals.legacyCalls, 2)
  assert.equal(f.report().minute, 1)
  assert.deepEqual(f.report().rates.calls, { pass: 1, total: 1 })
})

test('排队期间下调日额度，派发时重读政策；预留未派发不会扣次', (t) => {
  const f = fixture(t),
    stale = f.space()
  const r = f.run()
  f.submit(r)
  const id = reserveCall(f.s, stale, r, f.model)
  f.set({ period: 'day', calls: 1 })
  assert.throws(() => dispatchCall(f.s, stale, r, f.model, id), limited)
  releaseReservation(f.s, stale, r, id)
  assert.equal(f.s.today(f.team), 1)
  assert.equal(f.panel().limits.find((b) => b.id === 'daily')!.held.calls, 0)
})
test('同一批事项跨月归集历史消耗，验收口径不受当月账单区间截断', (t) => {
  const f = fixture(t)
  const e = staff(f)
  storeCase(f, 'long', e, { status: 'working' })
  const r = f.run({ user: e.id, commissionedBy: f.owner, staffCase: 'long' })
  f.submit(r, 700)
  f.end(r)
  f.tick(50 * 86400000)
  f.s.db
    .prepare(
      "UPDATE staffCases SET body=json_set(body,'$.status','closed','$.reviewed',json(?)) WHERE id='long'",
    )
    .run(JSON.stringify({ at: Date.now(), by: f.owner, passed: true }))
  const d = f.report({ days: 7 })
  assert.equal(d.totals.cost, 0)
  assert.equal(d.staffing[0].perSuccess, 0.7)
  assert.equal(d.rates.accepted.pass, 1)
})
test('跨期分析追溯重试根任务与成本增长，质量核验区分已核验与未抽检', (t) => {
  const f = fixture(t)
  const old = f.run()
  f.submit(old, 100)
  f.end(old)
  f.tick(86400000)
  const live = f.run({ job: 'testjob' })
  f.submit(live, 500)
  const id = beginCall(f.s, f.space(), live, f.model, 'retry')
  endCall(f.s, f.space(), live, id, { status: 'done', input: 500, output: 0 })
  Object.assign(live, { verification: { status: 'verified', at: Date.now(), details: [] } })
  f.end(live)
  const unchecked = f.run()
  f.submit(unchecked, 100)
  f.end(unchecked)
  const d = f.report({ days: 1 })
  assert.equal(d.insights[0].previousCost, 0.1)
  assert.equal(d.insights[0].sample, 2)
  assert.equal(d.insights[0].retry, 0.5)
  assert.ok(d.insights[0].roots.includes('testjob'))
  assert.match(d.insights[0].suggestions.join(' '), /增长/)
  assert.deepEqual(d.quality.accuracy, { pass: 1, total: 1 })
  assert.deepEqual(d.quality.coverage, { pass: 1, total: 2 })
})
test('变更模型单价只投影允许的计费字段，忽略连接其余配置', (t) => {
  const f = fixture(t)
  const after = {
    id: 'model-A',
    kind: 'chat',
    inputPrice: 25,
    outputPrice: 45,
    description: '保密标记',
    url: '内部连接标记',
  }
  recordModelPrice(f.s, f.team, f.owner, undefined, after)
  recordModelPrice(f.s, f.team, f.owner, after, { ...after, inputPrice: 30 })
  const audit = f.panel().audits.filter((v) => v.target === 'model-A')
  assert.equal(audit.length, 2)
  assert.deepEqual(audit[0].before, { inputPrice: 25, outputPrice: 45, free: false })
  assert.deepEqual(audit[0].after, { inputPrice: 30, outputPrice: 45, free: false })
  assert.doesNotMatch(JSON.stringify(audit), /保密标记|内部连接标记|url|description/)
})
test('数据库关闭再打开后，政策、账单、待核对和审计均保留', (t) => {
  const prefix = join(tmpdir(), 'mira-billing-test-')
  const dir = mkdtempSync(prefix)
  t.diagnostic('计费回归专属临时目录 ' + dir)
  const db = join(dir, 'ledger.sqlite')
  const m: Model = {
    id: 'local',
    name: '离线模型',
    provider: 'local',
    context: 1000,
    ready: true,
    inputPrice: 1000,
    outputPrice: 1000,
  }
  let store: Store | undefined
  try {
    store = new Store(db, () => [m])
    const owner = store.onboard().user
    const team = store.profile(owner).teams[0].id
    const space = store.space(owner, team).team
    billingApi(store, owner, {
      team,
      op: 'limit.save',
      scope: 'team',
      period: 'month',
      cost: 2,
      reason: '核对月度额度',
    })
    const run: Run = {
      id: uid(),
      at: Date.now(),
      user: owner,
      agentId: space.agents[0].id,
      by: '经办',
      agent: 'Agent',
      model: m.name,
      modelId: m.id,
      v: 1,
      rev: 1,
      skills: [],
      mcp: [],
      status: 'running',
      tokens: 0,
      ms: 0,
    }
    admit(store, space, run, m)
    const a = beginCall(store, space, run, m)
    endCall(store, space, run, a, { status: 'done', input: 300, output: 200 })
    const b = beginCall(store, space, run, m)
    store.db.close()
    store = undefined
    store = new Store(db, () => [m])
    store.recoverInterruptedRuns()
    assert.equal(charge(store, team, a)!.amount, 0.5)
    assert.equal(charge(store, team, b)!.pending, true)
    const panel = billingApi(store, owner, { op: 'panel', team }) as Panel
    const monthly = panel.limits.find((q) => q.period === 'month')!
    assert.equal(monthly.used.cost, 0.5)
    assert.equal(monthly.held.cost, 1)
    assert.ok(panel.audits.some((a) => a.action === '调整预算限制'))
    assert.equal(store.today(team), 2)
  } finally {
    store?.db.close()
    assert.ok(dir.startsWith(prefix))
    assert.ok(
      readdirSync(dir).every((name) =>
        ['ledger.sqlite', 'ledger.sqlite-wal', 'ledger.sqlite-shm'].includes(name),
      ),
    )
    rmSync(dir, { recursive: true })
    assert.equal(existsSync(dir), false)
  }
})

test('首次发送时无 Token 回传保留未知值，明确的零用量可以正常结算', (t) => {
  const f = fixture(t)
  const r = f.run({ v: null })
  const call = beginCall(f.s, f.space(), r, f.model, 'trial')
  assert.equal(r.inputTokens, undefined)
  assert.equal(r.outputTokens, undefined)
  endCall(f.s, f.space(), r, call, { status: 'done', input: 0, output: 0 })
  assert.equal(r.inputTokens, 0)
  assert.equal(r.outputTokens, 0)
  assert.equal(charge(f.s, f.team, call)!.pending, false)
  assert.equal(charge(f.s, f.team, call)!.amount, 0)
})

test('LOG-11 / COST-05 · 认领、转交、确认、解决保留同一告警，解除限制仍需指标恢复', (t) => {
  const f = fixture(t)
  const { owner, member, team, s } = f
  f.api({
    op: 'rule.save',
    scope: 'team',
    owner,
    signal: 'offline',
    logSource: 'queue',
    thresholds: [1],
    window: 5,
    restrict: true,
  })
  const event = emitEvent(s, team, { id: 'queue-down', kind: 'system', source: 'queue', status: 'timeout' })
  const [alert] = f.panel().alerts
  const id = alert.id
  const todos = (u: string) => billingTodos(s, team, u).map((a) => a.id)
  const info = () => (logsApi(s, owner, { op: 'detail', team, id: event }) as LogRow).alerts!
  assert.throws(() => f.api({ op: 'alert.claim', id }, member), denied)
  f.tick(100)
  f.api({ op: 'alert.claim', id, revision: 0 })
  assert.equal(info()[0].claimed, Date.now())
  assert.throws(() => f.api({ op: 'alert.transfer', id, revision: 0, owner: member }), /已更新/)
  assert.throws(() => f.api({ op: 'alert.transfer', id, owner: 'unrelated' }), /团队成员/)
  f.tick(100)
  f.api({ op: 'alert.transfer', id, revision: 1, owner: member })
  const transfer = Date.now()
  assert.deepEqual(todos(owner), [])
  assert.deepEqual(todos(member), [id])
  assert.equal(f.panel(undefined, member).alerts[0].event, undefined)
  assert.equal(f.panel().alerts[0].owner, member)
  assert.equal(f.panel().alerts.length, 1)
  assert.equal(info()[0].transferredBy, owner)
  assert.equal(info()[0].transferred, transfer)
  f.tick(100)
  f.api({ op: 'alert.claim', id }, member)
  assert.equal(info()[0].claimed, Date.now())
  f.tick(100)
  f.api({ op: 'alert.ack', id }, member)
  assert.equal(info()[0].ack, Date.now())
  assert.deepEqual(todos(member), [])
  f.tick(100)
  f.api({ op: 'alert.resolve', id, reason: '已完成应急切换' }, member)
  const resolution = Date.now()
  assert.equal(info()[0].resolved, resolution)
  assert.equal(info()[0].resolvedBy, member)
  assert.equal(info()[0].recovered, undefined)
  assert.throws(() => f.api({ op: 'alert.resolve', id }, member), /已经解决/)
  const r = f.run()
  assert.throws(() => f.submit(r), limited)
  assert.equal(f.s.today(team), 0)
  f.tick(100)
  emitEvent(s, team, { kind: 'system', source: 'queue', status: 'recovered' })
  const restored = Date.now()
  f.tick(1000)
  assert.equal(f.panel().alerts[0].recovered, restored)
  assert.equal(info()[0].recovered, restored)
  assert.equal(f.s.today(team), 0)
  f.submit(r)
  const history = (logsApi(s, owner, { team, op: 'timeline', filter: { id, kind: 'audit' } }) as LogPage)
    .items
  assert.deepEqual(
    history.map((v) => v.action),
    [
      '触发运营告警',
      '认领运营告警',
      '转交运营告警',
      '认领运营告警',
      '确认运营告警',
      '解决运营告警',
      '恢复运营告警',
    ],
  )
  assert.equal(history[2].actor, owner)
  assert.equal(history[2].receiver, member)
  assert.equal(history[2].at, transfer)
  assert.equal(history[5].at, resolution)
  assert.equal(history[5].actor, member)
  assert.doesNotMatch(JSON.stringify(history), /应急切换/)
})

test('LOG-11 · 采集缺口恢复时间与日志一致，重复采集保留指派及丢弃总数', (t) => {
  const f = fixture(t)
  logGap(f.s, f.team, 'otlp', 3)
  const [gap] = f.panel().alerts
  f.api({ op: 'alert.transfer', id: gap.id, owner: f.member })
  f.tick(100)
  logGap(f.s, f.team, 'otlp', 4)
  const [next] = f.panel().alerts
  assert.equal(next.value, 7)
  assert.equal(next.owner, f.member)
  assert.equal(next.id, gap.id)
  f.tick(100)
  const at = Date.now()
  logRecovered(f.s, f.team, 'otlp')
  f.tick(60000)
  assert.equal(f.panel().alerts[0].recovered, at)
  assert.deepEqual(billingTodos(f.s, f.team, f.member), [])
})

test('LOG-11 · 同一窗口内恢复后重新计数，两次独立故障各提醒一次', (t) => {
  const f = fixture(t)
  f.api({
    op: 'rule.save',
    scope: 'team',
    owner: f.owner,
    signal: 'offline',
    logSource: 'queue',
    thresholds: [2],
    window: 5,
  })
  const emit = (status: 'timeout' | 'unavailable' | 'done') => {
    f.tick(10)
    return emitEvent(f.s, f.team, { kind: 'system', source: 'queue', status })
  }
  emit('timeout')
  emit('timeout')
  const [first] = f.panel().alerts
  assert.equal(first.value, 2)
  emit('done')
  const restored = Date.now()
  emit('timeout')
  assert.equal(f.panel().alerts.length, 1)
  assert.equal(f.panel().alerts[0].recovered, restored)
  emit('unavailable')
  const [second] = f.panel().alerts
  assert.notEqual(first.id, second.id)
  assert.equal(second.value, 2)
  assert.equal(second.from, restored + 10)
  assert.equal(billingTodos(f.s, f.team, f.owner).length, 1)
})

test('COST-08 / LOG-05 / LOG-10 · 账单下钻跨页面保留筛选，时间上界不多一毫秒，外部编号可含斜线', (t) => {
  const f = fixture(t)
  const { s, team, member, owner } = f
  const run = f.run({ user: member })
  const filter = { ...emptyFilters(), user: member, agent: run.agentId, model: f.model.id, root: run.id }
  const path = billingPath('ledger', team, filter, 0, '2026-03-14', '2026-03-15')
  assert.deepEqual(billingFilters(path, team), {
    search: filter,
    days: 0,
    from: '2026-03-14',
    to: '2026-03-15',
  })
  assert.deepEqual(billingFilters(path, 'other').search, emptyFilters())
  assert.doesNotMatch(
    billingPath('ledger', team, { ...filter, call: 'sk-sensitive' }, 7, '', ''),
    /sensitive/,
  )
  const from = Date.now()
  const first = f.submit(run, 250)
  f.tick(100)
  const ext = beginExternal(s, f.space(), run, { kind: 'mcp', service: 'lookup', id: 'mcp/read/01' })
  endExternal(s, f.space(), run, ext, { status: 'done', amount: 1 })
  f.tick(1)
  const to = Date.now()
  f.submit(run)
  f.end(run)
  const d = f.report({ ...filter, from, to })
  assert.equal(d.totals.cost, 1.25)
  assert.equal(d.charges.length, 2)
  for (const id of [first, ext]) {
    const parts = billingLogPath(id, team, d, filter).split('/')
    assert.equal(parts.length, 4)
    assert.equal(decodeURIComponent(parts[1]), id)
    assert.equal(parts[2], team)
    const query = new URLSearchParams(parts[3])
    const search = {
      ...Object.fromEntries(query),
      from: Number(query.get('from')),
      to: Number(query.get('to')),
      id,
    }
    assert.equal(search.to, to - 1)
    assert.equal(query.get('person'), member)
    const logs = (op: string, value = '') => logsApi(s, owner, { op, id: value, filter: search, team })
    const page = logs('timeline') as LogPage
    assert.equal(page.total, 1)
    const item = page.items[0]
    assert.equal(item.call, id)
    assert.equal((logs('detail', item.id) as LogRow).usage?.amount, item.usage?.amount)
    assert.deepEqual((logs('export') as LogPage).items, page.items)
  }
})

test('COST-10 / LOG-03 · 导出保留动作、条数和审计编号，运营汇总与个人账单分别查询', (t) => {
  const f = fixture(t)
  const r = f.run()
  f.submit(r)
  f.submit(r)
  f.end(r)
  f.api({ op: 'export' })
  f.api({ op: 'platform.export', target: f.team })
  recordModelPrice(f.s, f.team, f.owner, undefined, f.model)
  const panel = f.api({ op: 'panel', section: 'audit' }) as Panel
  for (const [action, count] of [
    ['导出用量账单', 2],
    ['导出运营汇总', 1],
    ['变更模型单价', undefined],
  ] as const) {
    const source = panel.audits.find((a) => a.action === action)!
    const history = logsApi(f.s, f.owner, {
      team: f.team,
      op: 'list',
      filter: { id: source.id, kind: 'audit' },
    }) as LogPage
    assert.equal(history.total, 1)
    assert.equal(history.items[0].action, action)
    assert.equal(history.items[0].id, source.id)
    assert.equal(history.items[0].actor, f.owner)
    assert.equal(history.items[0].count, count)
  }
})

test('COST-10 / LOG-03 · 变更日志写入失败时，整次跨团队导出回滚', (t) => {
  const f = fixture(t)
  const teams = f.api({ op: 'platform' }) as PlatformRow[]
  assert.ok(teams.length > 1)
  const before = teams.map((team) => entries<Decision>(f.s, team.id, 'audit'))
  f.s.db.exec(`
    CREATE TEMP TRIGGER reject_last_export BEFORE INSERT ON audit
    WHEN NEW.team=(SELECT id FROM spaces ORDER BY rowid DESC LIMIT 1)
    BEGIN SELECT raise(ABORT,'simulated'); END`)
  assert.throws(() => f.api({ op: 'platform.export' }), /simulated/)
  assert.deepEqual(
    teams.map((team) => entries<Decision>(f.s, team.id, 'audit')),
    before,
  )
})

test('LOG-11 / COST-05 · 成功请求打断连续超时，窗口失败率仍基于所有样本', (t) => {
  const f = fixture(t)
  const rule = { op: 'rule.save', scope: 'team', owner: f.owner, logSource: 'queue', window: 5 }
  f.api({ ...rule, signal: 'failure', thresholds: [50], minimum: 2 })
  f.api({ ...rule, signal: 'offline', thresholds: [2] })
  for (const status of ['timeout', 'unavailable', 'done'] as const) {
    f.tick(100)
    emitEvent(f.s, f.team, { kind: 'system', source: 'queue', status })
  }
  const [alarm] = f.panel().alerts
  assert.equal(alarm.threshold, 50)
  assert.equal(alarm.value, 66.66666667)
  assert.equal(f.panel().alerts.length, 1)
})

test('COST-07 / LOG-02 · 私人任务超额告警不可转交给无权成员，授权失效后隐藏待办和日志', (t) => {
  const f = fixture(t)
  const e = staff(f)
  const scope = privateScope(f.s.space(f.owner, f.team).me)
  storeCase(f, 'personal-case', e, { lane: 'personal', scope, delegatedUntil: Date.now() + 30000 })
  const run = f.run({ user: e.id, commissionedBy: f.owner, job: 'personal-root', staffCase: 'personal-case' })
  f.set({ period: 'task', cost: 1 })
  f.submit(run)
  assert.throws(() => f.submit(run), limited)
  const [alarm] = f.panel().alerts
  const history = () =>
    logsApi(f.s, f.owner, { team: f.team, op: 'list', filter: { id: alarm.id } }) as LogPage
  assert.equal(history().total, 1)
  assert.throws(() => f.api({ op: 'alert.transfer', id: alarm.id, owner: f.member }), denied)
  f.tick(30001)
  f.s.db.prepare('DELETE FROM runs WHERE team=? AND id=?').run(f.team, run.id)
  assert.equal(history().total, 0)
  assert.equal(f.panel().alerts.length, 0)
  assert.deepEqual(billingTodos(f.s, f.team, f.owner), [])
  assert.throws(() => f.api({ op: 'alert.ack', id: alarm.id }), denied)
})
