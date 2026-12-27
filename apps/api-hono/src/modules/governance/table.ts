import { Failure, stable } from '../core/public.ts'

type Facts = Record<string, string>
type Line = { number: number; fields: string[] }
type Entry = { number: number; key: string; facts: Facts; valid: boolean }
type Sheet = { rows: Entry[]; index: Map<string, Entry[]>; preview: Line[] }
type Column = { name: string; scale: number }

function lines(text: string) {
  const rows: Line[] = []
  let fields: string[] = [],
    cell = ''
  const delimiter = text
    .split('\n')
    .find((line) => line.trim())
    ?.includes('\t')
    ? '\t'
    : ','
  let line = 1,
    start = 1,
    quoted = false,
    closing = false
  for (let i = 0; i <= text.length; i++) {
    const c = i === text.length ? '\n' : text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') {
        quoted = false
        closing = true
      } else {
        cell += c
        if (c === '\n') line++
      }
    } else if (c === delimiter || c === '\n') {
      if (fields.length >= 64) throw Failure.invalid()
      fields.push(cell)
      cell = ''
      closing = false
      if (c === '\n') {
        if (fields.length !== 1 || fields[0].trim()) rows.push({ number: start, fields })
        fields = []
        start = ++line
        if (rows.length > 100001) throw Failure.invalid()
      }
    } else if (closing) throw Failure.invalid()
    else if (c === '"') {
      if (cell) throw Failure.invalid()
      quoted = true
    } else cell += c
  }
  if (quoted) throw Failure.invalid()
  return rows
}
function column(raw: string): Column {
  const name = raw.trim().toLowerCase().replaceAll('（', '(').replaceAll('）', ')')
  if (!name) throw Failure.invalid()
  const fields: [string[], string, number][] = [
    [['编号', '商品编号', '订单号', '凭证号', 'sku', 'id'], 'id', -1],
    [['金额(元)', '金额元', 'amountyuan'], 'amountFen', 2],
    [['金额(分)', '金额分', 'amountfen'], 'amountFen', 0],
    [['退款(元)', '退款金额(元)', 'refundyuan'], 'refundFen', 2],
    [['退款(分)', '退款金额(分)', 'refundfen'], 'refundFen', 0],
    [['状态', '交易状态', 'status'], 'state', -1],
    [['数量', 'quantity'], 'quantity', 0],
    [['单位', 'unit'], 'unit', -1],
  ]
  for (const [aliases, field, scale] of fields) if (aliases.includes(name)) return { name: field, scale }
  return { name: 'other:' + name, scale: -1 }
}

// Move the decimal point in the input string. Monetary comparison never rounds a binary float.
function decimal(raw: string, scale: number) {
  const [whole, fraction = ''] = raw.split('.')
  const digits = (whole + fraction.padEnd(scale, '0').slice(0, scale)).replace(/^0+(?=\d)/, '')
  const remainder = fraction.slice(scale).replace(/0+$/, '')
  return remainder ? digits + '.' + remainder : digits
}

function validRefund(facts: Facts) {
  if (!facts.amountFen) return false
  const refund = BigInt(facts.refundFen)
  const amount = BigInt(facts.amountFen)
  if (refund > amount) return false
  const state = facts.state?.toLowerCase()
  if (['未退款', '未付款', '未支付', '待付款', '待支付', 'unpaid'].includes(state)) return refund === 0n
  if (['已全额退款', '全额退款', 'fully_refunded'].includes(state)) return refund > 0n && refund === amount
  if (['已部分退款', '部分退款', 'partially_refunded'].includes(state)) return refund > 0n && refund < amount
  if (['已退款', '退款成功', 'refunded'].includes(state)) return refund > 0n
  return true
}

