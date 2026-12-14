import type { TaskStep } from '../shared/execution.ts'
import type { ResourceFile } from '../shared/web.ts'
import { clean, column, identifier, type Column } from './verification-fields.ts'

export type SourceRow = { line: number; cells: string[]; malformed?: boolean }
export type Sheet = {
  source: string
  dataAt: number
  asOf?: number
  columns: (Column | undefined)[]
  rows: SourceRow[]
  document?: boolean
  problem?: string
}

// Preserve record ordinals separately from physical lines (quoted CSV can span lines).
function csv(body: string, separator: string) {
  const rows: SourceRow[] = []
  let cells: string[] = [],
    cell = '',
    line = 1,
    start = 1
  let quoted = false,
    closed = false,
    malformed = false
  for (let i = 0; i <= body.length; i++) {
    const c = body[i] ?? '\n'
    if (quoted && i < body.length) {
      if (c === '"') {
        if (body[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
          closed = true
        }
      } else {
        cell += c
        if (c === '\n') line++
      }
    } else if (c === separator || c === '\n') {
      cells.push(cell.trim())
      cell = ''
      closed = false
      if (c === '\n') {
        if (cells.length > 1 || cells[0] || malformed || quoted)
          rows.push({ cells, line: start, malformed: malformed || quoted })
        start = ++line
        cells = []
        malformed = false
      }
    } else if (c === '"' && !cell.trim() && !closed) {
      quoted = true
    } else {
      if ((closed && c.trim()) || c === '"') malformed = true
      cell += c
    }
  }
  return rows
}

function table(source: string, dataAt: number, data: SourceRow[]): Sheet {
  const [header, ...rows] = data
  return {
    source,
    dataAt,
    rows,
    columns: header?.cells.map(column) || [],
    problem: !header || header.malformed ? '表头不完整，无法确定字段和数据范围' : undefined,
  }
}

function workbook(body: string, source: string, at: number): Sheet[] {
  const sheets: Sheet[] = []
  let current: SourceRow[] = [],
    line = 0
  function finish() {
    if (!current.length) return
    sheets.push(table(source + ' · 可见工作表 ' + (sheets.length + 1), at, current))
    current = []
  }
  for (const text of body.split('\n')) {
    if (/^【工作表 · .*】$/.test(text)) {
      finish()
      line = 0
      continue
    }
    line++
    if (text.trim()) current.push({ line, cells: text.split('\t').map((s) => s.trim()) })
  }
  finish()
  return sheets.length ? sheets : [table(source, at, [])]
}

function sourceTime(value: object) {
  const record = value as Record<string, unknown>
  const raw = record.asOf ?? record.dataTime ?? record.updatedAt ?? record.数据时间 ?? record.更新时间
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 && raw < 8640000000000000)
    return raw < 100000000000 ? raw * 1000 : raw
  if (
    typeof raw === 'string' &&
    /^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(raw)
  ) {
    const at = Date.parse(raw)
    if (Number.isFinite(at)) return at
  }
}
function structured(value: unknown, source: string, dataAt: number): Sheet | undefined {
  if (!value || typeof value !== 'object') return
  const list: unknown[] = Array.isArray(value)
    ? value
    : 'rows' in value && Array.isArray(value.rows)
      ? value.rows
      : [value]
  const records = list.map((row) =>
    row && typeof row === 'object' && !Array.isArray(row) ? (row as Record<string, unknown>) : {},
  )
  // Ignore unrecognised fields rather than copying entire tool payloads.
  const keys = [...new Set(records.flatMap((row) => Object.keys(row).filter((key) => column(key))))]
  if (!keys.length) return
  return {
    source,
    dataAt,
    asOf: sourceTime(value) ?? (records.length === 1 ? sourceTime(records[0]) : undefined),
    document: records.length === 1,
    columns: keys.map(column),
    rows: records.map((row, index) => ({
      line: index + 1,
      cells: keys.map((k) => {
        const raw = row[k]
        if (typeof raw === 'number' && Math.abs(raw) > Number.MAX_SAFE_INTEGER) return ''
        return ['string', 'number', 'boolean'].includes(typeof raw) ? String(raw) : ''
      }),
    })),
  }
}

const recordFields =
  /(?:^|[\s,;。|、])((?:订单|交易|实付|应付|付款|退款|支付)?金额|订单号|订单编号|单号|凭证号|回执号|流水号|(?:支付|付款|订单|退款|办理|回执)?状态|办理结果|库存(?:数量)?|数量|单位|退款)\s*(?:为|是|[:=])?\s*(已付款|已支付|已付清|尚未付款|未付款|待付款|未支付|已受理|已办成|办理成功|已完成|支付成功|已退款|未退款|退款中|已拒绝|[¥]?[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:\s*元)?|[¥]?[A-Za-z0-9_.\/-]+(?:\s*(?:元|盒|件|个|箱))?)(?=$|[\s,;。|、])/g
