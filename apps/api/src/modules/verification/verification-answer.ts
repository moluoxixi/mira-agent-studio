import type { Verification } from '@mira/contracts/quality'
import type {
  CheckedRow,
  DataVerification,
  FactCheck,
  Field,
  Metric,
  TableVerification,
} from '@mira/contracts/verification'
import { displayMeasure, identifiers, metric } from './verification-fields.ts'
import {
  claimsFor,
  claimsSuccess,
  compare,
  containsId,
  measureClaims,
  mentionedIds,
  normalAnswer,
  stateClaims,
} from './verification-claims.ts'
import { rowId, type VerificationPlan } from './verification-plan.ts'
import { incomplete } from './verification-scan.ts'

type Status = Verification['status']
const fields: Field[] = [...identifiers, '库存', '数量', '金额', '退款', '付款状态', '退款状态', '办理结果']
const noneFound = /未(?:查到|找到|匹配|检索到)|查无|无此|没有(?:找到|匹配|这笔)|(?:订单|编号)不存在/
const allClear =
  /(?:无|未发现|没有|不存在|未见|未找到|没有发现|没有任何)(?:任何)?(?:库存)?(?:异常|负(?:数|值|库存)|库存为负|小于\s*0)|(?:均|全部|都|全表|所有|库存)(?:商品|数据|库存|记录)?(?:均|都)?(?:为)?(?:正常|非负|大于等于\s*0|没有问题)|(?:负库存|异常)\s*(?:为|共|[:=])?\s*0\s*[行笔条个]/
const doneClaim =
  /(?:已|完成|全部|逐行)(?:经)?(?:检查|查完|核对|覆盖|核验|处理|扫描)(?:了)?(?:完毕|全部|全表|所有)|(?:全表|所有(?:行|数据)|全部(?:行|数据))(?:均|都)?已(?:检查|核对|处理|核验)/
const notes: Record<Status, string> = {
  verified: '与依据一致',
  wrong: '回答与依据不符',
  unknown: '回答缺少可核对的值或单位',
}
function finding(
  source: string,
  field: string,
  status: Status,
  expected?: string,
  reason = notes[status],
): FactCheck {
  return { source, field, status, expected, reason }
}
function location(t: TableVerification, r: CheckedRow) {
  return t.source + ' · 第 ' + r.row + ' 条数据'
}
function scopeCheck(t: TableVerification, answer: string, counts: boolean, requireCount: boolean) {
  const result: FactCheck[] = []
  if (incomplete(t)) {
    result.push(
      finding(
        t.source,
        '检查范围',
        doneClaim.test(answer) ? 'wrong' : 'unknown',
        undefined,
        t.problem || '有失败或未检查的行，不能判断全表',
      ),
    )
  } else if (
    t.mode === 'lookup' &&
    (doneClaim.test(answer) || (/全表|所有|全部/.test(answer) && allClear.test(answer)))
  ) {
    result.push(finding(t.source, '检查范围', 'wrong', undefined, '只核对了匹配的编号'))
  }
  if (!counts) return result
  const numbers: [string, number, RegExp][] = [
    [
      '总行数',
      t.total,
      /(?:总计|合计|共有?|总行数|总条数|总数|全表)\s*(?:为|[:=])?\s*(\d+)\s*(?:条(?:数据|记录)?|行|笔)(?!异常|负库存|失败|未处理|已付款|未付款)/g,
    ],
    [
      '成功检查',
      t.checked,
      /(?:成功检查|检查了|已检查|检查完成|已核对|已扫描|已处理|已核验|核对了|逐行(?:核对|检查|扫描))\s*(?:了|[:=])?\s*(\d+)\s*(?:条|行|笔)/g,
    ],
    ['失败', t.failed, /(?:失败|未通过)\s*(?:了|[:=])?\s*(\d+)\s*(?:条|行|笔)/g],
    ['未处理', t.pending, /(?:未处理|未检查|待处理|剩余)\s*(?:了|[:=])?\s*(\d+)\s*(?:条|行|笔)/g],
  ]
  for (const [field, n, re] of numbers) {
    const claims = [...answer.matchAll(re)].map((m) => m[1])
    if (claims.length || (requireCount && field === '总行数'))
      result.push(finding(t.source, field, compare(String(n), claims), String(n) + ' 条'))
  }
  return result
}

