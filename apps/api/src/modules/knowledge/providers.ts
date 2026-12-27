import { smallJson } from '../../infrastructure/upstream.ts'
import type { Endpoint } from '@mira/domain/web'
import type { Service } from '@mira/contracts/mcp'
import type { Excerpt } from '@mira/contracts/knowledge'
import { allow, check, text } from '@mira/runner/guards'
import type { Delivery } from '@mira/runner/ports'
import { authorization, type Identity } from '../connections/public.ts'

async function ragflow(
  ep: Endpoint,
  actor: Identity,
  question: string,
  signal: AbortSignal,
  library?: Service,
  filter?: string[],
  beforeSend?: () => Promise<void>,
  delivery?: Delivery,
): Promise<Excerpt[]> {
  check(ep.kind === 'ragflow' && ep.datasets?.length === 1, '知识库未登记')
  const query = text(question, 5000)
  const auth = await authorization(ep, actor, signal)
  await beforeSend?.()
  signal.throwIfAborted()
  delivery?.dispatch()
  const res = await fetch(ep.url.replace(/\/$/, '') + '/api/v1/retrieval', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { 'Content-Type': 'application/json', ...auth },
    body: JSON.stringify({
      dataset_ids: ep.datasets,
      ...(filter ? { document_ids: filter } : {}),
      question: query,
      page_size: 4,
      page: 1,
      highlight: false,
    }),
  })
  const body = await smallJson(res)
  check(body.code === 0 && Array.isArray(body.data?.chunks), '知识库检索未成功，请检查数据集权限', 502)
  delivery?.confirmed()
  const names = new Map<string, string>()
  if (Array.isArray(body.data?.doc_aggs))
    for (const doc of body.data.doc_aggs) {
      if (typeof doc?.doc_id === 'string' && typeof doc.doc_name === 'string')
        names.set(doc.doc_id, doc.doc_name)
    }
  return body.data.chunks.slice(0, 4).map((c: any) => {
    allow(!c.dataset_id || ep.datasets!.includes(c.dataset_id), '知识库返回了授权范围以外的数据集')
    const remoteDoc = String(c.document_id || c.doc_id || '')
    const part = String(c.id || c.chunk_id || '')
    allow(
      (!filter || filter.includes(remoteDoc)) &&
        (!library?.index?.active || ep.datasets!.includes(c.dataset_id)),
      '知识库返回了未授权文档',
    )
    const entry = library?.index?.active
      ? library.index.documents.find((d) => d.remote === remoteDoc && d.dataset === c.dataset_id)
      : undefined
    allow(!library?.index?.active || entry, '索引已变更，请重新核对文档')
    const origin = library
      ? entry
        ? { library: library.id, doc: entry.id, version: entry.v, part }
        : {
            library: library.id,
            doc: remoteDoc || undefined,
            part,
            external: library.source + '@' + library.at,
          }
      : undefined
    return {
      origin,
      name: text(
        String(
          c.document_name || c.document_keyword || c.docnm_kwd || names.get(c.document_id) || '知识文档',
        ).slice(0, 120),
        120,
      ),
      text: text(String(c.content || '').slice(0, 800), 800),
      score: Number(c.similarity) || 0,
    }
  })
}

// A search-only adapter has no browsing, identity or document filtering claims.
// Callers must opt into the full dataset before the first request is sent.
const external: typeof ragflow = async (
  ep,
  actor,
  question,
  signal,
  library,
  filter,
  beforeSend,
  delivery,
) => {
  check(ep.kind === 'knowledge-api' && !filter && !library?.index, '外部来源不能使用文档级过滤')
  const auth = await authorization(ep, actor, signal)
  await beforeSend?.()
  signal.throwIfAborted()
  delivery?.dispatch()
  const response = await fetch(ep.url, {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 1, query: text(question, 5000), limit: 4 }),
  })
  const result = await smallJson(response)
  check(
    result.version === 1 && Array.isArray(result.items) && result.items.length <= 4,
    '外部知识库返回格式不符合检索协议',
    502,
  )
  delivery?.confirmed()
  return result.items.map((item: Record<string, unknown>) => {
    check(item && typeof item === 'object', '知识片段格式无效', 502)
    const name = text(item.title, 120)
    const body = text(item.text, 5000)
    const doc = text(item.documentId, 160)
    const part = text(item.chunkId, 160)
    check(
      item.score === undefined || (typeof item.score === 'number' && Number.isFinite(item.score)),
      '知识库评分无效',
      502,
    )
    return {
      name,
      text: body.slice(0, 800),
      score: Number(item.score || 0),
      origin: library
        ? { library: library.id, doc, part, external: library.source + '@' + library.at }
        : undefined,
    }
  })
}
type Reader = { search: typeof ragflow; filters: boolean }
const readers: Partial<Record<Endpoint['kind'], Reader>> = {
  ragflow: { search: ragflow, filters: true },
  'knowledge-api': { search: external, filters: false },
}
export const retrieve: typeof ragflow = async (...args) => {
  const [ep, actor, , , library, filter] = args
  allow(
    actor.team === ep.team ||
      (library?.homeTeam === ep.team &&
        !!library?.homeTeam &&
        !ep.target &&
        !!ep.key &&
        (library.index?.source || library.source) === ep.id),
    '此来源不能向当前团队提供检索',
  )

  const provider = readers[ep.kind]
  check(provider && (!filter || provider.filters), '当前知识来源无法满足检索范围')
  if (library?.type === 'external') check(ep.kind === 'knowledge-api', '来源类型已变更')
  else if (library) check(ep.kind === 'ragflow', '来源类型已变更')
  return provider.search(...args)
}
