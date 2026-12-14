import type { StaffCase } from '../shared/staff.ts'
import { type Baseline, type Charge, type Insight, type Staffing, roundMoney } from '../shared/billing.ts'

export type Task = { id: string; agent: string; model: string; at: number; success: boolean }
export function insights(tasks: Task[], rows: Charge[], since: number, until: number) {
  const costs = new Map<string, Charge[]>()
  for (const c of rows) {
    if (!costs.has(c.root)) costs.set(c.root, [])
    costs.get(c.root)!.push(c)
  }
  const groups = new Map<string, Insight>()
  const repeated = new Set<string>()
  for (const task of tasks) {
    if (task.at >= until) continue
    const key = task.agent + '/' + task.model
    const o: Insight = groups.get(key) || {
      id: key,
      name: task.agent,
      model: task.model,
      roots: [],
      sample: 0,
      success: 0,
      previousSample: 0,
      cost: 0,
      previousCost: 0,
      tokens: 0,
      retry: 0,
      suggestions: [],
      incomplete: false,
    }
    groups.set(key, o)
    const all = costs.get(task.id) || []
    const spend = roundMoney(all.reduce((v, c) => v + (c.amount || 0), 0))
    if (task.at < since) {
      o.previousSample++
      o.previousCost = roundMoney(o.previousCost + spend)
      continue
    }
    o.roots.push(task.id)
    o.sample++
    if (task.success) o.success++
    o.cost = roundMoney(o.cost + spend)
    const seen = new Set<string>()
    for (const c of all) {
      if (c.amount == null || c.pending) o.incomplete = true
      if (c.purpose === 'retry') o.retry = roundMoney(o.retry + (c.amount || 0))
      o.tokens += (c.input || 0) + (c.output || 0)
      const shape = [c.kind, c.service, c.model, c.input, c.output].join('/')
      if (seen.has(shape)) repeated.add(key)
      seen.add(shape)
    }
  }
  const result = [...groups.values()].filter((o) => o.sample)
  for (const o of result) {
    if (o.success && !o.incomplete) o.perSuccess = roundMoney(o.cost / o.success)
    if (o.retry > 0) o.suggestions.push('核对失败步骤和重试间隔，避免重发已完成的操作。')
    if (repeated.has(o.id))
      o.suggestions.push('同一任务有多次相同用量的调用，请核对重复检索或上下文复用机会。')
    if (o.incomplete) continue
    const previous = o.previousCost / o.previousSample
    if (o.previousSample && o.cost / o.sample > previous * 1.25)
      o.suggestions.push('单次成本比上期增长超过 25%，请核对上下文长度和模型价格。')
    if (o.success / o.sample < 0.7 && o.cost > 0)
      o.suggestions.push('完成率低于 70%，请在失败任务上复核模型选择和交付条件。')
    const better = result.find(
      (b) =>
        b.name === o.name &&
        b.id !== o.id &&
        b.perSuccess != null &&
        o.perSuccess != null &&
        b.perSuccess < o.perSuccess &&
        b.success / b.sample >= o.success / o.sample,
    )
    if (better)
      o.suggestions.push('同类任务中 ' + better.model + ' 的成功单价更低，建议负责人先进行同题复测。')
  }
  return result.sort((a, b) => b.cost - a.cost)
}

export function staffing(cases: StaffCase[], rows: Charge[], baselines: Baseline[]): Staffing[] {
  const result = new Map<string, Staffing>()
  const items = new Map(cases.map((c) => [c.id, c]))
  for (const c of cases) {
    if (c.trial || c.lane !== 'post' || !c.reviewed) continue
    const o = result.get(c.staff) || {
      id: c.staff,
      cases: 0,
      passed: 0,
      operation: 0,
      rework: 0,
      incomplete: false,
    }
    o.cases++
    if (c.reviewed.passed) o.passed++
    result.set(c.staff, o)
  }
  for (const c of rows) {
    const item = c.staffCase ? items.get(c.staffCase) : undefined
    if (!item?.reviewed || item.lane !== 'post' || item.trial) continue
    const o = result.get(item.staff)!
    if (c.amount == null || c.pending) o.incomplete = true
    const type = c.rework ? 'rework' : 'operation'
    o[type] = roundMoney(o[type] + (c.amount || 0))
  }
  for (const o of result.values()) {
    const baseline = baselines.find((b) => b.id === o.id)
    if (baseline) o.review = roundMoney((baseline.reviewMinutes * o.cases * baseline.hourly) / 60)
    if (!o.passed || o.incomplete) continue
    o.perSuccess = roundMoney((o.operation + o.rework + (o.review || 0)) / o.passed)
    if (!baseline) continue
    o.minutes = roundMoney(baseline.minutes * o.passed - baseline.reviewMinutes * o.cases)
    o.net = roundMoney((o.minutes * baseline.hourly) / 60 - o.operation - o.rework)
  }
  return [...result.values()]
}
