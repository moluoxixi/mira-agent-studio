import type { ResourceCommand } from '@mira/contracts/operations'
import {
  isCapabilityPage,
  isSearchQuery,
  type SearchQuery,
  isCapabilityRef,
  isCapabilityDescription,
  type CapabilityRef,
  type CapabilityDescription,
} from '@mira/contracts/capabilities'
import {
  isTermInput,
  isTermPage,
  isReviewInput,
  isReviewQueue,
  isReviewPage,
  type ReviewFilter,
  isDescriptionReview,
  isRepairInput,
  isCatalogHealth,
  type TermChange,
  type ReviewChange,
  type RepairInput,
} from '@mira/contracts/catalog-maintenance'
import { PlatformError, post } from '../../../utils/request/platform.ts'
import { catalogApi, assetApi } from './api.ts'
import {
  readAssetList,
  readOffer,
  receiptVersion,
  type Offer,
  type Kind,
  type Asset,
  type Compare,
} from './assets.ts'

export async function searchCapabilities(input: SearchQuery) {
  if (!isSearchQuery(input)) throw Error('请填写 1 至 200 字检索内容，或重新开始检索')
  const result = await post(catalogApi.search, input)
  if (!isCapabilityPage(result, input)) throw Error('检索结果与当前范围不一致，请重新搜索')
  return result
}
export async function describeCapability(ref: CapabilityRef) {
  if (!isCapabilityRef(ref)) throw Error('请先选择可核对的资源版本')
  const target = { ...ref }
  const result = await post(catalogApi.describe, target)
  if (!isCapabilityDescription(result, target)) throw Error('能力摘要与所选版本不一致，请刷新后重新核对')
  return result
}
export async function listTerms(pageToken?: string) {
  const input = { action: 'list', pageSize: 20, ...(pageToken ? { pageToken } : {}) }
  if (!isTermInput(input)) throw Error('词表页码已失效，请刷新词表')
  const page = await post(catalogApi.terms, input)
  if (!isTermPage(page)) throw Error('词表不完整，请刷新后再核对')
  return page
}
export async function changeTerm(input: TermChange) {
  if (!isTermInput(input)) throw Error('请检查词条、定义和修改原因')
  const result = await post(catalogApi.terms, input)
  if (
    result.scope !== input.scope ||
    result.term !== input.term.normalize('NFKC') ||
    result.state !== (input.action === 'save' ? 'active' : 'retired') ||
    result.revision !== input.expectedRevision + 1
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
}
export async function readDescription(ref: CapabilityRef) {
  const input = { action: 'read', ref }
  if (!isReviewInput(input)) throw Error('请先选择可核对的资源版本')
  const result = await post(catalogApi.reviewDescription, input)
  if (!isDescriptionReview(result)) throw Error('复核记录不完整，请重新核对')
  return result
}
export async function pendingDescriptions(filter: ReviewFilter, pageToken?: string) {
  const input = { action: 'pending', ...filter, ...(pageToken ? { pageToken } : {}) }
  if (!isReviewQueue(input)) throw Error('复核条件已变化，请重新选择')
  const result = await post(catalogApi.reviewDescription, input)
  if (
    !isReviewPage(result) ||
    !result.items.every((row) => filter.kind === 'all' || row.ref.kind === filter.kind)
  )
    throw Error('复核清单与所选范围不一致，请刷新')
  return result
}
export async function changeDescription(input: ReviewChange) {
  if (!isReviewInput(input)) throw Error('请检查资源版本、描述和复核原因')
  const result = await post(catalogApi.reviewDescription, input)
  const state = { approve: 'approved', reject: 'rejected', propose: 'pending' }[input.action]
  if (result.state !== state || result.revision !== input.expectedRevision + 1)
    throw new PlatformError(502, 'BAD_RESPONSE')
}
export async function catalogHealth(input: RepairInput) {
  if (!isRepairInput(input)) throw Error('请核对目录修订和修复原因')
  const result = await post(catalogApi.repair, input)
  if (!isCatalogHealth(result)) throw new PlatformError(502, 'BAD_RESPONSE')
  return result
}
export async function listAssets(kind: Kind) {
  return readAssetList(await post(assetApi[kind].list))
}
export async function publishAsset(command: ResourceCommand, kind: Kind, { id, revision, digest }: Asset) {
  const result = await post(assetApi[kind].publish, { ...command, id, expectedRevision: revision })
  if (result.id !== id || result.version !== revision || result.digest !== digest)
    throw new PlatformError(502, 'BAD_RESPONSE')
}
export async function compareAssets(kind: Kind, id: string, before: number, after: number) {
  const result = await post<Compare>(assetApi[kind].diff, { id, before, after })
  if (
    ![result.changed, result.removed].every(
      (files) => Array.isArray(files) && files.every((name) => typeof name === 'string'),
    )
  )
    throw Error('版本差异未完整返回，请重新核对')
  return result
}
export type OfferTotals = { inbound: number; sent: number; pending: number }
export async function listOffers(view: 'in' | 'out' | 'review', after?: string) {
  const { items, next, totals } = await post<{ items: unknown[]; next?: string; totals: OfferTotals }>(
    catalogApi.offers,
    { view, ...(after ? { after } : {}) },
  )
  if (
    !Array.isArray(items) ||
    items.length > 50 ||
    !totals ||
    ![totals.inbound, totals.sent, totals.pending].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    throw Error('未取得完整的分发记录，请刷新')
  const rows = items.map(readOffer)
  if (
    new Set(rows.map((row) => row.itemId)).size !== rows.length ||
    (next !== undefined && (rows.length !== 50 || next !== rows.at(-1)?.itemId || next === after))
  )
    throw Error('分发记录分页异常，请刷新')
  return { items: rows, next, totals }
}
export async function readDistribution(itemId: string) {
  const result = await post(catalogApi.offers, { itemId })
  if (!Array.isArray(result.items) || result.items.length !== 1 || result.next !== undefined)
    throw new PlatformError(404, 'NOT_VISIBLE')
  const item = readOffer(result.items[0])
  if (item.itemId !== itemId) throw new PlatformError(404, 'NOT_VISIBLE')
  return item
}
export type Destination = { spaceId: string; name: string; state: string; gap: string | null }
export async function listDestinations() {
  const all: Destination[] = []
  let after: string | undefined
  do {
    const result = await post<{ items: Destination[]; next?: string }>(catalogApi.spaces, { after })
    if (
      !Array.isArray(result.items) ||
      result.items.some((s) => !s.name || !s.spaceId) ||
      (result.next && (!result.items.length || result.next === after))
    )
      throw Error('未取得完整的目标空间列表')
    all.push(...result.items)
    after = result.next
  } while (after)
  return all.filter((s) => s.state === 'active' && !s.gap)
}
export async function copyableFiles({ id, revision }: Asset) {
  const result = await post<{ files: { name: string }[]; revision: number; state: string }>(
    catalogApi.portable,
    { id, version: revision, view: 'files' },
  )
  if (
    result.revision !== revision ||
    result.state !== 'published' ||
    !Array.isArray(result.files) ||
    result.files.some((f) => typeof f?.name !== 'string' || !f.name)
  )
    throw Error('技能版本或配套文件清单不一致')
  return result.files.map((f) => f.name)
}
export type Submission = Pick<Offer, 'kind' | 'version' | 'target' | 'mode' | 'expiresMs'> & {
  id: string
  portable: string[]
}
export async function offerAsset(command: ResourceCommand, details: Submission) {
  const result = await post(catalogApi.submit, { ...command, expectedRevision: 0, ...details })
  if (
    typeof result.itemId !== 'string' ||
    !result.itemId ||
    typeof result.digest !== 'string' ||
    !result.digest ||
    result.revision !== 1
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
}
export async function decideOffer(
  command: ResourceCommand,
  offer: Offer,
  decision: 'approved' | 'rejected' | 'withdrawn',
) {
  const { itemId, digest, revision: expectedRevision } = offer
  const common = { ...command, itemId, expectedRevision }
  const result =
    decision === 'withdrawn'
      ? await post(catalogApi.withdraw, common)
      : await post(catalogApi.review, { ...common, digest, decision })
  if (result.itemId !== itemId || result.state !== decision || result.revision !== expectedRevision + 1)
    throw new PlatformError(502, 'BAD_RESPONSE')
}
export async function acceptOffer(command: ResourceCommand, offer: Offer) {
  const { itemId, digest, revision: expectedRevision } = offer
  const result = await post(catalogApi.accept, { ...command, itemId, digest, expectedRevision })
  if (
    result.mode !== offer.mode ||
    typeof result.localId !== 'string' ||
    !result.localId ||
    result.state !== 'installed' ||
    !result.transferId
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
}
export async function resolveOffer(offer: Offer) {
  const version = receiptVersion(offer)
  const result = await post(catalogApi.resolve, { kind: offer.kind, id: offer.localId, version })
  if (typeof result.title !== 'string' || !result.digest || result.version !== version)
    throw Error('版本已变化，请重新核对资产')
  return result.title
}

// A discovery result can identify an offer. A draft may only store a currently resolved local pin.
export async function resolveAsset(item: CapabilityDescription, space: string) {
  const { ref } = item
  const denied = () => new PlatformError(404, 'NOT_VISIBLE')
  if (!item.access.bind || (ref.kind !== 'skill' && ref.kind !== 'soul')) throw denied()
  const { kind, version } = ref
  let id: string
  if ('itemId' in ref) {
    const record = await readDistribution(ref.itemId)
    if (
      !record.localId ||
      record.target !== space ||
      record.version !== version ||
      record.kind !== kind ||
      record.state !== 'approved' ||
      record.expiresMs <= Date.now() ||
      record.mode === 'copy' ||
      record.mode !== item.access.path ||
      record.received !== 'installed'
    )
      throw denied()
    id = record.localId
    const local = await describeCapability({ kind, id, version })
    if (
      !local.access.bind ||
      local.access.path !== item.access.path ||
      local.capabilityId !== item.capabilityId ||
      local.definition.digest !== item.definition.digest
    )
      throw denied()
  } else id = ref.id
  const current = await post(catalogApi.resolve, { kind, id, version })
  if (
    current.version !== version ||
    current.title !== item.definition.title ||
    current.digest !== item.definition.digest
  )
    throw denied()
  return { id, version }
}
