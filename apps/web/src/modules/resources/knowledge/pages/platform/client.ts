import { post } from '../../../../../utils/request/platform'
import { libraryPaths, sourcePaths } from '../../api'
import { products, readSearchPage, readSourceStatus, type Catalog, type Probe } from '../../enterprise'

export type Doc = { id: string; title: string; ready: boolean; documentVersion?: string }
export type Chunk = { id: string; text: string; truncated: boolean }
export type Proof = Probe & { expiresMs: number }
export async function sources() {
  const result = await post<Catalog>('/api/v1/' + libraryPaths.catalog)
  if (
    !Array.isArray(result.sources) ||
    result.sources.some((s) => !s.sourceId || !Object.hasOwn(products, s.provider))
  )
    throw Error('可用知识源列表不完整')
  return result.sources
}
export async function probeSource(requestId: string, sourceId: string, expectedRevision: number) {
  const result = await post<Proof>('/api/v1/' + libraryPaths.probe, { requestId, sourceId, expectedRevision })
  if (
    !result.confirmation ||
    result.sourceId !== sourceId ||
    !Object.hasOwn(products, result.provider) ||
    !Number.isSafeInteger(result.expiresMs)
  )
    throw Error('验证未能返回有效确认，请重新检查连接')
  return result
}
export async function enableSource(requestId: string, proof: Proof, expectedRevision: number) {
  const { sourceId, confirmation } = proof
  const state = readSourceStatus(
    await post('/api/v1/' + (expectedRevision ? libraryPaths.repair : libraryPaths.bind), {
      requestId,
      sourceId,
      confirmation,
      expectedRevision,
    }),
  )
  if (state.state === 'unbound' || state.sourceId !== sourceId || state.revision !== expectedRevision + 1)
    throw Error('知识源修订与预期不符，请刷新')
  return state
}
export async function disableSource(requestId: string, expectedRevision: number) {
  const state = readSourceStatus(
    await post('/api/v1/' + libraryPaths.disable, { requestId, expectedRevision }),
  )
  if (state.state !== 'offline' || state.revision !== expectedRevision + 1)
    throw Error('知识源停用状态不明确，请刷新')
  return state
}
export async function documents(requestId: string, expectedRevision: number, page: number) {
  const response = await post('/api/v1/' + libraryPaths.documents, { requestId, expectedRevision, page })
  const data = readSearchPage<Doc>(response, page)
  if (
    data.items.some(
      (v) => !v.id || !v.title || typeof v.ready !== 'boolean' || (v.ready && !v.documentVersion),
    )
  )
    throw Error('文档版本缺失，请重新核对')
  return data
}
export async function chunks(
  requestId: string,
  expectedRevision: number,
  documentId: string,
  documentPage: number,
  page: number,
) {
  const response = await post('/api/v1/' + libraryPaths.chunks, {
    requestId,
    expectedRevision,
    documentId,
    documentPage,
    page,
  })
  const data = readSearchPage<Chunk>(response, page)
  if (data.items.some((v) => !v.id || typeof v.text !== 'string' || typeof v.truncated !== 'boolean'))
    throw Error('文档片段不完整，请重新核对')
  return data
}
export async function issueDocument(requestId: string, expectedRevision: number, doc: Doc, active: boolean) {
  const response = await post('/api/v1/' + (active ? sourcePaths.issue : sourcePaths.withdraw), {
    requestId,
    expectedRevision,
    documentId: doc.id,
    documentVersion: doc.documentVersion,
  })
  if (response.documentVersion !== doc.documentVersion || response.active !== active)
    throw Error('授权结果与文档版本不一致，请重新核对')
}
