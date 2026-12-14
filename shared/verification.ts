import type { Verification } from './quality.ts'

// Only the owner-visible job carries these fields. Runs and quality statistics
// receive verificationSummary(), never the underlying rows or document values.
export type Metric = '库存' | '数量' | '金额' | '退款'
export type StateField = '付款状态' | '退款状态' | '办理结果'
export type Field = Metric | '订单号' | '编号' | '凭证号' | StateField
export type Measure = { field: Metric; value: string; unit: string }
export type CheckedRow = {
  row: number
  line: number
  values: Partial<Record<Field, string>>
  issues: string[]
}
export type RowRange = {
  from: number
  to: number
  state: 'checked' | 'failed' | 'pending'
  reason?: string
  retryable?: boolean
}
export type TableVerification = {
  source: string
  dataAt: number
  asOf?: number
  mode: 'all' | 'lookup'
  target?: string
  // total is the number of source data rows. A lookup only checks exact matches.
  total: number
  checked: number
  failed: number
  pending: number
  ranges: RowRange[]
  totals: Measure[]
  states: { field: StateField; value: string; count: number }[]
  // In a scan keep exceptions only, in an exact lookup keep the matching records.
  rows: CheckedRow[]
  problem?: string
}
export type FactCheck = {
  field: string
  status: Verification['status']
  source: string
  reason: string
  expected?: string
  reported?: string
}
export type DataVerification = Verification & {
  scope: 'all' | 'lookup' | 'document' | 'receipt' | 'unavailable'
  dataAt: number
  tables: TableVerification[]
  checks: FactCheck[]
  next: string
  canContinue: boolean
  canCorrect: boolean
  // Bind resumptions to the exact immutable job inputs. Never accept client data.
  snapshot: string
  safeAnswer?: string
  corrected?: boolean
}

export const verdictLabel: Record<Verification['status'], string> = {
  verified: '已核验',
  wrong: '发现错误',
  unknown: '无法核验',
}
export function rangeLabel(r: Pick<RowRange, 'from' | 'to'>) {
  return r.from === r.to ? String(r.from) : r.from + '–' + r.to
}

export function verificationSummary(
  data?: DataVerification,
  policy?: Verification,
): Verification | undefined {
  if (!data) return policy
  const status = [data.status, policy?.status]
  return {
    status: status.includes('wrong') ? 'wrong' : status.includes('unknown') ? 'unknown' : 'verified',
    at: Math.max(data.at, policy?.at || 0),
    details: [
      '原始数据 · ' + verdictLabel[data.status],
      ...(policy ? ['制度依据 · ' + verdictLabel[policy.status]] : []),
    ],
  }
}
