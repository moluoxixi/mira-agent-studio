import { libraryPaths } from './api.ts'
import { PlatformError, post } from '../../../utils/request/platform.ts'

export const products = { ragflow: 'RAGFlow', dify: 'Dify', fastgpt: 'FastGPT' } as const
type Product = keyof typeof products
export type Source = { sourceId: string; provider: Product; title?: string }
export type Status =
  | { state: 'unbound'; revision: 0 }
  | (Source & {
      state: 'ready' | 'blocked' | 'offline'
      revision: number
      bindingId: string
      canBrowse?: true
      canSearch?: false
    })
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
  const { items } = await post<{ items: Hit[] }>(
    '/api/v1/' + libraryPaths.search,
    { requestId, ...input, ...(basisId ? { basisId } : {}) },
    signal,
  )
  if (!Array.isArray(items) || items.some((item) => typeof item?.citationId !== 'string' || !item.citationId))
    throw Error('引用清单不完整，请重新核对')
  // Only the authorised snapshots may be shown. Never return snippets from the search itself.
  return Promise.all(items.map(({ citationId }) => resolveCitation(citationId, signal, basisId)))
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
    throw new PlatformError(502, 'BAD_RESPONSE')
  return status
}
export type LibraryPage<T> = { page: number; more: boolean; items: T[] }
export function readSearchPage<T>(input: unknown, page: number) {
  const v = input as LibraryPage<T>
  if (v?.page !== page || typeof v.more !== 'boolean' || !Array.isArray(v.items) || v.items.length > 12)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return v
}
