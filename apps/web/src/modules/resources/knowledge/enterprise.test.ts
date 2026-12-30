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
test('T05 | 批量核对最多四条引用，不接受缺行、错序、重复项和旧正文', async (t) => {
  const ids = ['z', 'b', 'c', 'a']
  let refs = ids
  let items = ids.map((citationId) => ({
    citationId,
    title: '现权',
    text: citationId,
    documentId: 'doc',
    chunkId: citationId,
    score: 1,
  }))
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    calls.push(path)
    if (path.endsWith('/search'))
      return Response.json({ items: refs.map((citationId) => ({ citationId, text: '旧快照' })) })
    assert.deepEqual(JSON.parse(String(init.body)), { citationIds: ids, basisId: 'desk' })
    return Response.json({ items })
  })
  const read = () => search('query', { lookupOnly: true }, new AbortController().signal, 'desk')
  assert.deepEqual(await read(), items)
  assert.deepEqual(calls, ['/api/v1/knowledge/search', '/api/v1/knowledge/citation'])
  items = items.toReversed()
  await assert.rejects(read(), /引用/)
  items.pop()
  await assert.rejects(read(), /引用/)
  for (refs of [['a', 'a'], [...ids, 'extra'], ['bad/']]) await assert.rejects(read(), /引用/)
  refs = []
  assert.deepEqual(await read(), [])
  assert.equal(calls.filter((s) => s.endsWith('/citation')).length, 3)
})

test('T05 | 不把缺页、错页、FastGPT 不支持分页显示为空结果', () => {
  assert.throws(() => readSourceStatus({ ...active, provider: 'fastgpt' }))
  assert.throws(() => readSourceStatus({ ...active, revision: 0 }))
  assert.throws(() => readSearchPage({ page: 3, more: false, items: [] }, 2))
  assert.throws(() => readSearchPage({ page: 2, more: false }, 2))
  assert.equal(readSearchPage({ page: 2, more: false, items: [] }, 2).items.length, 0)
})
