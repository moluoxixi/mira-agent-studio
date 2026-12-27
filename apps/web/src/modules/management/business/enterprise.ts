import {
  bindingKey,
  builtin,
  isRegisteredKey,
  isToolBinding,
  type ToolBinding,
} from '@mira/contracts/tool-binding'
import { isJob, type JobSummary } from '@mira/contracts/platform'

export function businessSummaryLabel(tool: unknown) {
  if (isRegisteredKey(tool)) return '企业工具'
  return typeof tool === 'string' && Object.hasOwn(toolLabels, tool) ? toolLabels[tool] : ''
}

export function isListedJob(job: JobSummary) {
  return (
    isJob(job) &&
    !Object.hasOwn(job, 'registration') &&
    (job.tool === undefined || !!businessSummaryLabel(job.tool))
  )
}

export function validJobRegistration(job: { tool?: string; registration?: unknown; cancelReadyRead?: true }) {
  const binding = job.registration
  if (!isRegisteredKey(job.tool))
    return binding === undefined && (!job.tool || Object.hasOwn(toolLabels, job.tool))
  return (
    isToolBinding(binding) &&
    !builtin(binding) &&
    bindingKey(binding) === job.tool &&
    (!job.cancelReadyRead || binding.policy.action === 'stock.read')
  )
}

export function businessLabel(tool: string, registration?: ToolBinding) {
  if (!validJobRegistration({ tool, registration })) return ''
  if (!registration) return businessSummaryLabel(tool)
  const effect = registration.policy.effect === 'write' ? '出库申请' : '查询'
  return effect + ' · ' + registration.name + ' · ' + registration.serviceId + ' v' + registration.version
}

export function boundArgs(binding: ToolBinding, values: Record<string, string>) {
  const entries = binding.parameters.map((p) => [p.name, values[p.name]] as const)
  if (
    entries.some(
      ([name, value], i) =>
        !binding.parameters[i].choices.includes(value) ||
        (name === 'quantity' && binding.policy.action === 'stock.submit' && !/^[1-9][0-9]*$/.test(value)),
    )
  )
    return null
  return Object.fromEntries(
    entries.map(([key, value]) => [
      key,
      key === 'quantity' && binding.policy.action === 'stock.submit' ? Number(value) : value,
    ]),
  )
}
export const toolLabels: Record<string, string> = {
  purchase_fulfillment: '采购与发货',
  stock_lookup: '查询库存',
  stock_availability: '查询可用量',
  get_outbound: '查询出库回执',
  submit_outbound: '申请出库',
  cancel_outbound: '撤销出库申请',
}
export const fieldLabels: Record<string, string> = {
  step: '办理步骤',
  reference: '采购单号',
  destination: '收货点',
  sku: '商品编码',
  name: '商品名称',
  warehouse: '仓库',
  unit: '单位',
  bin: '货位',
  available: '可用量',
  quantity: '出库数量',
  before: '出库前库存',
  after: '出库后库存',
  receipt: '回执号',
  operationId: '业务号',
  revision: '业务版本',
  intentRevision: '确认版本',
  original: '原业务号',
  application: '申请来源',
  status: '业务状态',
  updated: '更新时间',
}
export const businessStates: Record<string, string> = {
  not_delivered: '企业确认未受理',
  not_authorized: '授权未通过，未提交',
  unknown: '结果待核对',
  approved: '已批准，待执行',
  pending: '等待审批',
  done: '已执行',
  rejected: '未通过',
  cancelled: '已撤销',
  denied: '已拒绝',
}
const statuses: Record<
  string,
  { label: string; next: 'check' | 'confirm' | 'dispatch' | 'continue' | 'end'; hint: string }
