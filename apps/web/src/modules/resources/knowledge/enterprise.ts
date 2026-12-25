import { libraryPaths } from './api.ts'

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
export type Call = <T>(route: string, body?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>
export function canManage(access: Access, status: Status) {
  return access.admin && (status.state === 'unbound' || status.canManage !== false)
}
export async function retrieve(call: Call, status: Status, query: string, stop: AbortSignal) {
  if (status.state !== 'ready' || !query.trim()) throw Error('请确认知识库已启用并输入问题。')
  const { items } = await call<{ items: Hit[] }>(
    libraryPaths.search,
    { query: query.trim(), expectedRevision: status.revision },
    stop,
  )
  // Verify all snapshots right before display. The only read after a search
  // is from the authorised snapshot, never a second request to the provider.
  return Promise.all(items.map(({ citationId }) => call<Hit>(libraryPaths.citation, { citationId }, stop)))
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
