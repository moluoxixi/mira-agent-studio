import { test } from 'node:test'
import assert from 'node:assert/strict'
import { backends, fixture, hit, user, mapping, key } from './fixture.mjs'

for (const backend of backends) {
  test(backend + ' | 更名、轮换、撤回或重启均不释放旧凭据给其他企业，维护按原团队授权', async (t) => {
    const f = await fixture(t, backend)
    f.config.actors.push(user('north', 'ADMIN'), user('south', 'OTHER'), {
      ...user('north', 'PARTNER'),
      team: 'finance',
    })
    const original = mapping('north', 'dify', f.upstream)
    f.config.sources.push(original)
    f.setProvider(() => ({ response: hit('dify', original.dataset) }))
    await f.start()
    const first = await f.ok('bind', { requestId: 'first', sourceId: 'guide' })
    for (const [op, body] of [
      ['catalog', {}],
      ['probe', { sourceId: 'guide' }],
      ['disable', { revision: 1 }],
      ['repair', { sourceId: 'guide', revision: 1 }],
      ['bind', { sourceId: 'guide', requestId: 'first' }],
    ])
      await f.reject(403, 'FORBIDDEN', op, body, 'PARTNER')
    assert.equal(f.requests.length, 1)
    assert.deepEqual(await f.ok('status', {}, 'PARTNER'), { ...first, canManage: false })
    const old = f.env[original.tokenEnv]
    f.env[original.tokenEnv] = key()
    await f.start()
    assert.equal((await f.ok('status')).state, 'blocked')
    assert.equal((await f.ok('repair', { sourceId: 'guide', revision: 1 })).revision, 2)
    await f.ok('disable', { revision: 2 })
    f.env.ALIAS = old
    const other = mapping('south', 'fastgpt', f.upstream, { tokenEnv: 'ALIAS' })
    f.config.sources = [other]
    await f.start()
    await f.reject(409, 'SCOPE_CONFLICT', 'bind', { sourceId: 'guide', requestId: 'try' }, 'OTHER')
    await f.reject(409, 'SCOPE_CONFLICT', 'probe', { sourceId: 'guide' }, 'OTHER')
    assert.equal((await f.ok('status', {}, 'OTHER')).state, 'unbound')
    assert.equal(f.requests.length, 2)
    f.env.ALIAS = key()
    f.setProvider(() => ({ response: hit('fastgpt', other.dataset) }))
    await f.start()
    assert.equal((await f.ok('bind', { sourceId: 'guide', requestId: 'try' }, 'OTHER')).provider, 'fastgpt')
  })

  test(backend + ' | 部署只启用部分包，缺包或构建不一致时禁止外发，恢复原包沿用绑定', async (t) => {
    const f = await fixture(t, backend)
    f.config.actors.push(user('north', 'ADMIN'))
    const original = mapping('north', 'dify', f.upstream)
    f.config.sources.push(original)
    f.setProvider(() => ({ response: hit('dify', original.dataset) }))
    f.env.MIRA_KB_PACKAGES = 'dify'
    await f.start()
    assert.deepEqual(await f.ok('catalog', {}), {
      providers: ['dify'],
      sources: [{ sourceId: 'guide', provider: 'dify' }],
    })
    await f.reject(404, 'NOT_VISIBLE', '/api/v1/managed/catalog', {})
    const binding = await f.ok('bind', { requestId: 'bind', sourceId: 'guide' })
    await f.stop()
    for (const value of ['dify,typo', 'dify,dify', 'managed', 'knowledge-api', ''])
      await f.refuseStart(backend, { MIRA_KB_PACKAGES: value })
    const blocked = async () => {
      assert.deepEqual(await f.ok('status', {}), { ...binding, state: 'blocked' })
      await f.reject(503, 'CAPABILITY_UNAVAILABLE', 'search', { query: '手册' })
      await f.reject(503, 'CAPABILITY_UNAVAILABLE', 'repair', { sourceId: 'guide', revision: 1 })
      assert.equal(f.requests.length, 1)
    }
    f.env.MIRA_KB_PACKAGES = 'fastgpt'
    await f.start()
    await blocked()
    f.env.MIRA_KB_PACKAGES = 'dify,ragflow'
    await f.start()
    assert.deepEqual(await f.ok('status', {}), binding)
    f.sql(
      (db) => db.prepare("UPDATE m_kb_package SET build_hash=? WHERE product='dify'").run('0'.repeat(64)),
      false,
    )
    await blocked()
  })
}
