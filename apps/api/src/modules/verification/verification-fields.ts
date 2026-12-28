import type { Field, Measure, Metric } from '@mira/contracts/verification'

export type Column = { field: Field | '单位' | '币种'; unit?: string; cents?: boolean }

const headings: [Column['field'], RegExp][] = [
  ['订单号', /^(?:(?:采购|销售)?订单(?:号|编号|编码|id)|单号|单据号|order(?:number|id|no|code))$/],
  [
    '凭证号',
    /^(?:凭证(?:号|编号|号码|id)|回执(?:号|编号|id)?|交易流水号|流水号|receipt(?:number|id|no)?|voucher(?:number|id|no)|transactionid)$/,
  ],
  [
    '编号',
    /^(?:(?:货品|商品|产品|物料|货物|库存|物品|货|品|sku)?(?:id|编号|编码|代码|货号|条码)|货号|sku|sku(?:id|code)|(?:product|item|goods|material)?(?:id|code)|条形码)$/,
  ],
  [
    '库存',
    /^(?:(?:当前|账面|剩余|实际|可用|结余|期末|现有|即时)?库存(?:数|数量|量|余额)?|余量|stock(?:qty|quantity|onhand)?|inventory(?:qty|quantity)?|onhand)$/,
  ],
  ['数量', /^(?:(?:购买|商品|销售|订单|采购|退货|出库|入库|实发|发货)?数量|件数|数目|qty|quantity|count)$/],
  [
    '金额',
    /^(?:(?:订单|交易|应付|支付|实付|销售|付款|合计|总|含税|应收|实收|原始)?金额|订单总额|价税合计|总额|应付|实付|总价|(?:order|total|paid|payment)?amount(?:cents)?|total|totalprice)$/,
  ],
  ['退款', /^(?:退款(?:金额|额|总额|合计)?|已退金额|退回金额|refund(?:ed)?(?:amount)?(?:cents)?)$/],
  [
    '付款状态',
    /^(?:(?:支付|付款|订单|收款|交易)?状态|是否(?:已)?(?:付款|支付)|付款|支付|paid|ispaid|(?:pay|payment|order)?status|paymentstate)$/,
  ],
  ['退款状态', /^(?:退款状态|是否退款|refundstatus)$/],
  [
    '办理结果',
    /^(?:办理(?:状态|结果)|回执状态|操作(?:状态|结果)|业务结果|outcome|resultstatus|operationstatus)$/,
  ],
  ['单位', /^(?:计量单位|库存单位|数量单位|单位|unit)$/],
  ['币种', /^(?:货币|币别|币种|currency)$/],
]

export const clean = (s: string) => s.normalize('NFKC').trim()
export const metric = (f: Column['field']): f is Metric =>
  f === '库存' || f === '数量' || f === '金额' || f === '退款'
export const money = (f: Metric) => f === '金额' || f === '退款'
export const identifiers: Field[] = ['订单号', '编号', '凭证号']
export const units =
  '盒|件|箱|个|支|瓶|袋|台|包|套|张|盘|卷|组|吨|千克|公斤|克|米|升|份|本|双|条|桶|只|根|辆|片|kg|g|ml|L|pcs?'
const unitPattern = new RegExp('^(?:' + units + ')$', 'i')
const unitSuffix = new RegExp('(?:\\(([^()]{1,8})\\)|/(' + units + '|元|分|人民币|CNY))$', 'i')
export function column(name: string): Column | undefined {
  const label = clean(name)
    .replace(/[\s_\-]/g, '')
    .toLowerCase()
  const suffix = label.match(unitSuffix)
  const key = suffix ? label.slice(0, -suffix[0].length) : label
  const field = headings.find(([, re]) => re.test(key))?.[0]
  if (!field) return
  const unit = (suffix?.[1] || suffix?.[2])?.replace(/^单位:/, '')
  return { field, unit, cents: key.endsWith('cents') || unit === '分' }
}

// Never carry an arbitrary description, API key or bearer token in a finding.
export function identifier(value: string) {
  const s = clean(value)
  if (/^(?:sk-|bearer|token|password|api[_-]?key|secret|eyJ)/i.test(s)) return
  if (!/^[\p{Script=Han}A-Za-z0-9][\p{Script=Han}A-Za-z0-9_./-]{0,47}$/u.test(s) || s.includes('..')) return
  return s
}