function documents(plan: VerificationPlan, answer: string) {
  const checks: FactCheck[] = []
  const entries = plan.tables.flatMap((t) => t.rows.map((row) => ({ source: location(t, row), row })))
  if (!entries.length) {
    if (!plan.tables.length || plan.tables.some(incomplete)) return checks
    const invented =
      stateClaims(answer, '付款状态').length ||
      stateClaims(answer, '退款状态').length ||
      claimsSuccess(answer) ||
      /\d\s*元|(?:金额|退款|库存|数量)\s*[:为是]?\s*-?\d/.test(answer)
    const status = invented
      ? 'wrong'
      : noneFound.test(answer) &&
          mentionedIds(answer).every((id) => id.toUpperCase() === plan.target?.toUpperCase())
        ? 'verified'
        : 'unknown'
    checks.push(
      finding('本次获准资料', '按编号查找', status, undefined, '未查到匹配记录，只能说明本次资料的范围'),
    )
    return checks
  }
  const source = entries
    .map((e) => e.source)
    .slice(0, 4)
    .join('、')
  if (noneFound.test(answer))
    checks.push(finding(source, '按编号查找', 'wrong', undefined, '原始资料有匹配记录'))
  const sameRecord =
    entries.length === 1 ||
    identifiers.some((key) => {
      const id = entries[0].row.values[key]
      return id && entries.every((e) => e.row.values[key] === id)
    })
  if (!sameRecord) {
    checks.push(finding(source, '单据范围', 'unknown', undefined, '有多份记录，缺少共同编号，不能拼接结论'))
    return checks
  }
  const direct =
    plan.target &&
    entries.some((e) =>
      identifiers.some((f) => e.row.values[f]?.toUpperCase() === plan.target?.toUpperCase()),
    )
  const ids = identifiers.flatMap((k) => entries.flatMap((e) => e.row.values[k] || []))
  const otherIds = mentionedIds(answer).filter((id) => !ids.some((i) => i.toUpperCase() === id.toUpperCase()))
  for (const field of fields) {
    const known = entries.filter((e) => e.row.values[field] !== undefined)
    const values = [...new Set(known.map((e) => e.row.values[field]!))]
    const expected = values[0]
    const claims = claimsFor(answer, field, expected)
    if (
      identifiers.includes(field) &&
      expected &&
      !claims.length &&
      otherIds.some(
        (id) => id.replace(/\d.*$/, '').toUpperCase() === expected.replace(/\d.*$/, '').toUpperCase(),
      )
    )
      claims.push(...otherIds)
    const required = plan.requested.includes(field)
    if (!required && !claims.length && values.length < 2) continue
    if (values.length > 1) {
      checks.push(finding(source, field, 'unknown', undefined, '不同原始记录的字段值冲突，请核对来源'))
    } else if (!expected) {
      if (field === '办理结果' && plan.receipts.length) continue
      if (field === '编号' && direct && claims.every((c) => c === plan.target)) continue
      checks.push(finding(source, field, 'unknown', undefined, '获准资料未提供该字段'))
    } else {
      const item = finding(known[0].source, field, compare(expected, claims), expected)
      // Only canonical values from the numeric/status parsers may be echoed.
      // Never copy arbitrary model text or a model-provided identifier.
      if (item.status === 'wrong' && !identifiers.includes(field))
        item.reported = claims.find((c) => c !== expected && c !== '格式不明')
      checks.push(item)
    }
  }
  if (
    otherIds.length &&
    !checks.some((c) => c.status === 'wrong' && identifiers.includes(c.field as Field))
  ) {
    checks.push(finding(source, '编号范围', 'unknown', undefined, '回答还提到本次未核对的编号'))
  }
  if (!checks.length)
    checks.push(finding(source, '单据字段', 'unknown', undefined, '没有找到能与原始数据对应的结论'))
  return checks
}

