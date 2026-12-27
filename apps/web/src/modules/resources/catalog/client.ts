import { post } from '../../../utils/request/platform'
import { catalogApi, assetApi } from './api'
import {
  readAssetList,
  readOffer,
  receiptVersion,
  type Offer,
  type Kind,
  type Asset,
  type Compare,
} from './assets'

export async function listAssets(kind: Kind) {
  return readAssetList(await post(assetApi[kind].list))
}
export async function publishAsset(requestId: string, kind: Kind, { id, revision, digest }: Asset) {
  const result = await post(assetApi[kind].publish, { requestId, id, expectedRevision: revision })
  if (result.id !== id || result.version !== revision || result.digest !== digest)
    throw Error('发布回执与原草稿不一致，请核对版本')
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
export async function listOffers() {
  const result = await post(catalogApi.offers)
  if (!Array.isArray(result.items)) throw Error('未取得完整的分发记录，请刷新')
  return result.items.map(readOffer)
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
    { id, version: revision },
  )
  if (
    result.revision !== revision ||
    result.state !== 'published' ||
    !Array.isArray(result.files) ||
    result.files.some((f) => !f.name)
  )
    throw Error('技能版本或配套文件清单不一致')
  return result.files.map((f) => f.name)
}
export type Submission = Pick<Offer, 'kind' | 'version' | 'target' | 'mode' | 'expiresMs'> & {
  id: string
  portable: string[]
}
export async function offerAsset(requestId: string, details: Submission) {
  const result = await post(catalogApi.submit, { requestId, expectedRevision: 0, ...details })
  if (typeof result.itemId !== 'string' || typeof result.digest !== 'string' || result.revision !== 1)
    throw Error('未能核对分发申请，请刷新清单')
}
export async function decideOffer(
  requestId: string,
  offer: Offer,
  decision: 'approved' | 'rejected' | 'withdrawn',
) {
  const { itemId, digest, revision: expectedRevision } = offer
  const common = { requestId, itemId, expectedRevision }
  const result =
    decision === 'withdrawn'
      ? await post(catalogApi.withdraw, common)
      : await post(catalogApi.review, { ...common, digest, decision })
  if (result.itemId !== itemId || result.state !== decision || result.revision !== expectedRevision + 1)
    throw Error('审核结果与此申请不匹配，请刷新')
}
export async function acceptOffer(requestId: string, offer: Offer) {
  const { itemId, digest, revision: expectedRevision } = offer
  const result = await post(catalogApi.accept, { requestId, itemId, digest, expectedRevision })
  if (
    result.mode !== offer.mode ||
    typeof result.localId !== 'string' ||
    result.state !== 'installed' ||
    !result.transferId
  )
    throw Error('无法确认接收结果，请刷新后核对本地资产')
}
export async function resolveOffer(offer: Offer) {
  const version = receiptVersion(offer)
  const result = await post(catalogApi.resolve, { kind: offer.kind, id: offer.localId, version })
  if (typeof result.title !== 'string' || !result.digest || result.version !== version)
    throw Error('版本已变化，请重新核对资产')
  return result.title
}
