import type { ResourceCommand } from '@mira/contracts/operations'
import { PlatformError, post } from '../../../../../utils/request/platform'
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
export async function probeSource(command: ResourceCommand, sourceId: string, expectedRevision: number) {
  const result = await post<Proof>('/api/v1/' + libraryPaths.probe, {
    ...command,
    expectedRevision,
    sourceId,
  })
  if (
    typeof result.confirmation !== 'string' ||
    !result.confirmation ||
    result.sourceId !== sourceId ||
    !Object.hasOwn(products, result.provider) ||
    !Number.isSafeInteger(result.expiresMs)
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return result
}
export async function enableSource(command: ResourceCommand, proof: Proof, expectedRevision: number) {
  const { sourceId, confirmation } = proof
  const state = readSourceStatus(
    await post('/api/v1/' + (expectedRevision ? libraryPaths.repair : libraryPaths.bind), {
      ...command,
      expectedRevision,
      sourceId,
      confirmation,
    }),
  )
  if (state.state === 'unbound' || state.sourceId !== sourceId || state.revision !== expectedRevision + 1)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return state
}
export async function disableSource(command: ResourceCommand, expectedRevision: number) {
  const state = readSourceStatus(
    await post('/api/v1/' + libraryPaths.disable, { ...command, expectedRevision }),
  )
  if (state.state !== 'offline' || state.revision !== expectedRevision + 1)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return state
}
export async function documents(command: ResourceCommand, expectedRevision: number, page: number) {
  const response = await post('/api/v1/' + libraryPaths.documents, {
    ...command,
    expectedRevision,
    page,
  })
  const data = readSearchPage<Doc>(response, page)
  if (
    data.items.some(
      (v) => !v.id || !v.title || typeof v.ready !== 'boolean' || (v.ready && !v.documentVersion),
    )
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return data
}
export async function chunks(
  command: ResourceCommand,
  expectedRevision: number,
  documentId: string,
  documentPage: number,
  page: number,
) {
  const response = await post('/api/v1/' + libraryPaths.chunks, {
    ...command,
    expectedRevision,
    documentId,
    documentPage,
    page,
  })
  const data = readSearchPage<Chunk>(response, page)
  if (data.items.some((v) => !v.id || typeof v.text !== 'string' || typeof v.truncated !== 'boolean'))
    throw new PlatformError(502, 'BAD_RESPONSE')
  return data
}
export async function issueDocument(
  command: ResourceCommand,
  expectedRevision: number,
  doc: Doc,
  active: boolean,
) {
  const response = await post('/api/v1/' + (active ? sourcePaths.issue : sourcePaths.withdraw), {
    ...command,
    expectedRevision,
    documentId: doc.id,
    documentVersion: doc.documentVersion,
  })
  if (response.documentVersion !== doc.documentVersion || response.active !== active)
    throw new PlatformError(502, 'BAD_RESPONSE')
}