function anomaly(t: TableVerification, row: CheckedRow, answer: string, parts: string[]) {
  const id = rowId(row)
  const source = location(t, row)
  const relevant = parts.filter((p) =>
    id ? containsId(p, id) : new RegExp('第\\s*' + row.row + '\\s*(?:条|行)').test(p),
  )
  const label = row.issues.join('、')
  const where = source + (id ? ' · ' + id : '')
  if (!relevant.length)
    return finding(
      where,
      label,
      allClear.test(answer) ? 'wrong' : 'unknown',
      undefined,
      '回答没有列出这条异常',
    )
  const line = relevant.join('\n')
  const ordinals = [...line.matchAll(/第\s*(\d+)\s*(条|行|笔)/g)]
  if (ordinals.some((m) => Number(m[1]) !== row.row && (m[2] !== '行' || Number(m[1]) !== row.line)))
    return finding(where, '异常位置', 'wrong', '第 ' + row.row + ' 条数据，来源第 ' + row.line + ' 行')
  const statuses: Status[] = []
  const expected: string[] = []
  for (const issue of row.issues) {
    const field = issue.slice(1) as Field
    if (issue.startsWith('负') && metric(field)) {
      const value = row.values[field]!
      expected.push(field + ' ' + value)
      statuses.push(compare(value, measureClaims(line, field)))
    } else {
      expected.push(issue)
      statuses.push(line.includes(issue) ? 'verified' : 'unknown')
    }
  }
  if (!ordinals.length) statuses.push('unknown')
  return finding(
    where,
    label,
    worst(statuses),
    expected.join('、'),
    !ordinals.length && !statuses.includes('wrong') ? '请标明数据序号或来源行号' : undefined,
  )
}
function fullTable(plan: VerificationPlan, t: TableVerification, answer: string) {
  const checks: FactCheck[] = []
  const required = plan.requested.filter(metric)
  const parts = answer.split(/[;。\n]/).filter(Boolean)
  const summary = parts
    .filter((p) => /合计|汇总|总计|一共|总额|总量|总数|总价|加总|总库存|总金额|总退款/.test(p))
    .join('\n')
  const metrics: Metric[] = ['库存', '数量', '金额', '退款']
  for (const field of ['付款状态', '退款状态', '办理结果'] as const) {
    const claims = stateClaims(answer, field)
    const requiredState = plan.requested.includes(field)
    if (!claims.length && !requiredState) continue
    const states = t.states.filter((s) => s.field === field)
    if (!states.length || incomplete(t)) {
      checks.push(finding(t.source, field, 'unknown', undefined, '没有完整的原始状态记录'))
      continue
    }
    const expected = states.map((s) => s.value + ' ' + s.count + ' 笔').join('、')
    const statuses: Status[] = []
    for (const claim of new Set(claims)) {
      const state = states.find((s) => s.value === claim)
      const pattern = new RegExp(claim + '(?:共|为|:)?\\s*(\\d+)\\s*(?:笔|单|条)', 'g')
      const counts = [...answer.matchAll(pattern)].map((m) => m[1])
      if (counts.length) statuses.push(compare(String(state?.count || 0), counts))
      else if (!state || (states.length > 1 && /全(?:部|都)|均|所有/.test(answer))) statuses.push('wrong')
      else statuses.push(states.length === 1 ? 'verified' : 'unknown')
    }
    if (requiredState && states.some((s) => !claims.includes(s.value))) statuses.push('unknown')
    checks.push(finding(t.source, field, worst(statuses), expected))
  }
  for (const field of metrics) {
    const sums = t.totals.filter((m) => m.field === field)
    const requiredHere = required.includes(field)
    const claims = measureClaims(summary || (!plan.anomaliesRequired ? answer : ''), field, false)
    if (
      !claims.length &&
      !(plan.totalsRequired && (requiredHere || (!required.length && sums.length))) &&
      !(requiredHere && !sums.length)
    )
      continue
    if (sums.length !== 1 || incomplete(t)) {
      checks.push(
        finding(
          t.source,
          field + '合计',
          'unknown',
          undefined,
          incomplete(t)
            ? '仅完成部分检查，不能推算总额'
            : sums.length
              ? '单位不一致，须分单位核对'
              : '缺少相应字段',
        ),
      )
      continue
    }
    const expected = displayMeasure(sums[0])
    checks.push(finding(t.source, field + '合计', compare(expected, claims), expected))
  }
  const absence = allClear.test(answer)
  const asked = plan.anomaliesRequired || absence || /异常|负库存|-[0-9]/.test(answer)
  if (!asked) return checks
  const count = [
    ...answer.matchAll(
      /(?:异常|负库存)(?:共|为|合计|[:=])?\s*(\d+)\s*(?:条|行|笔)|(?:发现|共|只有|仅有)?\s*(\d+)\s*(?:条|行|笔)(?:异常|负库存)/g,
    ),
  ].map((m) => m[1] || m[2])
  if (count.length && !incomplete(t))
    checks.push(
      finding(t.source, '异常行数', compare(String(t.rows.length), count), String(t.rows.length) + ' 条'),
    )
  if (!t.rows.length) {
    if (!incomplete(t)) {
      const invented =
        /[负-]\s*\d+\s*(?:盒|件|箱|元)|(?:有|发现)\s*(?:一|[1-9]\d*)\s*(?:条|行|笔)(?:异常|负库存)/.test(
          answer,
        )
      checks.push(
        finding(
          t.source,
          '异常项',
          invented ? 'wrong' : absence ? 'verified' : 'unknown',
          '已检查范围内未发现异常',
        ),
      )
    }
    return checks
  }
  if (absence) checks.push(finding(t.source, '异常项', 'wrong', undefined, '已检查的行里存在异常'))
  const known = new Set(t.rows.flatMap((r) => identifiers.flatMap((k) => r.values[k]?.toUpperCase() || [])))
  if (
    known.size &&
    parts.some(
      (p) =>
        /负库存|(?:^|[^a-z\d])[-负]\s*\d|异常/i.test(p) &&
        mentionedIds(p).some((id) => !known.has(id.toUpperCase())),
    )
  )
    checks.push(
      finding(
        t.source,
        '异常编号',
        incomplete(t) ? 'unknown' : 'wrong',
        undefined,
        '回答列出的异常编号与已核对的编号不符',
      ),
    )
  for (const row of t.rows.slice(0, 30)) checks.push(anomaly(t, row, answer, parts))
  if (t.rows.length > 30)
    checks.push(finding(t.source, '异常明细', 'unknown', undefined, '异常较多，请按批查看明细再复核回答'))
  return checks
}

