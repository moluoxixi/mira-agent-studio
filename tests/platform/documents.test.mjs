import assert from 'node:assert/strict'
import test from 'node:test'
import { backends, fixture, user, mapping, hit } from './fixture.mjs'

const page = { page: 1, expectedRevision: 1 }
const parts = { ...page, documentId: 'doc-1', documentPage: 1 }
const bind = { sourceId: 'guide', requestId: 'initial' }
const providerPage = (rag, dataset, doc, rows, total = rows.length) =>
  rag
    ? {
        code: 0,
        data: {
          total,
          ...(doc ? { doc: { id: doc, dataset_id: dataset, status: '1' }, chunks: rows } : { docs: rows }),
        },
      }
    : { page: 1, total, data: rows }

for (const backend of backends) {
  for (const provider of ['ragflow', 'dify']) {
    test(backend + ' | ' + provider + ' 文档和原文片段按授权、状态、来源与分页范围交付', async (t) => {
      const f = await fixture(t, backend)
      const { config, ok, reject, requests } = f
      const { dataset } = (config.sources[0] = mapping('north', provider, f.upstream, { browse: true }))
      config.actors.push(
        user('north', 'ADMIN'),
        user('north', 'READ', 'member', false),
        user('north', 'NO', 'denied', false, false),
      )
      const rag = provider === 'ragflow'
      const main = {
        id: 'doc-1',
        name: '请假办法',
        dataset_id: dataset,
        status: '1',
        chunk_count: 3,
        enabled: true,
        indexing_status: 'completed',
      }
      const documents = [
        main,
        { ...main, id: 'doc-2', status: '0', enabled: false },
        { ...main, id: 'doc-3', chunk_count: 0, indexing_status: 'indexing' },
      ]
      const first = {
        id: 'p1',
        content: '申请年假',
        enabled: true,
        status: 'completed',
        available: true,
        dataset_id: dataset,
        document_id: 'doc-1',
      }
      const chunks = [
        first,
        { ...first, id: 'p2', available: false, enabled: false },
        { ...first, id: 'p3', content: '📎'.repeat(4001) },
      ]
      f.setProvider(({ method, path }) => {
        if (method === 'POST') return { response: hit(provider, dataset) }
        const doc = path.includes('/doc-1/') ? 'doc-1' : undefined
        return { response: providerPage(rag, dataset, doc, doc ? chunks : documents, doc ? 3 : 13) }
      })
      await f.start()
      assert.equal((await ok('bind', bind)).canBrowse, true)
      assert.equal((await ok('status', {}, 'NO')).canBrowse, undefined)
      const n = requests.length
      await reject(403, 'FORBIDDEN', 'documents', page, 'NO')
      for (const invalid of [
        { page: 0 },
        { ...page, page: 10001 },
        { ...page, page: 1.5 },
        { ...page, scope: 'other' },
        { page: 1 },
      ]) {
        await reject(400, 'INVALID_REQUEST', 'documents', invalid, 'READ')
      }
      await reject(400, 'INVALID_REQUEST', 'chunks', { ...parts, documentId: '../secret' })
      await reject(409, 'RECONFIRM_REQUIRED', 'documents', { ...page, expectedRevision: 2 })
      assert.equal(requests.length, n)
      const docs = await ok('documents', page, 'READ')
      assert.deepEqual(docs, {
        items: [
          { id: 'doc-1', title: main.name, ready: true },
          { id: 'doc-3', title: main.name, ready: false },
        ],
        page: 1,
        more: true,
      })
      const base = (rag ? '/api/v1' : '/v1') + '/datasets/' + dataset + '/documents'
      const suffix = '?page=1&' + (rag ? 'page_size' : 'limit') + '=12'
      assert.equal(requests.at(-1).path, base + suffix)
      for (const id of ['doc-2', 'doc-3', 'alien'])
        await reject(404, 'NOT_VISIBLE', 'chunks', { ...parts, documentId: id }, 'READ')
      assert.ok(
        requests
          .slice(n)
          .every((req) => req.method === 'GET' && req.path === base + suffix && req.body === null),
      )
      const view = await ok('chunks', parts, 'READ')
      assert.deepEqual(view, {
        items: [
          { id: 'p1', text: first.content, truncated: false },
          { id: 'p3', text: '📎'.repeat(4000), truncated: true },
        ],
        page: 1,
        more: false,
      })
      assert.equal(requests.at(-1).path, base + '/doc-1/' + (rag ? 'chunks' : 'segments') + suffix)
      assert.equal(requests.at(-1).auth, 'Bearer ' + f.env.SECRET_NORTH)
      first.document_id = 'foreign'
      await reject(409, 'SOURCE_MISMATCH', 'chunks', parts)
      main.dataset_id = 'foreign'
      await reject(409, 'SOURCE_MISMATCH', 'documents', page)
      main.dataset_id = dataset
      documents.push({ ...main })
      await reject(502, 'UPSTREAM_INVALID', 'documents', page)
      documents.pop()
      let change = true
      f.setProvider(() => {
        if (change) {
          change = false
          config.actors[1].read = false
          f.save()
        }
        return { response: providerPage(rag, dataset, undefined, documents) }
      })
      await reject(403, 'FORBIDDEN', 'chunks', parts, 'READ')
      assert.equal(requests.at(-1).path, base + suffix)
      config.actors[1].read = true
      f.save()
      f.sql(
        (db) => db.prepare("UPDATE m_knowledge_grant SET expires_ms=1 WHERE principal_id='member'").run(),
        false,
      )
      const status = await ok('status', {}, 'READ')
      assert.equal(status.canSearch, false)
      assert.equal(status.canBrowse, undefined)
      await reject(403, 'FORBIDDEN', 'documents', page, 'READ')
      await reject(403, 'FORBIDDEN', 'search', { query: '年假' }, 'READ')
    })
  }
  test(backend + ' | 检索授权不会自动开放文档浏览，产品目录不提供自建库和通用 API', async (t) => {
    const f = await fixture(t, backend)
    f.config.actors.push(user('org', 'ADMIN'))
    const src = mapping('org', 'ragflow', f.upstream)
    f.config.sources.push(src)
    f.setProvider(() => ({ response: hit('ragflow', src.dataset) }))
    const base = await f.start()
    assert.equal((await fetch(base + '/')).status, 404)
    assert.deepEqual((await f.ok('catalog')).providers, ['ragflow', 'dify', 'fastgpt'])
    await f.ok('bind', bind)
    await f.reject(403, 'FORBIDDEN', 'documents', page)
    await f.reject(403, 'FORBIDDEN', 'chunks', parts)
    assert.equal(f.requests.length, 1)
    await f.stop()
    for (const removed of ['managed', 'knowledge-api'])
      await f.refuseStart(backend, { MIRA_KB_PACKAGES: removed })
  })
}
