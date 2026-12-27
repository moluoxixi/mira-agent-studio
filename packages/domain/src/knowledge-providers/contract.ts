export type ProviderId = 'ragflow' | 'dify' | 'fastgpt' | 'knowledge-api'

export type Connection = {
  provider: ProviderId
  url: string
  dataset: string
  token: string
  timeoutMs: number
}

export type Hit = {
  documentId: string
  chunkId: string
  title: string
  text: string
  score: number
}

// Only the transport receives credentials. Product modules describe one read-only
// operation on the pre-authorized dataset, never a user-selected URL.
export type Adapter = {
  path(dataset: string): string
  request(dataset: string, query: string): object
  read(body: Fields, dataset: string): Hit[]
}

export class ProviderError extends Error {
  readonly code:
    'CAPABILITY_UNAVAILABLE' | 'SOURCE_MISMATCH' | 'RATE_LIMITED' | 'UPSTREAM_INVALID' | 'UPSTREAM_TIMEOUT'

  constructor(code: ProviderError['code']) {
    super(code)
    this.code = code
  }
}

export function valid(condition: unknown): asserts condition {
  if (!condition) throw new ProviderError('UPSTREAM_INVALID')
}

export function rejectStatus(code: unknown): never {
  valid(Number.isSafeInteger(code))
  if (code === 429) throw new ProviderError('RATE_LIMITED')
  if (code === 408 || code === 504) throw new ProviderError('UPSTREAM_TIMEOUT')
  throw new ProviderError('CAPABILITY_UNAVAILABLE')
}

type Fields = Record<string, unknown>

export function fields(value: unknown): Fields {
  valid(value && typeof value === 'object' && !Array.isArray(value))
  return value as Fields
}

// Some products identify their dataset only in the request. Any identity echoed
// back must agree, including corroborating fields on the document or envelope.
export function scoped(value: unknown, dataset: string): Fields {
  const item = fields(value)
  checkDataset(item, dataset)
  if (item.scope && typeof item.scope === 'object' && !Array.isArray(item.scope))
    checkDataset(item.scope as Fields, dataset)
  return item
}

function checkDataset(item: Fields, dataset: string) {
  for (const key of ['dataset_id', 'datasetId']) {
    if (key in item && item[key] !== dataset) throw new ProviderError('SOURCE_MISMATCH')
  }
  for (const key of ['dataset_ids', 'datasetIds']) {
    if (!(key in item)) continue
    const ids = item[key]
    matched(Array.isArray(ids) && ids.length === 1 && ids[0] === dataset, true)
  }
}

export function matched(value: unknown, expected: unknown) {
  if (value !== expected) throw new ProviderError('SOURCE_MISMATCH')
}

export function rows(value: unknown, dataset: string, convert: (row: Fields) => Hit): Hit[] {
  valid(Array.isArray(value))
  const result: Hit[] = []
  // Inspect even discarded rows. A mixed-scope batch cannot be delivered in part.
  for (const row of value) {
    const hit = convert(scoped(row, dataset))
    if (result.length < 4) result.push(hit)
  }
  return result
}

function content(value: unknown): string {
  valid(typeof value === 'string' && value.trim().length > 0 && !/[\u0000\uD800-\uDFFF]/u.test(value))
  return value
}

export function identifier(value: unknown): string {
  const id = content(value)
  valid(id.length <= 320 && Array.from(id).length <= 160)
  return id
}

// Validate the entire response, but never allocate an array for a very long
// chunk just to take its first 800 Unicode code points.
function prefix(value: unknown, limit: number) {
  const text = content(value)
  if (text.length <= limit) return text
  let end = 0
  for (const point of text) {
    end += point.length
    if (--limit === 0) break
  }
  return text.slice(0, end)
}

export function answer(question: unknown, supplement: unknown) {
  const body = content(question)
  if (supplement === undefined || supplement === null || supplement === '') return body
  return body + '\n' + content(supplement)
}

export function numeric(value: unknown): number {
  valid(typeof value === 'number' && Number.isFinite(value))
  return value
}

export function hit(document: unknown, chunk: unknown, title: unknown, text: unknown, score: unknown): Hit {
  const documentId = identifier(document)
  return {
    documentId,
    chunkId: identifier(chunk),
    title: prefix(title === undefined ? documentId : title, 120),
    text: prefix(text, 800),
    score: score === undefined ? 0 : numeric(score),
  }
}