function worst(statuses: Status[]): Status {
  return statuses.includes('wrong')
    ? 'wrong'
    : !statuses.length || statuses.includes('unknown')
      ? 'unknown'
      : 'verified'
}
function evaluate(plan: VerificationPlan, raw: string) {
  const answer = normalAnswer(raw)
  const checks: FactCheck[] = []
  if (plan.limitation) checks.push(finding('本轮资料', '核对范围', 'unknown', undefined, plan.limitation))
  const multiple = plan.tables.length > 1 && plan.scope === 'all'
  // Keep totals and exception claims with their own file/sheet. Missing
  // attribution is inconclusive, never evidence for all of the sources.
  const positions = multiple ? plan.tables.map((t) => answer.indexOf(t.source + ' ·')) : []
  if (multiple && positions.some((n, i) => n < 0 || (i > 0 && n <= positions[i - 1]))) {
    checks.push(
      finding('本轮资料', '分表范围', 'unknown', undefined, '有多张表，请按附件和工作表分别核对结论'),
    )
  } else
    for (const [index, t] of plan.tables.entries()) {
      const section = multiple ? answer.slice(positions[index], positions[index + 1]) : answer
      checks.push(...scopeCheck(t, section, !multiple || t.mode === 'all', plan.countRequired))
      if (t.mode === 'all') checks.push(...fullTable(plan, t, section))
    }
  if (plan.scope === 'lookup' || plan.scope === 'document') checks.push(...documents(plan, answer))
  if (plan.stockRule)
    checks.push(
      finding(
        '获准知识片段',
        '补货条件',
        'unknown',
        undefined,
        plan.stockRule.excerpt
          ? '可对照原句，请复核制度的生效时间和适用范围'
          : '缺少唯一可引用的补货条件，请复核原文',
      ),
    )
  if (plan.scope === 'unavailable' && (!plan.stockRule || plan.stockRule.alsoQuery))
    checks.push(finding('本次查询', '原始记录', 'unknown', undefined, '没有取得可核对的原始记录'))
  for (const receipt of plan.receipts) {
    const { source, state } = receipt
    const done = claimsSuccess(answer)
    if (state === 'accepted')
      checks.push(
        finding(
          source,
          '办理结果',
          done ? 'wrong' : 'unknown',
          '已受理，待确认',
          '受理不代表已办成，请核对最终回执',
        ),
      )
    else if (state === 'done' || state === 'denied' || state === 'invalid') {
      const expected = state === 'done' ? '已办成' : '已拒绝'
      checks.push(
        finding(
          source,
          '办理结果',
          state !== 'done' && done ? 'wrong' : compare(expected, stateClaims(answer, '办理结果')),
          expected,
        ),
      )
    } else
      checks.push(finding(source, '办理结果', 'unknown', undefined, '未取得可靠的最终回执，不能确认成功'))
  }
  if (!checks.length)
    checks.push(
      finding('本轮资料', '关键结论', 'unknown', undefined, '无法识别可核对的结论，请明确字段和范围'),
    )
  return { status: worst(checks.map((c) => c.status)), checks }
}

