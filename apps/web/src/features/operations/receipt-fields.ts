import type { WorkItem } from '@mira/domain/web'

export type OperationResult = NonNullable<WorkItem['operationResult']>
const labels: Record<string, string> = {
  warehouse: '仓库',
  sku: '商品编码',
  bin: '货位',
  stock: '可用库存',
  stockBefore: '变动前库存',
  unit: '单位',
  quantity: '数量',
  receipt: '回执号',
  orderId: '订单号',
  amount: '金额',
  outboundId: '原操作编号',
  operationStatus: '原单结果',
  status: '办理状态',
  operationId: '操作编号',
  created: '创建时间',
  updated: '更新时间',
}
const statuses: Record<string, string> = {
  done: '已完成',
  denied: '已拒绝',
  accepted: '已受理',
  pending: '待确认',
}
const labelFor = (key: string) => (Object.hasOwn(labels, key) ? labels[key] : key)
export const inputLabel = (key: string) => (labelFor(key) === key ? key : labelFor(key) + '（' + key + '）')

export function receiptFields({ fields, kind, id }: OperationResult) {
  const change = Object.hasOwn(fields, 'stockBefore')
  const amounts = ['stock', 'stockBefore', 'quantity']
  const unit =
    typeof fields.unit === 'string' && amounts.some((k) => typeof fields[k] === 'number') ? fields.unit : ''
  const items = []
  for (const [key, raw] of Object.entries(fields)) {
    if ((key === 'operationId' && raw === id) || (key === 'unit' && unit)) continue
    let label = labelFor(key)
    let value = String(raw)
    if (change && key === 'stock') label = '变动后库存'
    if (change && key === 'quantity') label = '申请数量'
    if (key === 'status' && kind === 'query') label = '查询状态'
    if (key === 'name' && fields.sku) label = '商品名称'
    if ((key === 'operationStatus' || key === 'status') && Object.hasOwn(statuses, value))
      value = statuses[value]
    if (unit && amounts.includes(key) && typeof raw === 'number') value += ' ' + unit
    if ((key === 'created' || key === 'updated') && typeof raw === 'number' && raw >= 1e12 && raw < 1e13)
      value = new Date(raw).toLocaleString('zh-CN', { hour12: false })
    items.push({ key, label, value })
  }
  return items
}

// Translate only flat, recognised arguments. Keep the exact JSON representation
// for every value so reviewers can distinguish a number from a string.
export function approvalArgs(args: Record<string, unknown>) {
  const entries = Object.entries(args)
  if (
    !entries.length ||
    !entries.every(
      ([key, value]) => Object.hasOwn(labels, key) && ['string', 'number', 'boolean'].includes(typeof value),
    )
  )
    return JSON.stringify(args, null, 2)
  return entries.map(([key, value]) => inputLabel(key) + '　' + JSON.stringify(value)).join('\n')
}
export function receiptNotice(kind: OperationResult['kind'], fields: OperationResult['fields']) {
  if (kind === 'query') return '核验仅检查生成的回答。请以业务系统返回的查询结果为准。'
  if (fields.status === 'done') return '业务操作已完成。核验仅检查生成的回答，请勿重复提交。'
  if (fields.status === 'denied') return '业务系统已拒绝本次操作。请以回执为准。'
  return '核验仅检查生成的回答。办理状态请以业务系统的回执为准。'
}
