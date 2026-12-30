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
  const { items } = await post<{ items: { citationId: string }[] }>(
    '/api/v1/' + libraryPaths.search,
    { requestId, ...input, ...(basisId ? { basisId } : {}) },
    signal,
  )
  if (
    !Array.isArray(items) ||
    items.length > 4 ||
    items.some((item) => typeof item?.citationId !== 'string' || !/^[\w-]{1,96}$/.test(item.citationId))
  )
    throw Error('引用清单不完整，请重新核对')
  const citationIds = items.map((item) => item.citationId)
  if (new Set(citationIds).size !== citationIds.length) throw Error('引用清单重复，请重新核对')
  if (!citationIds.length) return []
  if (citationIds.length === 1) return [await resolveCitation(citationIds[0], signal, basisId)]
  const result = await post<{ items: Hit[] }>(
    '/api/v1/' + libraryPaths.citation,
    { citationIds, ...(basisId ? { basisId } : {}) },
    signal,
  )
  if (!Array.isArray(result.items) || result.items.length !== citationIds.length)
    throw Error('引用清单不完整，请重新核对')
  return result.items.map((item, index) => checked(item, citationIds[index]))
}
export async function resolveCitation(citationId: string, signal?: AbortSignal, basisId?: string) {
  const item = await post<Hit>(
    '/api/v1/' + libraryPaths.citation,
    { citationId, ...(basisId ? { basisId } : {}) },
    signal,
  )
  return checked(item, citationId)
}
function checked(item: Hit, citationId: string) {
  if (
    item?.citationId !== citationId ||
    typeof item.text !== 'string' ||
    typeof item.title !== 'string' ||
    typeof item.documentId !== 'string' ||
    !item.documentId ||
    typeof item.chunkId !== 'string' ||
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