> = {
  confirmation: {
    label: '待确认',
    next: 'confirm',
    hint: '请核对商品和数量。确认后本次申请将锁定这些内容。',
  },
  ready: { label: '待发送', next: 'dispatch', hint: '本次内容已锁定。提交后可能还需前往企业系统授权。' },
  sending: { label: '提交中', next: 'check', hint: '请稍后查询本单，避免重复提交。' },
  interaction_required: {
    label: '等待本人授权',
    next: 'continue',
    hint: '在企业页面完成授权后回到这里，选择继续办理。授权本身不会提交申请。',
  },
  enterprise_pending: {
    label: '企业处理中',
    next: 'check',
    hint: '企业已受理。请按原业务号查询审批或执行结果。',
  },
  unknown: { label: '结果待核对', next: 'check', hint: '暂未收到完整回执。请查询原单，避免重复办理。' },
  succeeded: { label: '已完成', next: 'end', hint: '业务已完成。回执以企业记录为准。' },
  rejected: { label: '未通过', next: 'end', hint: '企业未批准本次申请。' },
  cancelled: { label: '已取消', next: 'end', hint: '本次申请已取消。' },
  failed: { label: '办理失败', next: 'end', hint: '请核对企业回执和当前授权。' },
}
export function receiptState(state: string) {
  return Object.hasOwn(statuses, state) ? statuses[state] : statuses.unknown
}
export function authorizationLink(value?: string) {
  if (!value) return ''
  try {
    const u = new URL(value)
    if (
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !/^\/gateway\/v1\/interactions\/[A-Za-z0-9_-]{1,180}\/start$/.test(u.pathname)
    )
      return ''
    return u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))
      ? u.href
      : ''
  } catch {
    return ''
  }
}
export function stockArgs(tool: string, code: string, quantity: number, business: string) {
  const sku = code.trim().toUpperCase(),
    operationId = business.trim()
  if (tool === 'get_outbound' || tool === 'cancel_outbound') {
    if (!/^[A-Za-z0-9_-]{1,96}$/.test(operationId)) return null
    return tool === 'get_outbound' ? { operationId } : { original: operationId }
  }
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(sku)) return null
  if (tool === 'stock_lookup' || tool === 'stock_availability') return { sku }
  if (tool === 'submit_outbound' && Number.isInteger(quantity) && quantity > 0 && quantity <= 20)
    return { sku, quantity }
  return null
}
export const purchaseLabels: Record<string, string> = { purchase: '采购', reserve: '预留', ship: '发货' }
export function purchaseArgs(
  step: string | undefined,
  code: string,
  quantity: number,
  reference: string,
  destination: string,
) {
  if (step === 'reserve' || step === 'ship') return {}
  if (step !== 'purchase' || ![reference, destination].every((v) => /^[A-Za-z0-9_-]{1,96}$/.test(v.trim())))
    return null
  const product = stockArgs('submit_outbound', code, quantity, '')
  return product ? { ...product, reference: reference.trim(), destination: destination.trim() } : null
}
export function preparation(tool: string, step?: string) {
  const number = '，限 1 至 96 位字母、数字、下划线或连字符'
  const sku = '请填写 2 至 32 位商品编码，以字母或数字开头，可含下划线和连字符'
  switch (tool) {
    case 'purchase_fulfillment':
      if (step === 'reserve' || step === 'ship')
        return {
          hint: '沿用已确认的采购单号、商品、数量和收货点。核对后单独确认本次' + purchaseLabels[step] + '。',
          label: '核对' + purchaseLabels[step] + '内容',
          why: '请先核对上一步的企业回执',
        }
      return {
        hint: '采购、预留、发货分三步确认。首步锁定采购单号、商品、数量和收货点，后续沿用原单。',
        label: '核对采购内容',
        why: sku + '，数量需为 1 至 20 的整数。请填写采购单号和收货点' + number,
      }
    case 'cancel_outbound':
      return {
        hint: '请填写尚未审批的原出库单号。撤单需要单独确认，提交后会获得独立的撤单业务号。',
        why: '请填写要撤销的原出库单号' + number,
        label: '生成撤单申请',
      }
    case 'get_outbound':
      return {
        hint: '请填写原业务号。查询只读取这张出库单的企业回执。',
        why: '请填写要查询的原业务号' + number,
        label: '核对查询条件',
      }
    case 'submit_outbound':
      return {
        hint: '请核对商品编码和出库数量。生成申请后内容将锁定，出库需要单独确认。',
        why: sku + '。出库数量应为 1 到 20 之间的整数',
        label: '生成出库申请',
      }
    default:
      return {
        hint: '请填写商品编码。查询只读取当前门店有权查看的库存信息。',
        why: sku,
        label: '核对查询条件',
      }
  }
}
export function stockFields(input: Record<string, unknown> = {}, purchase = false): string[][] {
  const rows: string[][] = []
  for (const [key, label] of Object.entries(fieldLabels)) {
    const value = input[key]
    if (typeof value !== 'string' && typeof value !== 'number') continue
    rows.push([
      purchase && key === 'quantity' ? '采购数量' : label,
      key === 'status' ? (businessStates[value] ?? '待核对') : String(value),
    ])
  }
  return rows
}
