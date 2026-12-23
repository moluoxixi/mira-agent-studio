import { type Adapter, ProviderError, hit, matched, rejectStatus, rows, scoped, valid } from './contract.ts'

export const ragflow: Adapter = {
  path: () => '/api/v1/retrieval',
  request: (dataset, question) => ({
    dataset_ids: [dataset],
    question,
    page_size: 4,
    page: 1,
    highlight: false,
  }),
  read(body, dataset) {
    if (body.code !== 0) rejectStatus(body.code)
    const data = scoped(body.data, dataset)
    const hits = rows(data.chunks, dataset, (chunk) => {
      matched(chunk.dataset_id, dataset)
      return hit(
        chunk.document_id,
        chunk.id,
        chunk.document_keyword ?? chunk.document_name,
        chunk.content,
        chunk.similarity,
      )
    })
    if (Array.isArray(data.doc_aggs)) for (const doc of data.doc_aggs) scoped(doc, dataset)
    return hits
  },
}

// Verify provenance independently of the four-row display limit. In particular,
// doc_aggs and source_doc_ids can mention documents absent from the displayed page.
function checkScope(value: unknown, dataset: string, allowed: ReadonlySet<string>) {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const part of value) checkScope(part, dataset, allowed)
    return
  }
  for (const [key, field] of Object.entries(scoped(value, dataset))) {
    if (['document_id', 'documentId', 'doc_id', 'docId'].includes(key)) {
      matched(typeof field === 'string' && allowed.has(field), true)
    } else if (['source_doc_ids', 'document_ids', 'documentIds', 'doc_ids'].includes(key)) {
      valid(Array.isArray(field))
      for (const id of field) matched(typeof id === 'string' && allowed.has(id), true)
    } else {
      checkScope(field, dataset, allowed)
    }
  }
}

export function filteredRagflow(documentIds: readonly string[]): Adapter {
  if (!Array.isArray(documentIds) || documentIds.length < 1 || documentIds.length > 100)
    throw new ProviderError('CAPABILITY_UNAVAILABLE')
  const allowed = new Set<string>()
  for (const id of documentIds) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(id) || allowed.has(id))
      throw new ProviderError('CAPABILITY_UNAVAILABLE')
    allowed.add(id)
  }
  return {
    path: ragflow.path,
    request: (dataset, question) => ({
      ...ragflow.request(dataset, question),
      document_ids: [...allowed],
      include_knowledge_compilation: false,
    }),
    read(body, dataset) {
      if (body.code !== 0) rejectStatus(body.code)
      checkScope(body, dataset, allowed)
      const { chunks, doc_aggs: documents } = scoped(body.data, dataset)
      if (documents !== undefined) {
        valid(Array.isArray(documents))
        for (const doc of documents) valid(typeof scoped(doc, dataset).doc_id === 'string')
      }
      valid(Array.isArray(chunks))
      for (const row of chunks) {
        const chunk = scoped(row, dataset)
        matched(chunk.dataset_id, dataset)
        matched(typeof chunk.document_id === 'string' && allowed.has(chunk.document_id), true)
      }
      // The caller checks each complete result against the locally authorized
      // original. Cropping the response first would invalidate that comparison.
      valid(chunks.length <= 4)
      for (const { content } of chunks)
        valid(typeof content === 'string' && content.length <= 1600 && Array.from(content).length <= 800)
      return ragflow.read(body, dataset)
    },
  }
}
