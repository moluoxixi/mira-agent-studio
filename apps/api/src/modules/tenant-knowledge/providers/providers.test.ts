import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import test, { type TestContext } from 'node:test'
import {
  packages,
  probe,
  ProviderError,
  search,
  searchDocuments,
  type Connection,
  type ProviderId,
} from './index.ts'
import { parseStrict } from './strict-json.ts'

const dataset = '507f1f77bcf86cd799439011'
const query = '请核对文档'
const expected = { documentId: 'doc', chunkId: 'part', title: '标题', text: '正文', score: 0.9 }
const token = 'local-adapter-proof-'.repeat(2)
const signal = new AbortController().signal

type Reply = (response: ServerResponse) => void
async function stub(t: TestContext, provider: ProviderId, reply: Reply) {
  const requests: { url: string; method?: string; auth?: string; body: unknown }[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const part of req) body += part
    requests.push({
      url: req.url!,
      method: req.method,
      auth: req.headers.authorization,
      body: JSON.parse(body),
    })
    res.setHeader('Content-Type', 'application/json')
    reply(res)
  })
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port + '/prefix/'
  const connection: Connection = { provider, dataset, token, url, timeoutMs: 3000 }
  return { connection, requests }
}

function failure(code: ProviderError['code']) {
  return (error: unknown) => error instanceof ProviderError && error.code === code && error.message === code
}

const formats = {
  ragflow: {
    url: '/prefix/api/v1/retrieval',
    payload: (question: string) => ({
      dataset_ids: [dataset],
      question,
      page: 1,
      page_size: 4,
      highlight: false,
    }),
    reply: (chunks: unknown[]) => ({ code: 0, data: { chunks } }),
    item: {
      id: 'part',
      document_id: 'doc',
      dataset_id: dataset,
      document_keyword: '标题',
      content: '正文',
      similarity: 0.9,
    },
    foreign: { id: 'part', document_id: 'doc', dataset_id: 'other', content: '跨库' },
  },
  dify: {
    url: '/prefix/v1/datasets/' + dataset + '/retrieve',
    payload: (query: string) => ({ query }),
    reply: (records: unknown[]) => ({ records }),
    item: {
      segment: {
        id: 'part',
        document_id: 'doc',
        document: { id: 'doc', name: '标题' },
        content: '正文',
        enabled: true,
      },
      score: 0.9,
    },
    foreign: { segment: { id: 'part', document_id: 'doc', dataset_id: 'other', content: '跨库' } },
  },
  fastgpt: {
    url: '/prefix/api/core/dataset/search',
    payload: (text: string) => ({ scope: { datasetIds: [dataset] }, query: { text } }),
    reply: (list: unknown[]) => ({ code: 200, data: { list } }),
    item: {
      id: 'part',
      datasetId: dataset,
      collectionId: 'doc',
      sourceName: '标题',
      q: '正文',
      score: [{ type: 'embedding', value: 0.9, index: 0 }],
    },
    foreign: { id: 'part', datasetId: 'other', collectionId: 'doc', q: '跨库' },
  },
  'knowledge-api': {
    url: '/prefix/',
    payload: (query: string) => ({ version: 1, query, limit: 4 }),
    reply: (items: unknown[]) => ({ version: 1, items }),
    item: expected,
    foreign: { ...expected, datasetId: 'other' },
  },
}

test('安装清单稳定，未安装的适配包不发请求', async (t) => {
  const ids = packages()
  assert.deepEqual(ids, ['ragflow', 'dify', 'fastgpt'])
  ids.pop()
  assert.deepEqual(packages(), ['ragflow', 'dify', 'fastgpt'])
  const { connection, requests } = await stub(t, 'ragflow', (r) => r.end('{}'))
  for (const provider of ['unknown', 'constructor', 'toString']) {
    await assert.rejects(
      probe({ ...connection, provider: provider as ProviderId }, signal),
      failure('CAPABILITY_UNAVAILABLE'),
    )
  }
  assert.equal(requests.length, 0)
})

for (const provider of Object.keys(formats) as ProviderId[]) {
  const { url, payload, reply, item, foreign } = formats[provider]
  test(provider + ' · 首次试连不发送业务问题，保留代理前缀和引用，区分无命中与越界', async (t) => {
    let records: unknown[] = [item]
    const { connection, requests } = await stub(t, provider, (r) => r.end(JSON.stringify(reply(records))))
    assert.equal(await probe(connection, signal), undefined)
    assert.deepEqual(await search(connection, query, signal), [expected])
    assert.deepEqual(
      requests,
      ['mira-connectivity-probe', query].map((q) => ({
        method: 'POST',
        url,
        auth: 'Bearer ' + token,
        body: payload(q),
      })),
    )
    records = []
    assert.deepEqual(await search(connection, query, signal), [])
    records = [item, item, item, item, item]
    assert.deepEqual(await search(connection, query, signal), Array(4).fill(expected))
    records[4] = foreign
    await assert.rejects(search(connection, query, signal), failure('SOURCE_MISMATCH'))
    records = [item, null]
    await assert.rejects(probe(connection, signal), failure('UPSTREAM_INVALID'))
    assert.equal(requests.length, 6)
  })
}

