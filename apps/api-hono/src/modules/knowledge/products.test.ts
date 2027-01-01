import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import test, { type TestContext } from 'node:test'
import { Failure } from '../core/public.ts'
import type { ModelTarget } from '../model/public.ts'
import { packageDigests, retrieve } from './products.ts'

const dataset = '507f1f77bcf86cd799439011'
const query = '请核对文档'
const expected = { documentId: 'doc', chunkId: 'part', title: '标题', text: '正文', score: 0.9 }
const token = 'local-adapter-proof-'.repeat(2)

type Reply = (response: ServerResponse) => void
async function stub(t: TestContext, kind: string, reply: Reply) {
  const requests: { url: string; method?: string; auth?: string; body: unknown }[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const part of req) body += part
    requests.push({
      url: req.url ?? '',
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
  const connection: ModelTarget = { kind, token, baseUrl: url, timeoutMs: 3000, unitE8: 0 }
  return { connection, requests }
}

function failure(code: string) {
  return (error: unknown) => error instanceof Failure && error.code === code && error.message === code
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
}

async function search(target: ModelTarget) {
  return (await retrieve(target, dataset, { query })).hits
}

test('安装清单只声明三个产品，未安装的适配包不发请求', async (t) => {
  assert.deepEqual([...packageDigests().keys()], ['ragflow', 'dify', 'fastgpt'])
  const { connection, requests } = await stub(t, 'ragflow', (r) => r.end('{}'))
  for (const kind of ['unknown', 'constructor', 'toString'])
    await assert.rejects(search({ ...connection, kind }), failure('CAPABILITY_UNAVAILABLE'))
  assert.equal(requests.length, 0)
})

for (const provider of ['ragflow', 'dify', 'fastgpt'] as const) {
  const { url, payload, reply, item, foreign } = formats[provider]
  test(provider + ' · 保留代理前缀和引用，区分无命中与越界', async (t) => {
    let records: unknown[] = [item]
    const { connection, requests } = await stub(t, provider, (r) => r.end(JSON.stringify(reply(records))))
    assert.deepEqual(await search(connection), [expected])
    assert.deepEqual(requests, [
      {
        method: 'POST',
        url,
        auth: 'Bearer ' + token,
        body: payload(query),
      },
    ])
    records = []
    assert.deepEqual(await search(connection), [])
    records = [item, item, item, item, item]
    assert.deepEqual(await search(connection), Array(4).fill(expected))
    records[4] = foreign
    await assert.rejects(search(connection), failure('SOURCE_MISMATCH'))
    records = [item, null]
    await assert.rejects(search(connection), failure('UPSTREAM_INVALID'))
    assert.equal(requests.length, 5)
  })
}

test('整库检索核对回显范围和 RAGFlow 聚合，空结果也不能接受异库证据', async (t) => {
  let body: unknown
  const { connection, requests } = await stub(t, 'ragflow', (r) => r.end(JSON.stringify(body)))
  body = { code: 0, data: { chunks: [], dataset_ids: [dataset], doc_aggs: [{ dataset_id: dataset }] } }
  assert.deepEqual(await search(connection), [])
  const cases = [
    ['ragflow', { code: 0, data: { chunks: [], dataset_ids: [dataset, 'foreign'] } }],
    ['ragflow', { code: 0, data: { chunks: [], doc_aggs: [{ dataset_id: 'foreign' }] } }],
    ['fastgpt', { code: 200, data: { list: [], scope: { datasetIds: ['foreign'] } } }],
  ] as const
  for (const [provider, value] of cases) {
    body = value
    await assert.rejects(search({ ...connection, kind: provider }), failure('SOURCE_MISMATCH'))
  }
  assert.equal(requests.length, 1 + cases.length)
})

test('Dify 校验文档与片段的一致性、停用和问答类型', async (t) => {
  const { item, reply } = formats.dify
  let segment: unknown = { ...item.segment, answer: '补充', disabled_at: null }
  const { connection } = await stub(t, 'dify', (r) => r.end(JSON.stringify(reply([{ ...item, segment }]))))
  assert.deepEqual(await search(connection), [{ ...expected, text: '正文\n补充' }])
  for (const extra of [
    { enabled: false },
    { enabled: true, disabled_at: 1724950290 },
    { document: { id: 'unknown' } },
    { document: { dataset_id: 'other' } },
  ]) {
    segment = { ...item.segment, ...extra }
    await assert.rejects(search(connection), failure('SOURCE_MISMATCH'))
  }
  segment = { ...item.segment, document: null }
  await assert.rejects(search(connection), failure('UPSTREAM_INVALID'))
  segment = { ...item.segment, document_id: undefined }
  await assert.rejects(search(connection), failure('UPSTREAM_INVALID'))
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
  assert.deepEqual(await search(connection), [{ ...expected, text: '正文\n补充' }])
  record = { ...item, score: [...item.score, {}] }
  await assert.rejects(search(connection), failure('UPSTREAM_INVALID'))
  record = { ...item, indexStatus: 'rebuildIndexFailed' }
  await assert.rejects(search(connection), failure('SOURCE_MISMATCH'))
  record = { ...item, datasetId: undefined }
  await assert.rejects(search(connection), failure('SOURCE_MISMATCH'))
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
    await assert.rejects(search(connection), failure(message))
    status = 200
    await assert.rejects(search(connection), failure('UPSTREAM_INVALID'))
  }
  assert.equal(requests.length, errors.length * 2)
  assert(requests.every(({ url }) => url === formats.fastgpt.url))
})

test('响应流超时不交付片段，也不重试', async (t) => {
  const { connection, requests } = await stub(t, 'dify', (r) => r.write('{"records":['))
  await assert.rejects(search({ ...connection, timeoutMs: 300 }), failure('UPSTREAM_TIMEOUT'))
  assert.equal(requests.length, 1)
})

test('对实际收到的字节限长并校验 UTF-8，不能由声明大小或特殊字符绕过', async (t) => {
  let raw: Buffer
  const { connection } = await stub(t, 'ragflow', (r) => {
    r.write(raw.subarray(0, 5))
    r.end(raw.subarray(5))
  })
  const body = JSON.stringify(formats.ragflow.reply([formats.ragflow.item]))
  const exact = Buffer.from(body + ' '.repeat(1048576 - Buffer.byteLength(body)))
  raw = exact
  assert.deepEqual(await search(connection), [expected])
  const malformed = Buffer.from(body)
  malformed[malformed.indexOf('正文')] = 0xff
  for (const response of [
    Buffer.concat([exact, Buffer.of(32)]),
    malformed,
    Buffer.from('[]'),
    Buffer.from('{'),
    Buffer.from('{"code":0,"data":{"chunks":[]},"datasetId":"other","dataset\\u0049d":"' + dataset + '"}'),
  ]) {
    raw = response
    await assert.rejects(search(connection), failure('UPSTREAM_INVALID'))
  }
})

test('检索响应按对象核对重名字段、容器深度和数字长度', async (t) => {
  const { item, reply } = formats.ragflow
  const body = JSON.stringify(reply([item]))
  const withMeta = (meta: string) => '{"meta":' + meta + ',' + body.slice(1)
  const nested = (depth: number) => '['.repeat(depth) + ']'.repeat(depth)
  let raw = withMeta(nested(63))
  const { connection } = await stub(t, 'ragflow', (r) => r.end(raw))
  assert.deepEqual(await search(connection), [expected])
  raw = '\uFEFF' + withMeta(JSON.stringify([{ key: '" : []' }, { key: '\\' }]))
  assert.deepEqual(await search(connection), [expected])
  for (const invalid of [
    withMeta('[{"key":1,"\\u006bey":2}]'),
    withMeta('{"__proto__":{},"__proto__":{}}'),
    withMeta(nested(64)),
    withMeta('2'.repeat(101)),
    withMeta('1e999'),
    body + '{}',
  ]) {
    raw = invalid
    await assert.rejects(search(connection), failure('UPSTREAM_INVALID'))
  }
})

test('片段和标题按 Unicode 码点截断，异常标识、空正文及分数错型拒绝整次结果', async (t) => {
  let item: unknown
  const { connection } = await stub(t, 'ragflow', (r) => r.end(JSON.stringify(formats.ragflow.reply([item]))))
  item = { ...formats.ragflow.item, document_keyword: '📚'.repeat(123), content: '𠮷'.repeat(801) }
  assert.deepEqual(await search(connection), [
    { ...expected, title: '📚'.repeat(120), text: '𠮷'.repeat(800) },
  ])
  for (const invalid of [
    { document_id: 1 },
    { document_id: 'd'.repeat(161) },
    { id: ' ' },
    { content: '' },
    { content: '\ud800' },
    { similarity: '0.9' },
    { similarity: null },
  ]) {
    item = { ...formats.ragflow.item, ...invalid }
    await assert.rejects(search(connection), failure('UPSTREAM_INVALID'))
  }
})
