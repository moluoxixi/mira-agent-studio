import {
  type Adapter,
  answer,
  fields,
  hit,
  matched,
  numeric,
  rejectStatus,
  rows,
  scoped,
  valid,
} from './contract.ts'

// Preserve the upstream result order. A FastGPT score is a breakdown, not a
// list of comparable results to re-rank or sum across retrieval algorithms.
function firstScore(value: unknown) {
  if (value === undefined) return 0
  valid(Array.isArray(value))
  let first = 0
  for (const [index, part] of value.entries()) {
    const score = numeric(fields(part).value)
    if (index === 0) first = score
  }
  return first
}

export const fastgpt: Adapter = {
  path: () => '/api/core/dataset/search',
  request: (dataset, text) => ({ scope: { datasetIds: [dataset] }, query: { text } }),
  read(body, dataset) {
    if (body.code !== 200) rejectStatus(body.code)
    return rows(scoped(body.data, dataset).list, dataset, (item) => {
      matched(item.datasetId, dataset)
      if (item.indexStatus !== undefined) matched(item.indexStatus, 'indexed')
      return hit(item.collectionId, item.id, item.sourceName, answer(item.q, item.a), firstScore(item.score))
    })
  },
}