test('整库检索核对回显范围和 RAGFlow 聚合，空结果也不能接受异库证据', async (t) => {
  let body: unknown
  const { connection, requests } = await stub(t, 'ragflow', (r) => r.end(JSON.stringify(body)))
  body = { code: 0, data: { chunks: [], dataset_ids: [dataset], doc_aggs: [{ dataset_id: dataset }] } }
  assert.deepEqual(await search(connection, query, signal), [])
  const cases = [
    ['ragflow', { code: 0, data: { chunks: [], dataset_ids: [dataset, 'foreign'] } }],
    ['ragflow', { code: 0, data: { chunks: [], doc_aggs: [{ dataset_id: 'foreign' }] } }],
    ['fastgpt', { code: 200, data: { list: [], scope: { datasetIds: ['foreign'] } } }],
  ] as const
  for (const [provider, value] of cases) {
    body = value
    await assert.rejects(probe({ ...connection, provider }, signal), failure('SOURCE_MISMATCH'))
  }
  assert.equal(requests.length, 1 + cases.length)
})

test('RAGFlow 专用索引 · 一次只查一个数据集与 1–100 个获准文档，名单固定且不影响整库检索', async (t) => {
  const { item, payload, url } = formats.ragflow
  let body: unknown = { code: 0, data: { chunks: [item], doc_aggs: [{ doc_id: 'doc', count: 1 }] } }
  const { connection, requests } = await stub(t, 'ragflow', (r) => r.end(JSON.stringify(body)))
  const ids = ['doc', ...Array.from({ length: 99 }, (_, i) => 'key_' + i)]
  const pending = searchDocuments(connection, query, ids, signal)
  const original = ids.slice()
  ids[0] = 'changed'
  assert.deepEqual(await pending, [expected])
  assert.deepEqual(requests, [
    {
      url,
      method: 'POST',
      auth: 'Bearer ' + token,
      body: { ...payload(query), document_ids: original, include_knowledge_compilation: false },
    },
  ])
  body = { code: 0, data: { chunks: [], doc_aggs: [] } }
  assert.deepEqual(await searchDocuments(connection, query, ['doc'], signal), [])
  assert.deepEqual(await search(connection, query, signal), [])
  assert.deepEqual(requests[2].body, payload(query))
  assert.equal(requests.length, 3)
})

test('RAGFlow 专用索引 · 无效、缺失、重复或过长白名单和其他包不外发', async (t) => {
  const { connection, requests } = await stub(t, 'ragflow', (r) => r.end('{}'))
  for (const ids of [
    [],
    null,
    undefined,
    'doc',
    [null],
    [1],
    ['doc', 'doc'],
    [''],
    [' '],
    ['d/0'],
    ['d'.repeat(97)],
    Array.from({ length: 101 }, (_, i) => String(i)),
  ]) {
    await assert.rejects(
      searchDocuments(connection, query, ids as string[], signal),
      failure('CAPABILITY_UNAVAILABLE'),
    )
  }
  for (const provider of packages().filter((p) => p !== 'ragflow'))
    await assert.rejects(
      searchDocuments({ ...connection, provider }, query, ['doc'], signal),
      failure('CAPABILITY_UNAVAILABLE'),
    )
  for (const invalid of ['', 'a,b', ['a'], ['a', 'b'], undefined])
    await assert.rejects(
      searchDocuments({ ...connection, dataset: invalid as string }, query, ['doc'], signal),
      failure('CAPABILITY_UNAVAILABLE'),
    )
  await assert.rejects(
    searchDocuments(connection, query, ['doc'], AbortSignal.abort()),
    failure('CAPABILITY_UNAVAILABLE'),
  )
  assert.equal(requests.length, 0)
})