export function statusValue(field: Field, value: string): string | undefined {
  // Only remove separators inside textual enum names. A signed or malformed
  // numeric status must never be normalised to the boolean value "1".
  const s = clean(value)
    .toLowerCase()
    .replace(/(?<=[a-z])[\s_-]+(?=[a-z])/g, '')
  if (field === '付款状态') {
    if (/^(?:已付款|已付|已支付|支付成功|付款成功|已付清|已结清|已到账|已收款|paid|true|是|1)$/.test(s))
      return '已付款'
    if (
      /^(?:未付款|未付|尚未付款|未支付|尚未支付|待支付|待付款|未到账|unpaid|notpaid|pendingpayment|false|否|0)$/.test(
        s,
      )
    )
      return '未付款'
    if (/^(?:部分支付|部分付款|部分已付|partiallypaid)$/.test(s)) return '部分付款'
    if (/^(?:支付中|付款中|paying)$/.test(s)) return '付款中'
    if (/^(?:付款失败|支付失败|paymentfailed)$/.test(s)) return '付款失败'
    if (/^(?:已取消|cancelled|canceled)$/.test(s)) return '已取消'
  }
  if (field === '退款状态') {
    if (/^(?:退款成功|已退款|已退回|已退|refunded|true|是|1)$/.test(s)) return '已退款'
    if (/^(?:未退款|未退|未退回|notrefunded|false|否|0)$/.test(s)) return '未退款'
    if (/^(?:退款中|待退款|refunding|pending)$/.test(s)) return '退款中'
    if (/^(?:部分退款|partiallyrefunded)$/.test(s)) return '部分退款'
  }
  if (field === '办理结果') {
    if (/^(?:完成|已办成|已完成|办理成功|成功|done|completed|success)$/.test(s)) return '已办成'
    if (/^(?:已受理|受理|已提交|待确认|处理中|accepted|processing|pending)$/.test(s)) return '已受理'
    if (/^(?:已拒绝|业务拒绝|拒绝|失败|denied|rejected|failed)$/.test(s)) return '已拒绝'
  }
  return undefined
}

export function effectiveColumn(col: Column, value: string): Column {
  if (col.field === '付款状态' && !statusValue('付款状态', value)) {
    if (statusValue('办理结果', value)) return { field: '办理结果' }
    if (statusValue('退款状态', value)) return { field: '退款状态' }
  }
  if (col.field === '退款' && /退款/.test(value) && statusValue('退款状态', value))
    return { field: '退款状态' }
  return col
}

// Six decimal places for units, two for yuan. Use integers throughout,
// including after a resume from the JSON-serialised decimal strings.
const scale = 1_000_000n
function fixed(s: string) {
  const [whole, fraction = ''] = s.replace(/^[+-]/, '').split('.')
  return (s.startsWith('-') ? -1n : 1n) * (BigInt(whole) * scale + BigInt(fraction.padEnd(6, '0')))
}
function decimal(n: bigint) {
  const abs = n < 0n ? -n : n
  const fraction = String(abs % scale)
    .padStart(6, '0')
    .replace(/0+$/, '')
  return (n < 0n ? '-' : '') + String(abs / scale) + (fraction ? '.' + fraction : '')
}
export function add(totals: Measure[], next: Measure) {
  const sum = totals.find((m) => m.field === next.field && m.unit === next.unit)
  if (sum) sum.value = decimal(fixed(sum.value) + fixed(next.value))
  else totals.push({ ...next })
}
export function exceeds(value: string, limit: string) {
  return fixed(value.replace(/元$/, '')) > fixed(limit.replace(/元$/, ''))
}
export function parseMeasure(col: Column, raw: string, rowUnit = ''): Measure | undefined {
  const field = col.field
  if (!metric(field)) return
  let s = clean(raw).replace(/^[−–负]/, '-')
  if (s.length > 64) return
  if (money(field)) s = s.replace(/^(?:人民币|¥|CNY)\s*/i, '')
  const m = /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([a-z\p{Script=Han}]+)?$/iu.exec(s)
  if (!m) return
  const value = m[1].replaceAll(',', '')
  const precision = value.split('.')[1]?.length || 0
  if (value.length > 25 || precision > (money(field) ? (col.cents ? 0 : 2) : 6)) return
  const labels = [col.unit, clean(rowUnit), m[2]].filter((u): u is string => !!u)
  let unit = labels[0] || ''
  if (money(field)) {
    if (labels.some((u) => !/^(?:人民币|元|人民币元|CNY|RMB|¥)$/i.test(u) && !(col.cents && u === '分')))
      return
    if (col.cents && m[2] && m[2] !== '分') return
    unit = '元'
  } else if (labels.some((u) => !unitPattern.test(u) || u.toLowerCase() !== unit.toLowerCase())) return
  return { field, unit, value: decimal(fixed(value) / (col.cents ? 100n : 1n)) }
}
export const displayMeasure = (m: Measure) => m.value + m.unit
export const neededFields = (q: string): Field[] => {
  const fields: Field[] = []
  const withoutRefund = q.replace(/退款(?:金额|状态|总额|额)?/g, '')
  if (/库存|存量|余量/.test(q)) fields.push('库存')
  if (/数量|件数/.test(q) && !/库存数量/.test(q)) fields.push('数量')
  if (/金额|总额|总价|多少钱|应付|实付/.test(withoutRefund)) fields.push('金额')
  if (
    /退款(?:金额|总额|额|多少)|退了多少|退款(?!状态|中|成功|进度)/.test(q) &&
    !/是否退款|退了没|已退款|(?:办理|申请|提交|发起|执行)退款(?!金额|额|多少)/.test(q)
  )
    fields.push('退款')
  if (/付款|支付|付清|付过|到账|订单.{0,20}状态/.test(q)) fields.push('付款状态')
  if (/退款状态|是否退款|已退款|退款进度/.test(q)) fields.push('退款状态')
  if (/订单号|订单编号/.test(q)) fields.push('订单号')
  if (/凭证号|回执号|流水号/.test(q)) fields.push('凭证号')
  return fields
}
