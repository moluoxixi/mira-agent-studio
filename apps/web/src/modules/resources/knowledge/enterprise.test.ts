import test from 'node:test'
import assert from 'node:assert/strict'
import { readSourceStatus, readSearchPage, search } from './enterprise.ts'

const active = {
  state: 'ready',
  revision: 2,
  sourceId: 'handbook',
  bindingId: 'bind',
  provider: 'ragflow',
  canBrowse: true,
}
test('T05 | 按原号核对搜寻，并只交付对应引用的现权原文', async (t) => {
  const requests: unknown[] = []
  let wrong = false
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    requests.push({ path, input: JSON.parse(String(init.body)) })
    if (path === '/api/v1/knowledge/search')
      return Response.json({ items: [{ citationId: 'mine', text: '旧快照' }] })
    return Response.json({
      citationId: wrong ? 'another' : 'mine',
      text: '已核对',
      documentId: 'doc',
      chunkId: 'c',
      title: '手册',
    })
  })
  const lookup = () => search('origin', { query: '报销', expectedRevision: 2 }, new AbortController().signal)
  assert.equal((await lookup())[0].text, '已核对')
  assert.deepEqual(requests, [
    { path: '/api/v1/knowledge/search', input: { query: '报销', expectedRevision: 2, requestId: 'origin' } },
    { path: '/api/v1/knowledge/citation', input: { citationId: 'mine' } },
  ])
  wrong = true
  await assert.rejects(lookup(), /引用/)
})
test('T05 | 不把缺页、错页、FastGPT 不支持分页显示为空结果', () => {
  assert.throws(() => readSourceStatus({ ...active, provider: 'fastgpt' }))
  assert.throws(() => readSourceStatus({ ...active, revision: 0 }))
  assert.throws(() => readSearchPage({ page: 3, more: false, items: [] }, 2))
  assert.throws(() => readSearchPage({ page: 2, more: false }, 2))
  assert.equal(readSearchPage({ page: 2, more: false, items: [] }, 2).items.length, 0)
})