function documentFile(body: string, source: string, dataAt: number): Sheet | undefined {
  if (/^[\[{]/.test(body.trim())) {
    try {
      return structured(JSON.parse(body), source, dataAt)
    } catch {
      return
    }
  }
  const text = clean(body).replace(/[*`]/g, '')
  const stock = text.match(
    /^(?:商品|货号|编号|物料|SKU)\s*([A-Za-z0-9_-]+)\s*(?:的)?(?:库存|结余|余量)\s*[:为是]?\s*([+-]?\d+(?:\.\d+)?\s*[a-z\p{Script=Han}]{0,3})[。.]?$/iu,
  )
  if (stock) return structured({ 编号: stock[1], 库存: stock[2] }, source, dataAt)
  const matches = [...text.matchAll(recordFields)]
  // A free-form paragraph or an instruction cannot establish a transaction.
  if (!matches.length) return
  if (!matches.some((m) => /单号|订单编号|凭证号|回执号|流水号|办理结果/.test(m[1]))) {
    if (
      matches.length < 2 ||
      !matches.some((m) => m[1].includes('金额')) ||
      text.replace(recordFields, '').replace(/[\s,;。|、]/g, '')
    )
      return
  }
  return {
    source,
    dataAt,
    document: true,
    columns: matches.map((m) => column(m[1])),
    rows: [{ line: 1, cells: matches.map((m) => m[2]) }],
  }
}

export function readSources(files: ResourceFile[], steps: TaskStep[], at: number) {
  const sheets: Sheet[] = []
  for (const [index, file] of files.entries()) {
    // An excerpt carries neither completeness nor reliably aligned columns.
    if (file.origin) continue
    const body = file.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    const source = '附件 ' + (index + 1)
    if (/\.xlsx$/i.test(file.name)) sheets.push(...workbook(body, source, at))
    else if (/\.(?:csv|tsv)$/i.test(file.name)) {
      const first = body.split('\n', 1)[0]
      const separator =
        /\.tsv$/i.test(file.name) || first.includes('\t')
          ? '\t'
          : first.includes(';') && !first.includes(',')
            ? ';'
            : ','
      sheets.push(table(source, at, csv(body, separator)))
    } else if (/\.(?:json|txt|md|docx|pdf)$/i.test(file.name)) {
      const record = documentFile(body, source, at)
      if (record) sheets.push(record)
    }
  }
  for (const [i, step] of steps.entries()) {
    if (step.status !== 'done' || (step.outcome && step.outcome !== 'done')) continue
    for (const [j, result] of (step.result || []).entries()) {
      if (result.origin) continue
      const source = '授权结果 ' + (i + 1) + (j ? ' · ' + (j + 1) : '')
      const record = documentFile(result.text, source, step.updated)
      if (record) sheets.push(record)
    }
  }
  return sheets
}

export type Target = { id: string; field?: '订单号' | '凭证号' | '编号' }
export function lookupTarget(question: string): Target | undefined {
  const q = clean(question)
  // "全表中除了 ID0253 还有哪些负库存" must not turn into a point lookup.
  const full = /全表|全量|所有|逐(?:行|条|笔|项|个)|每(?:一)?(?:行|条|笔|个)|全部|整(?:张|份)?表|查遍/
  const only = /(?:只|仅)(?:查|看|核对)/.test(q.replace(/(?:别|不(?:要|能|可)?)(?:只|仅)(?:查|看|核对)/g, ''))
  if (full.test(q.replace(/(?:无需|不必|不用|不要|不查)(?:查|扫描)?全表/g, '')) && !only) return
  const explicit = q.match(
    /(订单(?:号|编号|id(?=\s|[:=]))?|单号|凭证号?|回执号?|商品(?:编码|编号|id(?=\s|[:=]))?|物料编码|编号|货号|编码|流水号|\bid\s*[:=])\s*(?:是|为|[:=#])?\s*([a-z\d][a-z\d_./-]*)/i,
  )
  const code = explicit?.[2] || q.match(/(?:^|[^a-z\d_-])([a-z][a-z\d_-]*\d[a-z\d_-]*)(?![a-z\d_-])/i)?.[1]
  const id = code && identifier(code.replace(/\.$/, ''))
  if (!id) return
  const label = explicit?.[1] || ''
  const field = /订单|单号/.test(label)
    ? '订单号'
    : /凭证|回执|流水/.test(label)
      ? '凭证号'
      : /商品|物料|货号/.test(label)
        ? '编号'
        : undefined
  return { id, field }
}
