import { type Adapter, answer, hit, identifier, matched, rejectStatus, rows, scoped } from './contract.ts'

export const dify: Adapter = {
  path: (dataset) => '/v1/datasets/' + dataset + '/retrieve',
  request: (_dataset, query) => ({ query }),
  read(body, dataset) {
    if (body.code !== undefined && body.code !== 0 && body.code !== 200) rejectStatus(body.code)
    if (body.data && typeof body.data === 'object' && !Array.isArray(body.data)) scoped(body.data, dataset)
    return rows(body.records, dataset, (record) => {
      // Dify external-base records without stable segment IDs cannot satisfy
      // this interface's citation contract.
      const segment = scoped(record.segment, dataset)
      const document = segment.document === undefined ? undefined : scoped(segment.document, dataset)
      const documentId = identifier(segment.document_id)
      if (document?.id !== undefined) matched(document.id, documentId)
      if (segment.enabled !== undefined) matched(segment.enabled, true)
      if (segment.disabled_at !== undefined) matched(segment.disabled_at, null)
      return hit(
        documentId,
        segment.id,
        document?.name,
        answer(segment.content, segment.answer),
        record.score,
      )
    })
  },
}
