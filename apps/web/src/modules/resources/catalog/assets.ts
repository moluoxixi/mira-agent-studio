import { skillFilesIssue } from '@mira/domain/skill-files'

export type Kind = 'skill' | 'soul'
export type Asset = {
  id: string
  title: string
  author: string
  revision: number
  state: 'draft' | 'published'
  digest: string
  imported?: boolean
}
export type Offer = {
  itemId: string
  author: string
  source: string
  target: string
  title: string
  kind: Kind
  version: number
  revision: number
  digest: string
  expiresMs: number
  mode: 'shared' | 'reference' | 'copy'
  state: 'pending' | 'approved' | 'rejected' | 'withdrawn'
  localId: string | null
  received: 'installed' | 'revoked' | null
  portable?: string[]
}
export type Compare = { changed: string[]; removed: string[] }
export const modes = { shared: '共享原版', reference: '受控引用', copy: '独立副本' }
export const modeDetails = {
  shared: '直接使用来源版本，源码仍由来源空间保管。撤回后不可使用。',
  reference: '每次使用都回到来源核验权限。不可导出或另存，撤回后停止使用。',
  copy: '仅复制获准内容，接收方负责后续维护。来源撤回后副本仍可使用，不能再分发。',
}
export const decisions = { pending: '待审核', approved: '已批准', rejected: '已拒绝', withdrawn: '已撤回' }
const positive = (v: number) => Number.isSafeInteger(v) && v > 0
const present = (x: unknown) => typeof x === 'string' && !!x
const digest = (s: string) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
export function readAssetList(input: unknown) {
  const items = (input as { items: Asset[] })?.items
  if (
    !Array.isArray(items) ||
    items.some(
      (a) =>
        !a ||
        ![a.id, a.title, a.author].every(present) ||
        !positive(a.revision) ||
        (a.imported !== undefined && typeof a.imported !== 'boolean') ||
        !['draft', 'published'].includes(a.state) ||
        !digest(a.digest),
    ) ||
    new Set(items.map((a) => a.id + '#' + a.revision)).size !== items.length
  )
    throw Error('版本清单不完整，请重新加载')
  return [...items].sort((a, b) => a.title.localeCompare(b.title, 'zh') || b.revision - a.revision)
}
export function assetShelf(items: Asset[]) {
  const shelf = new Map<string, Asset>()
  for (const item of items) if ((shelf.get(item.id)?.revision ?? 0) < item.revision) shelf.set(item.id, item)
  return [...shelf.values()]
}
export function readOffer(value: unknown) {
  const item = value as Offer
  if (
    !item ||
    ![item.source, item.target, item.author, item.title, item.itemId].every(present) ||
    !['skill', 'soul'].includes(item.kind) ||
    ![item.version, item.revision, item.expiresMs].every(positive) ||
    !digest(item.digest) ||
    !Object.hasOwn(modes, item.mode) ||
    !Object.hasOwn(decisions, item.state) ||
    (item.portable !== undefined &&
      (!Array.isArray(item.portable) ||
        (item.portable.length > 0 && (item.mode !== 'copy' || item.kind !== 'skill')) ||
        !!skillFilesIssue(item.portable.map((name) => ({ name, text: '' }))))) ||
    (item.received != null && (!item.localId || !['installed', 'revoked'].includes(item.received)))
  )
    throw Error('分发清单缺少有效的内容、目标或期限，请刷新')
  return item
}
export function copyScope(item: Offer) {
  if (item.mode !== 'copy') return []
  if (item.kind === 'soul') return ['SOUL.md']
  if (!item.portable) return undefined
  return ['SKILL.md', ...item.portable]
}
export function distributionIssue(asset: Asset) {
  if (asset.imported === true) return '独立副本不能再次分发，请选择本空间原创的已发布版本'
  return asset.imported === false ? '' : '来源尚未核实，请刷新版本清单后再分发'
}
export function transferable(rows: Asset[], offers: Offer[], author: string, kind: Kind) {
  return rows.filter(
    (a) =>
      a.author === author &&
      a.state === 'published' &&
      !distributionIssue(a) &&
      !offers.some((o) => o.kind === kind && o.localId === a.id),
  )
}
export function receiptVersion(item: Offer) {
  return item.mode === 'copy' ? 1 : item.version
}
export function download(data: Blob, name: string) {
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
