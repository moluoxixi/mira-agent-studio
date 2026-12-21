import type {
  CheckedRow,
  DataVerification,
  Field,
  Measure,
  RowRange,
  TableVerification,
} from '@mira/contracts/verification'
import {
  add,
  displayMeasure,
  effectiveColumn,
  exceeds,
  identifier,
  identifiers,
  metric,
  money,
  parseMeasure,
  statusValue,
} from './verification-fields.ts'
import type { Sheet, Target } from './verification-source.ts'

export type ScanOptions = {
  dataAt?: number
  batchSize?: number
  maxBatches?: number
  previous?: DataVerification
  // Server-side batch boundary, e.g. for a local resource or deadline check.
  beforeBatch?: (batch: { source: string; from: number; to: number }) => void
}

type State = Omit<RowRange, 'from' | 'to'>
const ready: State = { state: 'checked' }
const failed = (reason: string): State => ({ state: 'failed', reason })
const pending: State = { state: 'pending' }
export const incomplete = (t: TableVerification) =>
  !!(t.problem || t.failed || t.pending || (t.mode === 'all' && t.checked !== t.total))
export const canResume = (t: TableVerification) =>
  !!(t.pending || t.ranges.some((r) => r.state === 'failed' && r.retryable))

function inspect(sheet: Sheet, row: number) {
  const { cells, line, malformed } = sheet.rows[row - 1]
  const result: CheckedRow = { row, line, values: {}, issues: [] }
  const measures: Measure[] = []
  const faults = new Set<string>()
  if (malformed || cells.length > sheet.columns.length) faults.add('列数或引号不匹配')
  const unit = (name: string) => cells[sheet.columns.findIndex((c) => c?.field === name)] || ''
  for (const [i, col] of sheet.columns.entries()) {
    if (!col || col.field === '单位' || col.field === '币种') continue
    const raw = cells[i] || ''
    const header = effectiveColumn(col, raw)
    const field = header.field as Field
    let value: string | undefined
    if (metric(field)) {
      const amount = parseMeasure(header, raw, unit(money(field) ? '币种' : '单位'))
      if (amount) {
        value = displayMeasure(amount)
        measures.push(amount)
        if (amount.value.startsWith('-')) result.issues.push('负' + field)
      }
    } else if (identifiers.includes(field)) value = identifier(raw)
    else value = statusValue(field, raw)
    if (value === undefined) faults.add(field + '缺失或格式不明')
    else if (result.values[field] !== undefined) faults.add(field + '列重复')
    else result.values[field] = value
  }
  const { 金额, 退款, 退款状态 } = result.values
  if (金额 && 退款 && !金额.startsWith('-') && !退款.startsWith('-')) {
    if (exceeds(退款, 金额)) result.issues.push('退款超过金额')
  }
  if (退款 && 退款状态 === '未退款' && 退款 !== '0元') result.issues.push('退款金额与状态冲突')
  return { result, measures, reason: [...faults].join('、') }
}

function compress(states: Map<number, State>) {
  const ranges: RowRange[] = []
  for (const [row, s] of states) {
    const last = ranges.at(-1)
    if (
      last &&
      row === last.to + 1 &&
      last.state === s.state &&
      last.reason === s.reason &&
      last.retryable === s.retryable
    )
      last.to = row
    else ranges.push({ ...s, from: row, to: row })
  }
  return ranges
}

