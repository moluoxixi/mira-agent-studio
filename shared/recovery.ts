export type StorageMode = 'sqlite' | 'central'
export type RecoveryPlan = {
  enabled: boolean
  intervalMinutes: number
  lossMinutes: number
  recoveryMinutes: number
  keepDays: number
  concurrency: number
  requests: number
  throughput: number
  successPercent: number
  queueMs: number
  responseMs: number
}
export function defaultPlan(mode: StorageMode): RecoveryPlan {
  const central = mode === 'central'
  return {
    enabled: false,
    intervalMinutes: central ? 60 : 1440,
    lossMinutes: central ? 120 : 1500,
    recoveryMinutes: central ? 30 : 60,
    keepDays: central ? 14 : 7,
    concurrency: 4,
    requests: 16,
    throughput: 2,
    successPercent: 99,
    queueMs: 1500,
    responseMs: 3000,
  }
}
export const planFields = {
  intervalMinutes: ['备份间隔（分钟）', 5, 10080],
  lossMinutes: ['容许丢失时长（分钟）', 5, 43200],
  recoveryMinutes: ['恢复时限（分钟）', 1, 10080],
  keepDays: ['快照保留（天）', 1, 365],
  concurrency: ['并发请求', 1, 32],
  requests: ['请求总数', 1, 200],
  throughput: ['最低吞吐（次/秒）', 1, 10000],
  successPercent: ['最低成功率（%）', 1, 100],
  queueMs: ['排队上限 P95（毫秒）', 1, 120000],
  responseMs: ['响应上限 P95（毫秒）', 1, 240000],
} as const
export type PlanField = keyof typeof planFields
export function invalidPlan(p: RecoveryPlan) {
  if (!p || typeof p.enabled !== 'boolean') return '请确认自动备份开关'
  for (const key of Object.keys(planFields) as PlanField[]) {
    const [label, min, max] = planFields[key]
    if (!Number.isInteger(p[key]) || p[key] < min || p[key] > max)
      return label + ' 需为 ' + min + ' 到 ' + max + ' 的整数'
  }
  if (p.intervalMinutes > p.lossMinutes) return '请缩短备份间隔，不能超过容许丢失时长'
  if (p.keepDays * 1440 <= p.intervalMinutes) return '保留时长需大于备份间隔，请延长保留天数'
  if (p.requests < p.concurrency) return '请求总数不能小于并发请求数，请增加请求总数'
  return ''
}
export const recoveryLabels = {
  policy: '更新计划',
  backup: '备份',
  cleanup: '到期清理',
  preflight: '升级预检',
  drill: '恢复演练',
  capacity: '容量验证',
  faults: '故障演练',
  handover: '管理员交接',
} as const
export type EventKind = keyof typeof recoveryLabels
export type RecoveryCheck = { label: string; ok: boolean; detail: string }
export type CapacityResult = {
  requested: number
  concurrency: number
  peak: number
  completed: number
  failed: number
  durationMs: number
  throughput: number
  successPercent: number
  failurePercent: number
  queueMs: number
  responseMs: number
}
export type RecoveryEvent = {
  id: string
  at: number
  kind: EventKind
  ok: boolean
  message: string
  trigger?: 'manual' | 'auto'
  checks?: RecoveryCheck[]
  snapshotAt?: number
  expires?: number
  recoveryMs?: number
  lossMs?: number
  skipped?: number
  capacity?: CapacityResult
}
export type RecoveryBoard = {
  plan: RecoveryPlan
  revision: number
  mode: StorageMode
  nextAt?: number
  lastAt?: number
  copies: number
  oldestExpiry?: number
  alerts: string[]
  events: RecoveryEvent[]
  latest: Partial<Record<EventKind, RecoveryEvent>>
  managed: boolean
  bound: boolean
  handover?: { name: string; until: number }
}
export type HandoverNotice = { id: string; until: number; fresh: boolean }
