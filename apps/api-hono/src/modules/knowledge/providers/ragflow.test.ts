import assert from 'node:assert/strict'
import test from 'node:test'
import { ProviderError } from './contract.ts'
import { filteredRagflow, ragflow } from './ragflow.ts'

const dataset = 'manuals'
const item = { id: 'part', document_id: 'doc', dataset_id: dataset, content: '正文' }
const selected = filteredRagflow(['doc'])

test('RAGFlow 专用索引固定 1–100 个获准文档，不改变整库请求', () => {
  const ids = ['doc', ...Array.from({ length: 99 }, (_, i) => 'key_' + i)]
  const adapter = filteredRagflow(ids)
  const original = ids.slice()
  ids[0] = 'changed'
  assert.deepEqual(adapter.request(dataset, '核对'), {
    ...ragflow.request(dataset, '核对'),
    document_ids: original,
    include_knowledge_compilation: false,
  })
  assert.deepEqual(adapter.read({ code: 0, data: { chunks: [], doc_aggs: [] } }, dataset), [])
  for (const invalid of [[], ['doc', 'doc'], [' '], ['d/0'], ['d'.repeat(97)], [...ids, 'extra']])
    assert.throws(() => filteredRagflow(invalid), ProviderError)
})

test('RAGFlow 专用索引完整检查第 5 条以后及文档聚合和编译来源，越界整批拒绝', () => {
  const foreign = { ...item, dataset_id: 'other' }
  const more = { ...item, document_id: 'unlisted' }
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
  for (const data of outOfScope)
    assert.throws(() => selected.read({ code: 0, data }, dataset), { code: 'SOURCE_MISMATCH' })
})

test('RAGFlow 专用索引拒绝截断，整库展示保留 4 条和 800 码点上限', () => {
  const text = '📚'.repeat(800)
  const chunks = Array(4).fill({ ...item, content: text })
  const response = { code: 0, data: { chunks } }
  assert.equal(selected.read(response, dataset).length, 4)
  chunks.push(item)
  assert.throws(() => selected.read(response, dataset), { code: 'UPSTREAM_INVALID' })
  assert.equal(ragflow.read(response, dataset).length, 4)
  const long = { code: 0, data: { chunks: [{ ...item, content: text + 'x' }] } }
  assert.throws(() => selected.read(long, dataset), { code: 'UPSTREAM_INVALID' })
  assert.equal(ragflow.read(long, dataset)[0].text, text)
})