export function scanTables(
  sheets: Sheet[],
  selector: Target | undefined,
  all: boolean,
  options: ScanOptions,
) {
  const target = selector?.id
  const size = Math.max(1, Math.floor(options.batchSize || 20))
  let batches = Math.max(0, Math.floor(options.maxBatches ?? Infinity))
  // Partial final batches of different sheets must still fit in a single
  // 1,000-row turn. Tests may independently limit batch count.
  let remaining = options.maxBatches === undefined ? 1000 : Infinity
  return sheets.map((sheet, index): TableVerification => {
    const { source, columns, rows } = sheet
    const previous = options.previous?.tables[index]
    const total = rows.length
    const lookup = !!target || (!all && (sheet.document || total === 1))
    const mode = lookup ? 'lookup' : 'all'
    const output: TableVerification = {
      source,
      mode,
      target,
      dataAt: previous?.dataAt ?? sheet.dataAt,
      asOf: sheet.asOf,
      total,
      checked: 0,
      failed: 0,
      pending: 0,
      ranges: [],
      rows: [],
      totals: [],
      states: [],
    }
    const specified = selector?.field
    const idCols = columns.flatMap((c, i) =>
      c && (specified ? c.field === specified : identifiers.includes(c.field as Field)) ? [i] : [],
    )
    if (specified && !idCols.length && !columns.some((c) => c?.field === '订单号' || c?.field === '凭证号')) {
      const generic = columns.findIndex((c) => c?.field === '编号')
      if (generic >= 0) idCols.push(generic)
    }
    const fields = columns.flatMap((c) => (c ? [c.field] : []))
    const problem =
      sheet.problem ||
      (columns.length > 512
        ? '表格超过 512 列，请精简后重新上传'
        : !total
          ? '没有可检查的数据行'
          : new Set(fields).size !== fields.length
            ? '同一字段有多列，请明确表头后重新上传'
            : target && !idCols.length
              ? '缺少可按编号查找的列'
              : !fields.some(
                    (f) => f !== '单位' && f !== '币种' && (lookup || !identifiers.includes(f as Field)),
                  )
                ? '找不到可核对的库存、数量、金额或业务字段'
                : undefined)
    if (problem) {
      output.problem = problem
      if (total) {
        output.failed = total
        output.ranges = [{ from: 1, to: total, state: 'failed', reason: problem }]
      }
      return output
    }
    // Identity is (immutable source, data ordinal). Identical quantities or
    // repeated SKUs on different lines may be legitimate transactions.
    const states = new Map<number, State>()
    for (const [i, row] of rows.entries()) {
      if (
        target &&
        !idCols.some((k) => identifier(row.cells[k] || '')?.toUpperCase() === target.toUpperCase())
      ) {
        if (row.malformed || !idCols.some((k) => identifier(row.cells[k] || '')))
          states.set(i + 1, failed('编号缺失或该行无法解析，不能排除匹配'))
        continue
      }
      states.set(i + 1, pending)
    }
    const saved = new Map<number, CheckedRow>()
    if (previous) {
      for (const range of previous.ranges) {
        if (range.state === 'pending' || range.retryable) continue
        for (let row = range.from; row <= range.to; row++)
          if (states.has(row))
            states.set(row, range.state === 'checked' ? ready : failed(range.reason || '无法解析'))
      }
      for (const row of previous.rows) saved.set(row.row, row)
      output.totals = previous.totals.map((m) => ({ ...m }))
      output.states = previous.states.map((s) => ({ ...s }))
    }
    const todo = [...states.keys()].filter((row) => states.get(row)?.state === 'pending')
    for (let cursor = 0; cursor < todo.length && batches > 0 && remaining > 0; cursor += size) {
      const batch = todo.slice(cursor, cursor + Math.min(size, remaining))
      remaining -= batch.length
      batches--
      try {
        options.beforeBatch?.({ source, from: batch[0], to: batch.at(-1)! })
      } catch {
        for (const row of batch)
          states.set(row, { state: 'failed', reason: '本批检查中断，可继续核对', retryable: true })
        batches = 0
        break
      }
      let valid = 0
      for (const row of batch) {
        const { result, measures, reason } = inspect(sheet, row)
        states.set(row, reason ? failed(reason) : ready)
        if (reason) {
          const raw = rows[row - 1]
          if (
            lookup &&
            !raw.malformed &&
            raw.cells.length === columns.length &&
            Object.keys(result.values).length
          ) {
            result.issues.push('部分字段无法核验')
            saved.set(row, result)
          }
          continue
        }
        valid++
        for (const value of measures) add(output.totals, value)
        for (const field of ['付款状态', '退款状态', '办理结果'] as const) {
          const value = result.values[field]
          if (!value) continue
          const state = output.states.find((s) => s.field === field && s.value === value)
          if (state) state.count++
          else output.states.push({ field, value, count: 1 })
        }
        if (lookup || result.issues.length) saved.set(row, result)
      }
      // A completely unreadable batch often means a shifted header. Leave
      // the rest for an explicit continuation, never retry invalid cells.
      if (!valid) batches = 0
    }
    output.ranges = compress(states)
    for (const range of output.ranges) output[range.state] += range.to - range.from + 1
    output.rows = [...saved.values()].sort((a, b) => a.row - b.row)
    return output
  })
}
