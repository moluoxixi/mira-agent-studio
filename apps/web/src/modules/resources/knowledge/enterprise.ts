import { libraryPaths } from './api.ts'
import { post } from '../../../utils/request/platform.ts'

export const products = { ragflow: 'RAGFlow', dify: 'Dify', fastgpt: 'FastGPT' } as const
type Product = keyof typeof products
export type Source = { sourceId: string; provider: Product; title?: string }
export type Status =
  | { state: 'unbound'; revision: 0 }
  | (Source & {
      state: 'ready' | 'blocked' | 'offline'
      revision: number
      bindingId: string
      canManage?: false
      canBrowse?: true
      canSearch?: false
    })
export type Access = { admin: boolean; read: boolean }
export type Catalog = { providers: Product[]; sources: Source[] }
export type Hit = {
  citationId: string
  title: string
  documentId: string
  chunkId: string
  text: string
  score: number
}
export type Probe = Source & { confirmation: string }
export async function libraryStatus(signal?: AbortSignal) {
  return readSourceStatus(await post('/api/v1/' + libraryPaths.status, {}, signal))
}
export async function search(
  requestId: string,
  input: { query: string; expectedRevision: number } | { lookupOnly: true },
  signal: AbortSignal,
  basisId?: string,
) {
  const hits = await readHits(
    (path, body, stop) => post('/api/v1/' + path, body, stop),
    { requestId, ...input },
    signal,
    basisId,
  )
  if (hits.some((h) => !h.documentId || !h.chunkId || typeof h.title !== 'string'))
    throw Error('引用来源不完整，请核对知识源')
  return hits
}
export async function resolveCitation(citationId: string, signal?: AbortSignal, basisId?: string) {
  const item = await post<Hit>(
    '/api/v1/' + libraryPaths.citation,
    { citationId, ...(basisId ? { basisId } : {}) },
    signal,
  )
  if (
    item.citationId !== citationId ||
    typeof item.text !== 'string' ||
    typeof item.title !== 'string' ||
    !item.documentId ||
    !item.chunkId
  )
    throw Error('引用来源无法核对，请重新检索')
  return item
}
export type Call = <T>(route: string, body?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>
export function canManage(access: Access, status: Status) {
  return access.admin && (status.state === 'unbound' || status.canManage !== false)
}
export async function retrieve(
  call: Call,
  status: Status,
  query: string,
  stop: AbortSignal,
  requestId?: string,
  basisId?: string,
) {
  if (status.state !== 'ready' || !query.trim()) throw Error('请确认知识库已启用并输入问题。')
  return readHits(
    call,
    { query: query.trim(), expectedRevision: status.revision, ...(requestId ? { requestId } : {}) },
    stop,
    basisId,
  )
}
async function readHits(call: Call, body: Record<string, unknown>, stop: AbortSignal, basisId?: string) {
  const { items } = await call<{ items: Hit[] }>(
    libraryPaths.search,
    { ...body, ...(basisId ? { basisId } : {}) },
    stop,
  )
  // Verify all snapshots right before display. The only read after a search
  // is from the authorised snapshot, never a second request to the provider.
  if (!Array.isArray(items) || items.some((item) => typeof item?.citationId !== 'string' || !item.citationId))
    throw Error('引用清单不完整，请重新核对')
  return Promise.all(
    items.map(async ({ citationId }) => {
      const hit = await call<Hit>(
        libraryPaths.citation,
        { citationId, ...(basisId ? { basisId } : {}) },
        stop,
      )
      if (hit?.citationId !== citationId || typeof hit.text !== 'string' || stop.aborted)
        throw Error('引用已失效，请按当前权限重新核对')
      return hit
    }),
  )
}
export function sameBinding(a: Status, b: Status) {
  return (
    a.state === b.state &&
    a.revision === b.revision &&
    (a.state === 'unbound' ||
      (b.state !== 'unbound' &&
        a.bindingId === b.bindingId &&
        a.canManage === b.canManage &&
        a.canSearch === b.canSearch &&
        a.canBrowse === b.canBrowse &&
        a.sourceId === b.sourceId &&
        a.provider === b.provider &&
        a.title === b.title))
  )
}

export function readSourceStatus(input: unknown) {
  const status = input as Status
  if (status?.state === 'unbound' && status.revision === 0) return status
  if (
    !status ||
    !['ready', 'offline', 'blocked'].includes(status.state) ||
    !Number.isSafeInteger(status.revision) ||
    status.revision < 1 ||
    !status.bindingId ||
    !status.sourceId ||
    !Object.hasOwn(products, status.provider) ||
    (status.provider === 'fastgpt' && status.canBrowse)
  )
    throw Error('知识源信息不完整，请重新检查连接')
  return status
}
export type LibraryPage<T> = { page: number; more: boolean; items: T[] }
export function readSearchPage<T>(input: unknown, page: number) {
  const v = input as LibraryPage<T>
  if (v?.page !== page || typeof v.more !== 'boolean' || !Array.isArray(v.items) || v.items.length > 12)
    throw Error('文档页未完整返回，请重新核对')
  return v
}
