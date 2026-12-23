import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fixture, backends, products, user, mapping, hit, outbound } from './fixture.mjs'

const bind = { sourceId: 'guide', requestId: 'first' }
const unavailable = [503, 'CAPABILITY_UNAVAILABLE']
const invisible = [404, 'NOT_VISIBLE']
const forbidden = [403, 'FORBIDDEN']
const invalid = [400, 'INVALID_REQUEST']
const question = { query: '如何开单？' }
const probe = 'mira-connectivity-probe'

async function matrix(t, backend) {
  const f = await fixture(t, backend)
  const { config, env, requests, ok, reject } = f
  for (const [i, provider] of products.entries()) {
    const tenant = 'org' + i
    config.actors.push(
      user(tenant, 'ADMIN' + i),
      user(tenant, 'READER' + i, 'reader', false),
      user(tenant, 'MEMBER' + i, 'limited', false, false),
    )
    config.sources.push(mapping(tenant, provider, f.upstream))
  }
  f.setProvider(({ auth }) => {
    const s = config.sources.find((source) => auth === 'Bearer ' + env[source.tokenEnv])
    return { response: hit(s.provider, s.dataset) }
  })
  await f.start()
  const trace = []
  const receipts = []
  await reject(401, 'UNAUTHENTICATED', 'status', {}, null)
  await reject(401, 'UNAUTHENTICATED', 'status', {}, 'INVALID')
  await reject(...invalid, 'search', { query: 'question', tenant: 'org1' }, 'ADMIN0')
  await reject(...invalid, 'search', '{"query":"1","query":"2"}', 'ADMIN0', true)
  await reject(...invalid, 'search', { query: 'a'.repeat(33000) }, 'ADMIN0')
  await reject(...invalid, 'bind', { sourceId: 'guide', requestId: null }, 'ADMIN0')
  await reject(...invalid, 'bind', { ...bind, provider: 'dify' }, 'ADMIN0')
  await reject(...invalid, 'search', { query: '  ' }, 'ADMIN0')
  await reject(...invalid, 'search', { query: '\0' }, 'ADMIN0')
  await reject(...unavailable, 'search', question, 'ADMIN0')
  assert.equal(requests.length, 0)
  for (const [i, provider] of products.entries()) {
    const admin = 'ADMIN' + i,
      reader = 'READER' + i,
      limited = 'MEMBER' + i
    const src = config.sources[i]
    const before = requests.length
    const actor = await ok('/api/v1/session', {}, admin)
    assert.deepEqual(actor, {
      tenant: src.tenant,
      team: 'sales',
      actor: 'operator',
      backend,
      admin: true,
      read: true,
    })
    assert.deepEqual(await ok('status', {}, reader), { state: 'unbound', revision: 0 })
    assert.deepEqual(await ok('catalog', {}, admin), {
      providers: products,
      sources: [{ sourceId: 'guide', provider }],
    })
    for (const op of ['catalog', 'probe', 'bind', 'repair', 'disable']) {
      await reject(...forbidden, op, op === 'bind' ? bind : {}, reader)
    }
    await reject(...invisible, 'probe', { sourceId: 'missing' }, admin)
    assert.equal(requests.length, before)
    const p = await ok('probe', { sourceId: 'guide' }, admin)
    assert.match(p.confirmation, /^[a-f0-9]{64}$/)
    assert.deepEqual(p, { sourceId: 'guide', provider, ok: true, confirmation: p.confirmation })
    const [first, ...others] = await Promise.all(Array.from({ length: 4 }, () => ok('bind', bind, admin)))
    for (const res of others) assert.deepEqual(res, first)
    const { bindingId, ...status } = first
    assert.match(bindingId, /^[a-zA-Z0-9_-]{1,96}$/)
    assert.deepEqual(status, { state: 'ready', provider, revision: 1, sourceId: 'guide' })
    assert.deepEqual(await ok('status', {}, reader), first)
    await reject(409, 'SUBMISSION_CONFLICT', 'bind', { ...bind, sourceId: 'missing' }, admin)
    await reject(409, 'SOURCE_LOCKED', 'bind', { ...bind, requestId: 'again' }, admin)
    await reject(...forbidden, 'search', question, limited)
    assert.equal(requests.length, before + 2)
    const res = await ok('search', question, reader)
    assert.equal(res.items.length, 1)
    const [item] = res.items
    const { citationId, ...excerpt } = item
    assert.match(citationId, /^[a-zA-Z0-9_-]{1,96}$/)
    assert.deepEqual(excerpt, {
      title: '使用指南',
      text: '只读片段',
      documentId: 'manual',
      chunkId: 'part-1',
      score: 0.92,
    })
    assert.deepEqual(await ok('citation', { citationId }, reader), item)
    await reject(...invisible, 'citation', { citationId }, admin)
    await reject(...forbidden, 'citation', { citationId }, limited)
    if (i > 0) await reject(...invisible, 'citation', { citationId: receipts[0].citationId }, reader)
    receipts.push(item)
    const sent = requests.slice(before)
    assert.equal(sent.length, 3)
    for (const [n, record] of sent.entries()) {
      assert.equal(record.auth, 'Bearer ' + env[src.tokenEnv])
      assert.equal(record.method, 'POST')
      assert.deepEqual(
        [record.path, record.body],
        outbound(provider, src.dataset, n === 2 ? question.query : probe),
      )
    }
    trace.push({ status, excerpt, send: sent.map(({ path, body }) => ({ path, body })) })
  }
  const stats = f.sql((db) =>
    ['m_kb_binding', 'm_kb_scope', 'm_kb_access', 'm_content', 'm_knowledge_use', 'm_citation'].map(
      (name) => db.prepare('SELECT count(*) n FROM ' + name).get().n,
    ),
  )
  assert.deepEqual(stats, Array(6).fill(products.length))
  await f.stop()
  const bytes = readFileSync(f.database)
  for (const sensitive of [env.ADMIN0, env.SECRET_ORG0, env.MIRA_TEST_DATA_KEY, '只读片段', question.query])
    assert.equal(bytes.includes(sensitive), false)
  await f.start()
  for (const [i, item] of receipts.entries()) {
    assert.deepEqual(await ok('citation', { citationId: item.citationId }, 'READER' + i), item)
    assert.equal((await ok('bind', bind, 'ADMIN' + i)).revision, 1)
  }
  assert.equal(requests.length, products.length * 3)
  return trace
}
test(
  'PF01–07 | 两端 × 三种知识库各自满足预期，并保持可见结果与实际查询一致',
  { timeout: 100000 },
  async (t) => {
    const a = await matrix(t, 'nest')
    const b = await matrix(t, 'java')
    assert.deepEqual(a, b)
  },
)

