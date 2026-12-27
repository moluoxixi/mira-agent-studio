/** All conversions retain the lowest billable unit. */
export function amountE8(text: string) {
  const match = /^(\d{1,8})(?:\.(\d{1,8}))?$/.exec(text)
  if (!match) throw new Error('请用非负金额，最多保留八位小数。')
  const amount = Number(match[1] + (match[2] ?? '').padEnd(8, '0'))
  if (!Number.isSafeInteger(amount)) throw new Error('金额超出精确计量范围。')
  return amount
}

export function yuan(amount: number) {
  if (!Number.isSafeInteger(amount)) throw new Error('金额无法精确计量。')
  const digits = Math.abs(amount).toString().padStart(9, '0')
  return (
    (amount < 0 ? '-' : '') + digits.slice(0, -8) + '.' + digits.slice(-8).replace(/0+$/, '').padEnd(2, '0')
  )
}

type Entry = {
  origin?: string
  state: string
  revision?: number
  actualE8?: number
  receipt?: string
  unit?: string
  unitE8?: number
  priceRevision?: number
}
const receiptId = /^[a-zA-Z0-9_-]{1,96}$/

export function correction(entry: Entry, receipt: string, amount: string, detail = '') {
  const { origin, revision, unit, unitE8, priceRevision } = entry
  if (
    !origin ||
    revision == null ||
    (revision === 0 ? entry.state !== 'sent' : entry.state !== 'settled' || entry.actualE8 == null)
  )
    throw new Error('此调用当前不可核对，请刷新账单。')
  if (!receiptId.test(receipt) || receipt === 'original') throw new Error('请核对供应方的新回执编号。')
  const actualE8 = amountE8(amount)
  const line = { origin, receipt, actualE8, expectedRevision: revision }
  if (revision === 0) {
    const quantity = Number(detail)
    if (!/^\d+$/.test(detail) || !Number.isSafeInteger(quantity) || (unit === 'request' && quantity > 1))
      throw new Error('请按原计费单位填写非负整数，单次请求只可填 0 或 1。')
    if (
      !['request', 'token'].includes(unit ?? '') ||
      unitE8 == null ||
      !priceRevision ||
      quantity * unitE8 !== actualE8
    )
      throw new Error('总实收与原单价和数量不符，请核对价格修订与账单。')
    return { ...line, quantity, priceRevision }
  }
  if (
    (revision > 1 && !detail) ||
    (entry.receipt && entry.receipt !== detail) ||
    (detail && !receiptId.test(detail)) ||
    receipt === detail
  )
    throw new Error('请核对上次回执编号，须与本次回执不同。')
  return { ...line, ...(detail ? { previousReceipt: detail } : {}) }
}

export function statement(text: string, loaded: Entry[]) {
  const rows = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
  if (!text.trim() || rows.length > 500) throw new Error('每批请提交 1 到 500 条记录。')
  const known = new Map(loaded.filter((item) => item.origin).map((item) => [item.origin, item]))
  const seen = new Set<string>()
  let total = 0n
  const items = rows.map((row, i) => {
    const fields = row.split('\t').map((item) => item.trim())
    const [origin, receipt, amount, detail] = fields
    const entry = known.get(origin)
    const prefix = '第 ' + (i + 1) + ' 行'
    if (!entry) throw new Error(prefix + '找不到原调用，请核对编号或加载更早的记录。')
    if (seen.has(origin)) throw new Error(prefix + '重复列出同一调用。')
    seen.add(origin)
    if (fields.length < 3 || fields.length > 4) throw new Error(prefix + '的列数有误。')
    try {
      const line = correction(entry, receipt, amount, detail)
      total += BigInt(line.actualE8) - BigInt(entry.actualE8 ?? 0)
      return line
    } catch (error) {
      if (!(error instanceof Error)) throw error
      throw new Error(prefix + '，' + error.message)
    }
  })
  if (!Number.isSafeInteger(Number(total))) throw new Error('整批差额超出精确计量范围，请分批核对。')
  return { items, deltaE8: Number(total) }
}
