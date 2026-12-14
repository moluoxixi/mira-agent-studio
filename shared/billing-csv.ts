import {
  breakdowns,
  ledgerStatuses,
  pricing,
  purposes,
  rateNames,
  ratio,
  services,
  sourceNames,
  type Group,
  type Report,
  type Overview,
  type Charge,
  type Rates,
} from './billing.ts'
const stamp = (at: number) => new Date(at).toISOString()
const knownCost = (cost: number, unknown: number) => (!cost && unknown ? '未计价' : cost)
function stats(g: Group) {
  return [
    g.id,
    g.name,
    g.tasks,
    g.doneTasks,
    g.runs,
    g.completed,
    g.errors,
    g.stopped,
    g.waiting,
    g.active,
    g.calls,
    g.callDone,
    g.callEnded,
    g.input,
    g.output,
    g.tokens,
    g.external,
    knownCost(g.cost, g.unpriced || g.pending),
    g.unpriced,
    g.pending,
    g.reserved,
    g.estimated,
    g.legacy,
    g.legacyCalls,
  ]
}
const headers = [
  '编号',
  '名称',
  '根任务',
  '已办成',
  '运行',
  '成功',
  '失败',
  '停止',
  '等待',
  '执行中',
  '模型调用',
  '调用成功',
  '调用已有结果',
  '输入 Token',
  '输出 Token',
  '总 Token',
  '外部调用',
  '已计费用（元）',
  '未计价调用',
  '待对账',
  '预留（元）',
  '估算数',
  '旧运行',
  '旧运行报告调用数',
]
export const category = (c: Charge) => (c.kind === 'model' ? '模型' : services[c.kind])
export const feeSource = (c: Charge) =>
  c.receipt
    ? '上游账单'
    : c.pricing === 'unknown'
      ? '暂未计价'
      : c.pending
        ? '待核对'
        : c.pricing === 'free'
          ? '明确免费'
          : c.estimated
            ? '平台估算'
            : c.kind === 'model'
              ? '按实计量'
              : sourceNames[c.source || 'unknown']
const names = Object.keys(rateNames) as (keyof Rates)[]
export function billingCsv(d: Report): unknown[][] {
  const rows: unknown[][] = [
    ['统计开始（含）', stamp(d.since), '统计截止（不含）', stamp(d.until)],
    ['指标', '比例', '分子', '样本量'],
    ...names.map((k) => [rateNames[k], ratio(d.rates[k]), d.rates[k].pass, d.rates[k].total]),
    ['已核验准确率', ratio(d.quality.accuracy), d.quality.accuracy.pass, d.quality.accuracy.total],
    ['核验覆盖率', ratio(d.quality.coverage), d.quality.coverage.pass, d.quality.coverage.total],
    ['近60秒模型调用', d.minute, '当前并发', d.running, '平均耗时（毫秒）', d.mean, 'P95（毫秒）', d.p95],
    ['失败费用', d.failure, '重试费用', d.retry, '返工费用', d.rework, 'AI 评审费用', d.review],
    [],
    ['统计范围', ...headers],
    ['总计', ...stats(d.totals)],
    ...d.days.map((g) => ['按日', ...stats(g)]),
    ...(d.restricted.calls || d.restricted.external ? [['授权范围外仅汇总', ...stats(d.restricted)]] : []),
  ]
  for (const k of Object.keys(breakdowns) as (keyof typeof breakdowns)[])
    for (const g of d[k]) rows.push([breakdowns[k], ...stats(g)])
  rows.push(
    [],
    ['明细仅含获准查看的请求，汇总行不参与逐笔加总。旧运行没有可核实的逐次时间与结果。'],
    [
      '调用编号',
      '请求时间',
      '事项',
      '根任务',
      '调用链',
      '运行',
      '父运行',
      '成员',
      '数字员工',
      'Agent',
      '分类',
      '模型或服务',
      '用途',
      '结果',
      '价格状态',
      '输入单价/百万',
      '输出单价/百万',
      '输入 Token',
      '输出 Token',
      '计费单位',
      '数量',
      '单价',
      '原预留（元）',
      '原账（元）',
      '已计费用（元）',
      '费用来源',
      '估算',
      '待核对',
      '回执',
      '差额（元）',
    ],
  )
  for (const c of d.charges)
    rows.push([
      c.id,
      stamp(c.at),
      c.staffCase,
      c.root,
      c.trace,
      c.run,
      c.parent,
      c.user,
      c.employee,
      c.agent,
      category(c),
      c.service || c.model,
      purposes[c.purpose],
      ledgerStatuses[c.status],
      pricing[c.pricing],
      c.inputPrice,
      c.outputPrice,
      c.input,
      c.output,
      c.unit,
      c.units,
      c.price,
      c.reservedCost,
      c.original,
      c.amount,
      feeSource(c),
      c.estimated ? '是' : '否',
      c.pending ? '是' : '否',
      c.receipt,
      c.receipt ? Number(((c.amount || 0) - (c.original || 0)).toFixed(8)) : undefined,
    ])
  return rows
}
export function overviewCsv(data: Overview[]) {
  return [
    [
      '团队',
      '活跃用户',
      '活跃 Agent',
      '数字员工',
      '根任务',
      '已办成',
      '平均耗时（毫秒）',
      'P95（毫秒）',
      '区间费用',
      '未计价调用',
      '今日费用',
      '本月费用',
      '月预算',
      '预算使用率',
      ...names.flatMap((k) => [rateNames[k], '分子', '样本量']),
    ],
    ...data.map((d) => [
      d.name,
      d.users,
      d.agents,
      d.employees,
      d.totals.tasks,
      d.totals.doneTasks,
      d.mean,
      d.p95,
      knownCost(d.totals.cost, d.totals.unpriced || d.totals.pending),
      d.totals.unpriced,
      knownCost(d.today.cost, d.unknownToday),
      knownCost(d.month.cost, d.unknown),
      d.budget,
      d.budget ? ratio({ pass: d.month.cost, total: d.budget }) : '未设置',
      ...names.flatMap((k) => [ratio(d.rates[k]), d.rates[k].pass, d.rates[k].total]),
    ]),
  ]
}