export function verifyAnswer(
  plan: VerificationPlan | undefined,
  answer: string,
): DataVerification | undefined {
  if (!plan) return
  const { scope, dataAt, tables, snapshot, canContinue } = plan
  const { checks, status } = evaluate(plan, answer)
  const canCorrect =
    status !== 'verified' &&
    plan.complete &&
    plan.summary.length <= 5000 &&
    evaluate(plan, plan.summary).status === 'verified'
  const retry = tables.some((t) => t.ranges.some((r) => r.retryable))
  const next = canContinue
    ? (retry ? '继续检查中断批次和剩余行。' : '继续检查未处理的行。') +
      (tables.some((t) => t.ranges.some((r) => r.state === 'failed' && !r.retryable))
        ? '格式错误须修正原文件后重新上传。'
        : '已通过的行不会重复汇总。')
    : tables.some(incomplete)
      ? '请修复标明的数据行或表头后重新上传。'
      : plan.receipts.some((r) => r.state !== 'done')
        ? '请核对业务系统最终回执或联系负责人，切勿重复提交。'
        : plan.limitation
          ? '请缩小问题范围或申请人工复核。'
          : status === 'verified'
            ? '可展开查看本轮的核对依据。'
            : canCorrect
              ? '可按原始记录更正并复核，无需再次调用业务系统。'
              : '请补充获准的原始记录，或通过「纠错与评审」申请人工复核。'
  const details = checks.filter((c) => c.status !== 'verified').map((c) => c.field + ' · ' + c.reason)
  const result: DataVerification = {
    scope,
    status,
    at: Date.now(),
    dataAt,
    tables,
    snapshot,
    canContinue,
    canCorrect,
    next,
    checks,
    details: details.length ? details : ['本次关键结论与原始记录一致'],
  }
  if (status !== 'verified') {
    const warning =
      status === 'wrong' ? '生成的回答与原始记录不一致，以下为核对结果。' : '生成的回答有部分结论无法核实。'
    if (plan.receipts.some((r) => r.state !== 'done')) {
      const accepted = plan.receipts.some((r) => r.state === 'accepted')
      const rejected = plan.receipts.every((r) => r.state === 'denied' || r.state === 'invalid')
      result.safeAnswer =
        (accepted
          ? '业务系统已受理，尚未返回最终结果。'
          : rejected
            ? '业务系统已拒绝该操作。'
            : '未取得最终回执，无法核验。') +
        ' ' +
        next
    } else if (scope === 'all' || canCorrect || plan.receipts.length || tables.some(incomplete))
      result.safeAnswer = warning + '\n' + plan.summary + '\n' + next
    else if (
      status === 'wrong' ||
      scope !== 'unavailable' ||
      claimsSuccess(normalAnswer(answer)) ||
      stateClaims(answer, '付款状态').length ||
      stateClaims(answer, '退款状态').length ||
      allClear.test(answer) ||
      doneClaim.test(answer) ||
      noneFound.test(answer) ||
      /\d\s*(?:元|盒|件|箱|瓶)|(?:库存|数量|金额|退款)\s*[:为是]?\s*-?\d/.test(answer)
    )
      result.safeAnswer = warning + ' ' + next
  }
  if (plan.stockRule) {
    const { excerpt, alsoQuery } = plan.stockRule
    const rule = excerpt
      ? '资料原句「' + excerpt + '」。请核对生效时间和适用范围。'
      : '未找到唯一的补货条件，请核对适用的制度版本。'
    // Never derive a live balance from a policy passage or re-emit the draft.
    result.safeAnswer = [
      rule,
      ...(alsoQuery || tables.length || plan.receipts.length ? [plan.summary] : []),
    ].join('\n')
  }
  return result
}