function entry(line: Line, columns: Column[]) {
  if (columns.length !== line.fields.length) throw Failure.invalid()
  const facts: Facts = {}
  let valid = true
  for (const [i, col] of columns.entries()) {
    let value = line.fields[i].trim()
    if (!value || value.startsWith('=') || value.length > 500 || col.name.startsWith('other:')) valid = false
    if (col.scale >= 0) {
      if (!/^[0-9]{1,16}(\.[0-9]{1,8})?$/.test(value)) valid = false
      else {
        value = decimal(value, col.scale)
        if (col.name.endsWith('Fen') && value.includes('.')) valid = false
      }
    }
    facts[col.name] = value
  }
  if (!facts.id) throw Failure.invalid()
  if (Object.hasOwn(facts, 'quantity') && !Object.hasOwn(facts, 'unit')) valid = false
  if (valid && Object.hasOwn(facts, 'refundFen')) valid = validRefund(facts)
  return { number: line.number, key: facts.id, facts, valid }
}
function workbook(raw: string) {
  if (!raw?.trim() || raw.length > 1048576) throw Failure.invalid()
  let text = raw.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '')
  if (text.startsWith('```csv\n') && text.trimEnd().endsWith('```'))
    text = text.slice(7, text.lastIndexOf('```'))
  const prefix = '【工作表 · '
  if (!text.startsWith(prefix)) return { named: false, sheets: new Map([['Sheet1', text]]) }
  const sheets = new Map<string, string>()
  for (const section of text.split(/\n\n(?=【工作表 · )/)) {
    const line = section.indexOf('\n')
    if (line <= prefix.length + 1 || section[line - 1] !== '】') throw Failure.invalid()
    const name = section.slice(prefix.length, line - 1)
    if (
      !name.trim() ||
      name.trim() !== name ||
      name.length > 128 ||
      /[\x00-\x1F\x7F-\x9F]/.test(name) ||
      sheets.size >= 256 ||
      sheets.has(name)
    )
      throw Failure.invalid()
    sheets.set(name, section.slice(line + 1))
  }
  return { named: true, sheets }
}
function parse(text: string | undefined): Sheet {
  if (text === undefined) throw Failure.invalid()
  const body = lines(text)
  if (body.length < 2) throw Failure.invalid()
  const columns = body[0].fields.map(column)
  const names = new Set(columns.map((col) => col.name))
  if (names.size !== columns.length || !names.has('id') || names.size < 2) throw Failure.invalid()
  const rows: Entry[] = [],
    index = new Map<string, Entry[]>()
  for (const line of body.slice(1)) {
    const row = entry(line, columns)
    rows.push(row)
    const existing = index.get(row.key)
    if (existing) existing.push(row)
    else index.set(row.key, [row])
  }
  return { rows, index, preview: body.slice(0, 4) }
}

function cell(raw: string) {
  const trimmed = raw.trim()
  const chars = Array.from(trimmed)
  return chars.length <= 80 ? trimmed : chars.slice(0, 79).join('') + '…'
}

export class VerificationTable {
  private readonly source: Sheet
  private readonly claims: Sheet
  private constructor(source: Sheet, claims: Sheet) {
    this.source = source
    this.claims = claims
  }
  static tables(source: string) {
    const selectable: string[] = []
    try {
      for (const [name, text] of workbook(source).sheets) {
        try {
          parse(text)
          selectable.push(name)
        } catch (error) {
          // A cover sheet does not invalidate the other worksheets.
          if (!(error instanceof Failure)) throw error
        }
      }
    } catch (error) {
      if (!(error instanceof Failure)) throw error
    }
    return selectable
  }
  static open(source: string, answer: string, table: string) {
    const book = workbook(source)
    const original = parse(book.sheets.get(table))
    try {
      const reported = workbook(answer)
      if (!reported.named && book.sheets.size > 1) throw Failure.invalid()
      return new VerificationTable(original, parse(reported.sheets.get(reported.named ? table : 'Sheet1')))
    } catch (e) {
      if (!(e instanceof Failure)) throw e
      return new VerificationTable(original, { rows: [], index: new Map(), preview: [] })
    }
  }
  get size() {
    return this.source.rows.length
  }
  get extraAnswerRows() {
    return this.claims.rows.reduce((n, row) => n + Number(!this.source.index.has(row.key)), 0)
  }
  preview() {
    const [header, ...rows] = this.source.preview
    const positions = header.fields.flatMap((name, i) => (column(name).name.startsWith('other:') ? [] : [i]))
    return {
      totalRows: this.size,
      skippedColumns: header.fields.length - positions.length,
      columns: positions.map((i) => cell(header.fields[i])),
      samples: rows.map((row) => ({
        sourceRow: row.number,
        cells: positions.map((i) => cell(row.fields[i])),
      })),
    }
  }
  check(row: number) {
    const original = this.source.rows[row - 1]
    if (!original) throw Failure.invalid()
    const sourceRow = original.number
    const uncertain = (reason: string) => ({ sourceRow, state: 'indeterminate', reason })
    if (!original.valid) return uncertain('source_incomplete')
    if (this.source.index.get(original.key)?.length !== 1) return uncertain('ambiguous_source')
    const matching = this.claims.index.get(original.key)
    if (matching?.length !== 1 || !matching[0].valid) return uncertain('ambiguous_answer')
    const claim = matching[0].facts
    if (
      stable(Object.keys(original.facts).sort()) !== stable(Object.keys(claim).sort()) ||
      original.facts.unit !== claim.unit
    )
      return uncertain('different_fields_or_units')
    return stable(original.facts) === stable(claim)
      ? { sourceRow, state: 'confirmed', reason: 'matched' }
      : { sourceRow, state: 'deviation', reason: 'different_value' }
  }
  correction(row: number) {
    if (this.check(row).state !== 'deviation') throw Failure.forbidden()
    return { ...this.source.rows[row - 1].facts }
  }
}
