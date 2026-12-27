import {
  isUpgradeKey,
  isUpgradeResult,
  type UpgradeBatch,
  type UpgradeHistory,
  type UpgradeKey,
  type UpgradePage,
  type UpgradeReason,
  type UpgradeRequest,
  type UpgradeResult,
  type UpgradeSuggestion,
} from '@mira/contracts/upgrades'
import { post, requestId } from '../../../utils/request/platform.ts'
import { agentEndpoints } from './api.ts'

const send = <T>(input: UpgradeRequest) => post<T>(agentEndpoints.creation + 'upgradeDrafts', input)
const invalid = () => Error('升级记录不完整，请按原编号核对进度。')
const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(v)
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const batch = (row: UpgradeBatch) => id(row?.batchId) && positive(row.count) && row.count <= 20
function suggestion(row: UpgradeSuggestion) {
  if (
    !isUpgradeKey(row?.key) ||
    typeof row.title !== 'string' ||
    !id(row.resourceId) ||
    !positive(row.from) ||
    !positive(row.to) ||
    !['compatible', 'route', 'policy', 'fields', 'definition'].includes(row.difference)
  )
    return false
  if (row.kind !== 'tool')
    return ['skill', 'soul', 'knowledge'].includes(row.kind) && row.to > row.from && !row.service
  const s = row.service
  return (
    s &&
    id(s.id) &&
    positive(s.from) &&
    positive(s.to) &&
    s.to > s.from &&
    row.to >= row.from &&
    Array.isArray(s.fields) &&
    s.fields.length &&
    s.fields.every(id) &&
    ['read', 'write'].includes(s.effect)
  )
}
export async function listUpgrades(pageToken?: string) {
  const page = await send<UpgradePage>({ step: 'list', ...(pageToken ? { pageToken } : {}) })
  if (
    !Array.isArray(page?.items) ||
    page.items.length > 20 ||
    !page.items.every(suggestion) ||
    typeof page.partial !== 'boolean' ||
    (page.partial && (page.items.length || page.next)) ||
    (page.next !== undefined && (typeof page.next !== 'string' || !page.next || page.next.length > 1024))
  )
    throw invalid()
  return page
}
export async function ignoreUpgrade(key: UpgradeKey, reason: UpgradeReason, number: string = requestId()) {
  const row = await send<{ phase: 'ignored' }>({ step: 'ignore', key, reason, requestId: number })
  if (row?.phase !== 'ignored') throw invalid()
}
export async function beginUpgrade(items: UpgradeKey[], number: string = requestId()) {
  const row = await send<UpgradeBatch>({ step: 'start', items, requestId: number })
  if (!batch(row) || row.count !== items.length) throw invalid()
  return row
}
export async function upgradeHistory(filter: { batchId?: string; requestId?: string } = {}) {
  const page = await send<{ items: UpgradeHistory[] }>({ step: 'history', ...filter })
  if (
    !Array.isArray(page?.items) ||
    page.items.length > 20 ||
    !page.items.every(
      (r) =>
        batch(r) &&
        positive(r.createdMs) &&
        Number.isSafeInteger(r.processed) &&
        r.processed >= 0 &&
        r.processed <= r.count &&
        (!filter.batchId || filter.batchId === r.batchId),
    )
  )
    throw invalid()
  return page.items
}
async function item(input: Extract<UpgradeRequest, { slot: number }>) {
  const row = await send<UpgradeResult>(input)
  if (!isUpgradeResult(row) || row.batchId !== input.batchId || row.slot !== input.slot) throw invalid()
  return row
}
export function readUpgradeResult(batchId: string, slot: number) {
  return item({ step: 'result', batchId, slot })
}
export function advanceUpgrade(batchId: string, slot: number) {
  return item({ step: 'advance', batchId, slot, requestId: 'upgrade-' + batchId + '-' + slot })
}
