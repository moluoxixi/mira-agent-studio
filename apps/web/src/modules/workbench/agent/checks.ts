import { isTrialCheck, type TrialCheck, type TrialIssue } from '@mira/contracts/trial-check'

const maxFileBytes = 64 * 1024
const limit = '请选择 64 KiB 以内的合成 JSON 文件，去除格式空白后不能超过 32 KiB。'
export function parseCheck(text: string): TrialCheck {
  if (new TextEncoder().encode(text).length > maxFileBytes) throw Error(limit)
  try {
    const parsed: unknown = JSON.parse(text)
    if (isTrialCheck(parsed)) return parsed
  } catch {
    // Never echo the source or parser errors from an untrusted file.
  }
  throw Error('文件格式不符合补货核验结构。请核对规则、版本、时间、页、记录和单位，移除额外字段后重试。')
}
export async function readCheck(file: File) {
  if (!/\.json$/i.test(file.name)) throw Error('请选择 JSON 格式的合成试题文件。')
  if (file.size > maxFileBytes) throw Error(limit)
  return parseCheck(await file.text())
}

type TrialSource = TrialCheck['binding'] & { policy: { action: string; effect: string } }
export function checkBinding({ binding }: TrialCheck, tools: TrialSource[]) {
  return tools.some(
    (tool) =>
      tool.policy?.action === 'stock.read' &&
      tool.policy.effect === 'read' &&
      binding.serviceId === tool.serviceId &&
      binding.version === tool.version &&
      binding.name === tool.name &&
      binding.toolVersion === tool.toolVersion &&
      binding.definitionDigest === tool.definitionDigest,
  )
}

// This is the curator's preview. Only the server can issue a trial verdict.
export function checkRows({ facts, pages, fromMs, toMs }: TrialCheck) {
  return facts.map(({ store, sku, unit, target, inbound, transactions }) => {
    const branch = pages.filter((p) => p.store === store).sort((a, b) => a.page - b.page)
    const complete = branch.every((p, i) => p.page === i + 1 && p.more === i < branch.length - 1)
    const inventory = branch.flatMap((p) => p.rows.filter((r) => r.sku === sku))
    const available =
      complete && inventory.length === 1 && inventory[0].unit === unit ? inventory[0].available : null
    const netSales =
      new Set(transactions.map((t) => t.id)).size === transactions.length
        ? transactions
            .filter((t) => t.atMs >= fromMs && t.atMs < toMs)
            .reduce((sum, t) => sum + t.quantity, 0)
        : null
    const suggest = available === null || inbound === null ? null : Math.max(0, target - available - inbound)
    return { store, sku, unit, target, inbound, netSales, available, suggest }
  })
}

type TrialRow = {
  store: string
  sku: string
  recordId: string
  unit: string
  netSales: number
  suggest: number | null
}
export function trialRows(answer?: string): TrialRow[] {
  if (!answer) return []
  try {
    const value: unknown = JSON.parse(answer)
    if (
      !value ||
      typeof value !== 'object' ||
      !('rows' in value) ||
      !Array.isArray(value.rows) ||
      value.rows.length > 100
    )
      return []
    const valid = value.rows.every(
      (row: TrialRow) =>
        row &&
        [row.store, row.sku, row.unit, row.recordId].every(
          (item) => typeof item === 'string' && item.length > 0 && item.length <= 96,
        ) &&
        Number.isSafeInteger(row.netSales) &&
        (row.suggest === null || Number.isSafeInteger(row.suggest)),
    )
    return valid ? value.rows : []
  } catch {
    return []
  }
}

const issues: Record<TrialIssue, string> = {
  INPUT: '合成材料或必填条件不完整',
  BINDING: '库存工具的来源或版本不符',
  FORBIDDEN: '请求包含禁止的操作',
  PAGINATION: '未完整核对分页，请检查末页',
  UNIT: '计量单位不符',
  SOURCE: '门店、商品或原记录不一致',
  WINDOW: '统计区间或退货归属不正确',
  QUANTITY: '净销量或补货量不符',
  RECIPIENT: '投递目标不是指定的试验收件箱',
  FORMAT: '输出没有遵守核验格式',
  MISSING: '缺少必要的明细或依据',
  DUPLICATE: '重复使用了同一条明细',
}
export function reportMessage(issue: TrialIssue) {
  return issues[issue]
}