test('RAGFlow 专用索引 · 完整检查第 5 条以后及文档聚合、编译来源，越界时整批拒绝', async (t) => {
  const { item, foreign } = formats.ragflow
  const more = { ...item, document_id: 'unlisted' }
  let data: unknown
  const { connection, requests } = await stub(t, 'ragflow', (r) => r.end(JSON.stringify({ code: 0, data })))
  const outOfScope = [
    { chunks: [more, item] },
    { chunks: [item, item, item, item, more] },
    { chunks: [item, item, item, item, item, foreign] },
    { chunks: [{ ...item, dataset_id: undefined }] },
    { chunks: [{ ...item, document_id: undefined }] },
    { chunks: [item], doc_aggs: [{ doc_id: 'doc' }, { doc_id: 'unlisted' }] },
    { chunks: [item], doc_aggs: [{ doc_id: 'doc', dataset_id: 'other' }] },
    { chunks: [{ ...item, source_doc_ids: ['doc', 'unlisted'] }] },
    { chunks: [{ ...item, doc_id: 'unlisted' }] },
    { chunks: [item], document_ids: ['doc', 'unlisted'] },
    { chunks: [item], dataset_ids: [dataset, 'other'] },
  ]
  for (data of outOfScope)
    await assert.rejects(searchDocuments(connection, query, ['doc'], signal), failure('SOURCE_MISMATCH'))
  assert.equal(requests.length, outOfScope.length)
})

test('RAGFlow 专用索引 · 超出 4 条或 800 码点拒绝截断，整库检索仍可截取展示', async (t) => {
  const { item, reply } = formats.ragflow
  const text = '📚'.repeat(800)
  let chunks = Array(4).fill({ ...item, content: text })
  const { connection, requests } = await stub(t, 'ragflow', (r) => r.end(JSON.stringify(reply(chunks))))
  assert.deepEqual(
    await searchDocuments(connection, query, ['doc'], signal),
    Array(4).fill({ ...expected, text }),
  )
  chunks.push(item)
  await assert.rejects(searchDocuments(connection, query, ['doc'], signal), failure('UPSTREAM_INVALID'))
  chunks = [{ ...item, content: text + 'x' }]
  await assert.rejects(searchDocuments(connection, query, ['doc'], signal), failure('UPSTREAM_INVALID'))
  assert.deepEqual(await search(connection, query, signal), [{ ...expected, text }])
  assert.equal(requests.length, 4)
})

test('Dify 校验文档与片段的一致性、停用和问答类型', async (t) => {
  const { item, reply } = formats.dify
  let segment: unknown = { ...item.segment, answer: '补充', disabled_at: null }
  const { connection } = await stub(t, 'dify', (r) => r.end(JSON.stringify(reply([{ ...item, segment }]))))
  assert.deepEqual(await search(connection, query, signal), [{ ...expected, text: '正文\n补充' }])
  for (const extra of [
    { enabled: false },
    { enabled: true, disabled_at: 1724950290 },
    { document: { id: 'unknown' } },
    { document: { dataset_id: 'other' } },
  ]) {
    segment = { ...item.segment, ...extra }
    await assert.rejects(probe(connection, signal), failure('SOURCE_MISMATCH'))
  }
  segment = { ...item.segment, document: null }
  await assert.rejects(probe(connection, signal), failure('UPSTREAM_INVALID'))
  segment = { ...item.segment, document_id: undefined }
  await assert.rejects(probe(connection, signal), failure('UPSTREAM_INVALID'))
})

test('FastGPT 合并问答但不合计多路分数，完整校验明细并拒绝缺失的来源', async (t) => {
  const { item, reply } = formats.fastgpt
  let record: unknown = {
    ...item,
    a: '补充',
    indexStatus: 'indexed',
    score: [...item.score, { type: 'rrf', index: 1, value: 0.8 }],
  }
  const { connection } = await stub(t, 'fastgpt', (r) => r.end(JSON.stringify(reply([record]))))
  assert.deepEqual(await search(connection, query, signal), [{ ...expected, text: '正文\n补充' }])
  record = { ...item, score: [...item.score, {}] }
  await assert.rejects(probe(connection, signal), failure('UPSTREAM_INVALID'))
  record = { ...item, indexStatus: 'rebuildIndexFailed' }
  await assert.rejects(probe(connection, signal), failure('SOURCE_MISMATCH'))
  record = { ...item, datasetId: undefined }
  await assert.rejects(probe(connection, signal), failure('SOURCE_MISMATCH'))
})

test('通用检索 API 要求 v1，协议版本错误在内层范围核验前拒绝', async (t) => {
  const { connection } = await stub(t, 'knowledge-api', (r) =>
    r.end(JSON.stringify({ version: 2, items: [], data: { datasetId: 'other' } })),
  )
  await assert.rejects(probe(connection, signal), failure('UPSTREAM_INVALID'))
})