for (const backend of backends) {
  test(backend + ' | 不换源、停用保留占用、修复复核来源、修订与引用', async (t) => {
    const f = await fixture(t, backend)
    const { config, ok, reject, requests } = f
    config.actors.push(user('north', 'ADMIN'), user('south', 'OTHER'))
    const original = mapping('north', 'dify', f.upstream)
    config.sources.push(
      original,
      { ...original, id: 'alias', proof: 'second' },
      { ...original, id: 'changed', provider: 'fastgpt', dataset: 'different' },
      mapping('south', 'ragflow', f.upstream, { scopes: ['other', ...original.scopes] }),
    )
    f.setProvider(() => ({ response: hit('dify', original.dataset) }))
    await f.start()
    const initial = await ok('bind', bind)
    assert.deepEqual(
      (await ok('catalog')).sources.map((s) => s.sourceId),
      ['alias', 'guide'],
    )
    const { citationId } = (await ok('search', question)).items[0]
    await reject(409, 'SOURCE_MISMATCH', 'probe', { sourceId: 'changed' })
    await reject(409, 'SOURCE_MISMATCH', 'repair', { sourceId: 'changed', revision: 1 })
    await reject(409, 'RECONFIRM_REQUIRED', 'disable', { revision: 2 })
    assert.deepEqual(await ok('disable', { revision: 1 }), { ...initial, state: 'offline', revision: 2 })
    assert.deepEqual(await ok('bind', bind), initial)
    assert.equal((await ok('status')).state, 'offline')
    await reject(...unavailable, 'search', question)
    await reject(...invisible, 'citation', { citationId })
    await reject(409, 'SCOPE_CONFLICT', 'bind', bind, 'OTHER')
    await reject(409, 'SOURCE_LOCKED', 'bind', { sourceId: 'changed', requestId: 'next' })
    await reject(409, 'RECONFIRM_REQUIRED', 'repair', { sourceId: 'alias', revision: 1 })
    assert.equal(requests.length, 2)
    const renewed = await ok('repair', { sourceId: 'alias', revision: 2 })
    assert.deepEqual(renewed, { ...initial, sourceId: 'alias', revision: 3 })
    await reject(...invisible, 'citation', { citationId })
    assert.deepEqual(await ok('bind', bind), initial)
    config.sources[1].scopes.push('additional')
    f.save()
    assert.equal((await ok('status')).state, 'blocked')
    await reject(...unavailable, 'search', question)
    await reject(409, 'SOURCE_MISMATCH', 'repair', { sourceId: 'alias', revision: 3 })
    assert.equal(requests.length, 3)
    config.sources[1].scopes.pop()
    config.sources[1].expiresAt = Date.now() - 1000
    f.save()
    await reject(...unavailable, 'search', question)
    assert.equal((await ok('status')).state, 'blocked')
    assert.equal(requests.length, 3)
  })
  test(backend + ' | 失效、上游错误、在途撤权与查询结果只保留可交付部分', async (t) => {
    const f = await fixture(t, backend)
    const { config, ok, reject, requests } = f
    config.actors.push(user('north', 'ADMIN'), user('north', 'READ', 'reader', false))
    const src = mapping('north', 'dify', f.upstream)
    config.sources.push(src)
    f.setProvider(() => ({ response: { records: [] } }))
    await f.start()
    await ok('bind', bind)
    assert.deepEqual(await ok('search', question), { items: [] })
    for (const [response, code, s] of [
      [{ status: 429 }, 'RATE_LIMITED', 429],
      [{ status: 503 }, 'CAPABILITY_UNAVAILABLE', 503],
      [{ raw: '{' }, 'UPSTREAM_INVALID', 502],
      [{ raw: '{"records":[],"records":[]}' }, 'UPSTREAM_INVALID', 502],
      [{ response: hit('dify', 'foreign') }, 'SOURCE_MISMATCH', 409],
      [{ status: 504 }, 'UPSTREAM_TIMEOUT', 504],
      [{ status: 307, headers: { location: f.upstream + '/next' } }, 'CAPABILITY_UNAVAILABLE', 503],
    ]) {
      const count = requests.length
      f.setProvider(() => response)
      await reject(s, code, 'search', question)
      assert.equal(requests.length, count + 1)
    }
    f.setProvider(() => {
      config.actors[1].read = false
      f.save()
      return { response: hit('dify', src.dataset) }
    })
    await reject(...forbidden, 'search', question, 'READ')
    const count = requests.length
    await reject(...forbidden, 'search', question, 'READ')
    assert.equal(requests.length, count)
    f.setProvider(async () => {
      await ok('disable', { revision: 1 })
      return { response: hit('dify', src.dataset) }
    })
    await reject(...unavailable, 'search', question)
    assert.equal(
      f.sql((db) => db.prepare('SELECT count(*) n FROM m_citation').get().n),
      0,
    )
    assert.equal(
      f.sql((db) => db.prepare("SELECT count(*) n FROM m_knowledge_use WHERE result='withheld'").get().n),
      2,
    )
  })
}
