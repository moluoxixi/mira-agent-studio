import {
  type Adapter,
  hit,
  rejectStatus,
  rows,
  scoped,
  valid,
} from '@mira/domain/knowledge-providers/contract'

export const knowledgeApi: Adapter = {
  // This protocol uses the exact connector URL, including its trailing slash.
  path: () => '',
  request: (_dataset, query) => ({ version: 1, query, limit: 4 }),
  read(body, dataset) {
    if (body.code !== undefined && body.code !== 0 && body.code !== 200) rejectStatus(body.code)
    valid(body.version === 1)
    if (body.data && typeof body.data === 'object' && !Array.isArray(body.data)) scoped(body.data, dataset)
    return rows(body.items, dataset, (item) =>
      hit(item.documentId, item.chunkId, item.title, item.text, item.score),
    )
  },
}
