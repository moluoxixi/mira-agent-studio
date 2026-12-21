import type { RowRange, DataVerification } from '@mira/contracts/verification'
export type {
  Metric,
  StateField,
  Field,
  Measure,
  CheckedRow,
  RowRange,
  TableVerification,
  FactCheck,
  DataVerification,
} from '@mira/contracts/verification'
import type { Verification } from '@mira/contracts/quality'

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
