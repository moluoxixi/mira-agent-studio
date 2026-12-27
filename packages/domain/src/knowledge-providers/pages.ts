import {
  type Connection,
  ProviderError,
  answer,
  identifier,
  matched,
  rejectStatus,
  scoped,
  valid,
} from './contract.ts'

const size = 12
export function pagePath({ provider, dataset }: Connection, page: number, doc?: string) {
  if (!['ragflow', 'dify'].includes(provider)) throw new ProviderError('CAPABILITY_UNAVAILABLE')
  valid(Number.isSafeInteger(page) && page > 0 && page <= 10000)
  valid(/^[A-Za-z0-9_-]{1,96}$/.test(dataset))
  if (doc !== undefined) valid(/^[A-Za-z0-9_-]{1,96}$/.test(doc))
  const rag = provider === 'ragflow'
  return (
    (rag ? '/api/v1' : '/v1') +
    '/datasets/' +
    dataset +
    '/documents' +
    (doc ? '/' + doc + (rag ? '/chunks' : '/segments') : '') +
    '?page=' +
    page +
    (rag ? '&page_size=' : '&limit=') +
    size
  )
}

export function readPage(
  { provider, dataset }: Connection,
  data: Record<string, unknown>,
  page: number,
  doc?: string,
) {
  const rag = provider === 'ragflow'
  if (rag ? data.code !== 0 : data.code !== undefined && data.code !== 200 && data.code !== 0)
    rejectStatus(data.code)
  const body = rag ? scoped(data.data, dataset) : data
  const rows = body[rag ? (doc ? 'chunks' : 'docs') : 'data']
  valid(
    Array.isArray(rows) &&
      rows.length <= size &&
      Number.isSafeInteger(body.total) &&
      Number(body.total) >= rows.length,
  )
  if (body.page !== undefined) matched(body.page, page)
  if (doc && rag) {
    const meta = scoped(body.doc, dataset)
    matched(meta.id, doc)
    matched(meta.dataset_id, dataset)
    matched(meta.status, '1')
  }
  const seen = new Set<string>()
  const items = []
  for (const value of rows) {
    const row = scoped(value, dataset),
      id = identifier(row.id)
    valid(!seen.has(id))
    seen.add(id)
    if (rag) matched(row.dataset_id, dataset)
    if (doc) {
      matched(row.document_id, doc)
      if (rag) {
        if (row.available === false || row.available_int === 0) continue
        matched(row.available, true)
      } else {
        if (row.enabled !== true || row.status !== 'completed' || row.disabled_at != null) continue
      }
      const text = answer(row.content, rag ? undefined : row.answer)
      const chars = Array.from(text)
      items.push({ id, text: chars.slice(0, 4000).join(''), truncated: chars.length > 4000 })
    } else {
      valid(/^[A-Za-z0-9_-]{1,96}$/.test(id))
      if (rag ? row.status !== '1' : row.enabled !== true || row.archived === true || row.disabled_at != null)
        continue
      const title = Array.from(answer(row.name, null)).slice(0, 200).join('')
      const ready = rag
        ? Number.isSafeInteger(row.chunk_count) && Number(row.chunk_count) > 0
        : row.indexing_status === 'completed'
      items.push({ id, title, ready })
    }
  }
  return { items, page, more: page * size < Number(body.total) }
}
