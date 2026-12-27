import test from 'node:test'
import assert from 'node:assert/strict'
import { readSourceStatus, readSearchPage, retrieve, type Call } from './enterprise.ts'

const active = {
  state: 'ready',
  revision: 2,
  sourceId: 'handbook',
  bindingId: 'bind',
  provider: 'ragflow',
  canBrowse: true,
}
test('T05 | 按原号核对搜寻，并只交付对应引用的现权原文', async () => {
  const requests: unknown[] = []
  let wrong = false
  const call: Call = async <T>(path: string, input?: Record<string, unknown>) => {
    requests.push({ path, input })
    if (path === 'knowledge/search') return { items: [{ citationId: 'mine', text: '旧快照' }] } as T
    return { citationId: wrong ? 'another' : 'mine', text: '已核对' } as T
  }
  const status = readSourceStatus(active)
  const search = () => retrieve(call, status, '  报销  ', new AbortController().signal, 'origin')
  assert.equal((await search())[0].text, '已核对')
  assert.deepEqual(requests, [
    { path: 'knowledge/search', input: { query: '报销', expectedRevision: 2, requestId: 'origin' } },
    { path: 'knowledge/citation', input: { citationId: 'mine' } },
  ])
  wrong = true
  await assert.rejects(search(), /引用/)
})
test('T05 | 不把缺页、错页、FastGPT 不支持分页显示为空结果', () => {
  assert.throws(() => readSourceStatus({ ...active, provider: 'fastgpt' }))
  assert.throws(() => readSourceStatus({ ...active, revision: 0 }))
  assert.throws(() => readSearchPage({ page: 3, more: false, items: [] }, 2))
  assert.throws(() => readSearchPage({ page: 2, more: false }, 2))
  assert.equal(readSearchPage({ page: 2, more: false, items: [] }, 2).items.length, 0)
})