test('上游错误分类、重定向及拒绝后不重试，不向调用方暴露响应内容', async (t) => {
  let status = 200
  let body: unknown
  const { connection, requests } = await stub(t, 'fastgpt', (r) => {
    r.writeHead(status, { Location: '/unapproved' })
    r.end(JSON.stringify(body))
  })
  const errors = [
    [401, 'CAPABILITY_UNAVAILABLE'],
    [403, 'CAPABILITY_UNAVAILABLE'],
    [429, 'RATE_LIMITED'],
    [408, 'UPSTREAM_TIMEOUT'],
    [504, 'UPSTREAM_TIMEOUT'],
    [500, 'CAPABILITY_UNAVAILABLE'],
    [307, 'CAPABILITY_UNAVAILABLE'],
  ] as const
  for (const [code, message] of errors) {
    body = { message: token, code }
    status = code
    await assert.rejects(search(connection, query, signal), failure(message))
    status = 200
    await assert.rejects(probe(connection, signal), failure(message))
  }
  assert.equal(requests.length, errors.length * 2)
  assert(requests.every(({ url }) => url === formats.fastgpt.url))
})

test('已撤销时不外发、在途取消与响应流超时均不交付片段', async (t) => {
  const cancelled = new AbortController()
  let started!: () => void
  const receiving = new Promise<void>((resolve) => {
    started = resolve
  })
  const { connection, requests } = await stub(t, 'dify', (r) => {
    r.write('{"records":[')
    started()
  })
  await assert.rejects(search(connection, query, AbortSignal.abort()), failure('CAPABILITY_UNAVAILABLE'))
  assert.equal(requests.length, 0)
  const pending = search(connection, query, cancelled.signal)
  await receiving
  cancelled.abort()
  await assert.rejects(pending, failure('CAPABILITY_UNAVAILABLE'))
  await assert.rejects(search({ ...connection, timeoutMs: 100 }, query, signal), failure('UPSTREAM_TIMEOUT'))
  assert.equal(requests.length, 2)
})

test('对实际收到的字节限长并校验 UTF-8，不能由声明大小或特殊字符绕过', async (t) => {
  let raw: Buffer
  const { connection } = await stub(t, 'knowledge-api', (r) => {
    r.write(raw.subarray(0, 5))
    r.end(raw.subarray(5))
  })
  const body = JSON.stringify({ version: 1, items: [expected] })
  const exact = Buffer.from(body + ' '.repeat(1048576 - Buffer.byteLength(body)))
  raw = exact
  assert.deepEqual(await search(connection, query, signal), [expected])
  const malformed = Buffer.from(body)
  malformed[malformed.indexOf('正文')] = 0xff
  for (const response of [
    Buffer.concat([exact, Buffer.of(32)]),
    malformed,
    Buffer.from('[]'),
    Buffer.from('{'),
    Buffer.from('{"version":1,"datasetId":"other","dataset\\u0049d":"' + dataset + '","items":[]}'),
  ]) {
    raw = response
    await assert.rejects(search(connection, query, signal), failure('UPSTREAM_INVALID'))
  }
})

test('双端拒绝嵌套重名键、过深容器及异常数字，字符串按 JSON 转义解码', () => {
  const sample = [
    { a: '" : []', p: { a: '3e+' }, b: 2 },
    { a: '\\', q: '\t\n' },
  ]
  assert.deepEqual(parseStrict('\uFEFF' + JSON.stringify(sample)), sample)
  assert.deepEqual(parseStrict('{"x": {"key": "a"},"key": 0, "list": [{"key":"b"}]}'), {
    x: { key: 'a' },
    key: 0,
    list: [{ key: 'b' }],
  })
  for (const raw of [
    '{"x":[{"a":1,"a":2}]}',
    '{"d":1,"\\u0064"\t: 2}',
    '{"__proto__": {}, "__proto__": {}}',
    '{"x":1}{"x":2}',
    '{"x":"bad\\',
    '['.repeat(65) + ']'.repeat(65),
    '2'.repeat(101),
  ])
    assert.throws(() => parseStrict(raw))
  assert.doesNotThrow(() => parseStrict('['.repeat(64) + ']'.repeat(64)))
})

test('片段和标题按 Unicode 码点截断，异常标识、空正文及分数错型拒绝整次结果', async (t) => {
  let item: unknown
  const { connection } = await stub(t, 'knowledge-api', (r) =>
    r.end(JSON.stringify({ version: 1, items: [item] })),
  )
  item = { ...expected, title: '📚'.repeat(123), text: '𠮷'.repeat(801) }
  assert.deepEqual(await search(connection, query, signal), [
    { ...expected, title: '📚'.repeat(120), text: '𠮷'.repeat(800) },
  ])
  for (const invalid of [
    { documentId: 1 },
    { documentId: 'd'.repeat(161) },
    { chunkId: ' ' },
    { text: '' },
    { text: '\ud800' },
    { score: '0.9' },
    { score: null },
  ]) {
    item = { ...expected, ...invalid }
    await assert.rejects(search(connection, query, signal), failure('UPSTREAM_INVALID'))
  }
})
