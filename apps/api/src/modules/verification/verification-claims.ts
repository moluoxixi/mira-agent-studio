import type { Field, Metric } from '@mira/contracts/verification'
import {
  clean,
  column,
  displayMeasure,
  metric,
  parseMeasure,
  statusValue,
  units,
} from './verification-fields.ts'

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function containsId(text: string, id: string) {
  return new RegExp('(?:^|[^a-z0-9_-])' + literal(id) + '(?![a-z0-9_-])', 'i').test(text)
}
export function mentionedIds(text: string) {
  return [...text.matchAll(/(?:^|[^a-z0-9_-])([a-z][a-z0-9_-]*\d[a-z0-9_-]*)(?![a-z0-9_-])/gi)].map(
    (m) => m[1],
  )
}
export function normalAnswer(text: string) {
  const normalized = clean(text)
    .replace(/[*`]/g, '')
    .replace(/[^\S\n\t]+/g, ' ')
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, '')
    .replace(/−/g, '-')
  const lines: string[] = []
  let headers: string[] = []
  for (const line of normalized.split('\n')) {
    if (!/[|\t]/.test(line)) {
      headers = []
      lines.push(line)
      continue
    }
    const cells = line
      .replace(/^\s*\||\|\s*$/g, '')
      .split(/[|\t]/)
      .map((v) => v.trim())
    if (cells.every((s) => /^:?-+:?$/.test(s))) continue
    if (cells.some((c) => column(c)) && !cells.some((c) => /\d/.test(c))) {
      headers = cells
      continue
    }
    lines.push(
      cells
        .map((c, i) => {
          const name = headers[i]
          if (!name) return c
          if (/^\d+$/.test(c) && /^(?:数据行号?|数据序号|序号|行号|原表行号?|来源行号?)$/.test(name))
            return '第 ' + c + (/序号/.test(name) ? ' 条' : ' 行')
          const header = column(name)
          if (header && metric(header.field)) {
            const value = parseMeasure(header, c)
            if (value) return header.field + ' ' + displayMeasure(value)
          }
          return name + ' ' + c
        })
        .join(','),
    )
  }
  return lines.join('\n')
}

const numberLabels: Record<Metric, string> = {
  库存: '(?:库存(?:量|数(?:量)?)?|存量|余量|结余)',
  数量: '(?:数量|件数)',
  金额: '(?<!退款)(?:金额|总额|总价|实付|应付)',
  退款: '(?:退款(?:金额|额|总额)?|已退金额|退回金额)',
}
const scalar =
  '(?:人民币|¥)?\\s*([负+-]?\\d+(?:\\.\\d+)?)\\s*(元|人民币|万|亿|美金|美元|欧元|港元|' + units + ')?'
const connector = '\\s*(?:合计|汇总|总计|一共|为|是|有|共|[:=])?\\s*(?:为|是|[:=])?\\s*'
const labels: Record<'订单号' | '编号' | '凭证号', RegExp> = {
  订单号: /(?:订单(?:号|编号|id)?|单号)\s*(?:[:=#为是])?\s*([a-z0-9][a-z0-9_./-]*)/gi,
  凭证号: /(?:凭证号?|回执号?|流水号)\s*(?:[:=#为是])?\s*([a-z0-9][a-z0-9_./-]*)/gi,
  编号: /(?<!订单|回执|凭证)(?:编号|商品编码|货号|商品id|sku)\s*(?:[:=#为是])?\s*([a-z0-9][a-z0-9_./-]*)/gi,
}
const states: Record<'付款状态' | '办理结果' | '退款状态', RegExp> = {
  付款状态:
    /部分付款|部分支付|尚未付款|尚未支付|未付款|未支付|已付款|已支付|支付成功|付款成功|已付清|已结清|已到账|未到账|已收款|待付款|待支付|支付中|付款中|付款失败|支付失败|未付|已付|已取消|\bunpaid\b|\bpaid\b/gi,
  退款状态: /未退款|已退款|退款成功|部分退款|待退款|退款中|已退回|\brefunded\b/gi,
  办理结果:
    /已受理|已提交|受理中|已办成|已办结|已完成|办理成功|操作成功|已成功办理|已拒绝|业务拒绝|办理失败|\b(?:accepted|pending|completed|done|denied)\b/gi,
}
const hedge =
  /(?:并非|不是|并不表示|不代表|不等于|不能(?:宣称|确认|视为|当作|说成|说明)?|尚未|未能|是否|可能|不确定|无法(?:核实|确认|确定|判断|证明)|待确认|未确认|不能证明|并未|不能认为)(?:已经|已)?\s*$/
function asserted(text: string, m: RegExpExecArray) {
  return (
    !hedge.test(text.slice(Math.max(0, m.index - 14), m.index)) &&
    !/^(?:[?？]|与否)/.test(text.slice(m.index + m[0].length))
  )
}

export function stateClaims(text: string, field: keyof typeof states) {
  const claims: string[] = []
  for (const m of text.matchAll(states[field])) {
    if (
      m[0] === '已完成' &&
      /^(?:了|本次|全部|全表|逐行|对|原始数据|库存|所有|\s)*(?:检查|扫描|核对|核验|复核|分析|统计|计算|查找|查询)/.test(
        text.slice(m.index + m[0].length),
      )
    )
      continue
    if (!asserted(text, m)) continue
    const label = m[0]
      .replace(/已办结|操作成功|已成功办理/, '已办成')
      .replace('受理中', '已受理')
      .replace('办理失败', '失败')
    const value = statusValue(field, label)
    if (value) claims.push(value)
  }
  return claims
}

export function measureClaims(text: string, field: Metric, loose = true) {
  const claims: string[] = []
  const labelled = new RegExp(numberLabels[field] + connector + scalar, 'gi')
  for (const m of text.matchAll(labelled)) {
    if (field === '数量' && text.slice(0, m.index).endsWith('库存')) continue
    const value = parseMeasure({ field }, m[1] + (m[2] || ''))
    claims.push(value ? displayMeasure(value) : '格式不明')
  }
  if (!claims.length && loose && field !== '退款') {
    for (const part of text.split(/[,。;\n]/)) {
      if (/退款|退回|已退/.test(part)) continue
      if (field === '金额' && !/元|¥/.test(part)) continue
      if (field !== '金额' && /元|¥/.test(part)) continue
      for (const m of part.matchAll(new RegExp('(?<![a-z0-9_./-])' + scalar, 'ig'))) {
        if (!m[2] && !m[1].startsWith('-') && !(field === '金额' && m[0].includes('¥'))) continue
        const value = parseMeasure({ field }, m[1] + (m[2] || ''))
        if (value) claims.push(displayMeasure(value))
      }
    }
  }
  return claims
}

export function claimsFor(text: string, field: Field, expected?: string) {
  if (metric(field)) return measureClaims(text, field, !!expected)
  if (field === '订单号' || field === '编号' || field === '凭证号') {
    const claims = [...text.matchAll(labels[field])].map((m) => m[1].replace(/\.$/, ''))
    if (expected && containsId(text, expected)) claims.push(expected)
    return claims
  }
  return stateClaims(text, field)
}

// Check a number and its unit as one value. Omitting a required unit cannot
// establish that the number in a different unit is correct.
export function compare(expected: string, claims: string[]) {
  if (!claims.length) return 'unknown'
  let missing = false
  for (const claim of claims) {
    if (claim === expected) continue
    if (
      claim === '格式不明' ||
      (/^-?\d+(?:\.\d+)?$/.test(claim) && expected.replace(/[a-z\p{Script=Han}]+$/iu, '') === claim)
    )
      missing = true
    else return 'wrong'
  }
  return missing ? 'unknown' : 'verified'
}
export const claimsSuccess = (text: string) =>
  stateClaims(text, '办理结果').includes('已办成') ||
  [
    ...text.matchAll(
      /(?:退款|付款|支付|采购|转账|转款|报销)(?:已)?成功|已(?:成功)?(?:到账|支付|付款|退款|办妥)|(?:^|[\s,。])(?:操作|办理)?成功[。!,\n]?$/g,
    ),
  ].some((m) => asserted(text, m))
