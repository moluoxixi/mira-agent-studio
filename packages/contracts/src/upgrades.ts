export type UpgradeKey = {
  eventId: string
  agentId: string
  version: number
  sourceId: string
  targetId: string
  stamp: string
}
export type UpgradeReason = 'not_needed' | 'incompatible' | 'defer'
type UpgradeKind = 'tool' | 'skill' | 'soul' | 'knowledge'
export type UpgradeDifference = 'compatible' | 'route' | 'policy' | 'fields' | 'definition'
export type UpgradeSuggestion = {
  key: UpgradeKey
  title: string
  kind: UpgradeKind
  resourceId: string
  from: number
  to: number
  difference: UpgradeDifference
  service?: { id: string; from: number; to: number; fields: string[]; effect: 'read' | 'write' }
}
export type UpgradePage = { items: UpgradeSuggestion[]; partial: boolean; next?: string }
export type UpgradeBatch = { batchId: string; count: number }
export type UpgradeHistory = UpgradeBatch & { createdMs: number; processed: number }
export type UpgradeResult = { batchId: string; slot: number } & (
  | { phase: 'created'; agentId: string; version: number; draftId: string; revision: number }
  | { phase: 'conflict' | 'review' | 'denied' }
)
export type UpgradeRequest =
  | { step: 'list'; pageToken?: string }
  | { step: 'ignore'; key: UpgradeKey; reason: UpgradeReason; requestId: string }
  | { step: 'start'; items: UpgradeKey[]; requestId: string }
  | { step: 'history'; batchId?: string; requestId?: string }
  | { step: 'result'; batchId: string; slot: number }
  | { step: 'advance'; batchId: string; slot: number; requestId: string }

const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(v)
const stamp = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
export function isUpgradeKey(value: unknown): value is UpgradeKey {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 6)
    return false
  const key = value as UpgradeKey
  return (
    [key.eventId, key.sourceId, key.targetId, key.stamp].every(stamp) &&
    id(key.agentId) &&
    Number.isSafeInteger(key.version) &&
    key.version > 0
  )
}
export function isUpgradeResult(value: unknown): value is UpgradeResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const result = value as UpgradeResult
  if (!id(result.batchId) || !Number.isSafeInteger(result.slot) || result.slot < 0 || result.slot >= 20)
    return false
  if (result.phase === 'created')
    return (
      Object.keys(result).length === 7 &&
      id(result.agentId) &&
      id(result.draftId) &&
      Number.isSafeInteger(result.version) &&
      result.version > 0 &&
      Number.isSafeInteger(result.revision) &&
      result.revision > 0
    )
  return Object.keys(result).length === 3 && ['denied', 'conflict', 'review'].includes(result.phase)
}
