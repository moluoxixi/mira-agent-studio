import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clearPrincipal,
  explain,
  post,
  principal,
  refreshPrincipal,
  switchSpace,
} from '../../apps/web/src/utils/request/platform.ts'
import { libraryStatus, products, search } from '../../apps/web/src/modules/resources/knowledge/enterprise.ts'

const user = {
  tenant: 'north',
  actor: 'clerk',
  space: 'store',
  identityEpoch: 1,
  node: false,
  permissions: ['knowledge.status'],
}
test('知识库请求绑定当前身份和业务空间，切换、失权、退出或卸载时丢弃迟到结果', async (t) => {
  t.after(clearPrincipal)
  let session, stop
  /** @type {AbortSignal[]} */
  const signals = []
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    if (path === '/api/v1/session') return Response.json(session)
    assert.equal(path, '/api/v1/knowledge/status')
    const headers = new Headers(init.headers)
    assert.equal(headers.get('X-Mira-User'), user.actor)
    assert.equal(headers.get('X-Mira-Space'), user.space)
    assert.equal(headers.get('X-Mira-Tenant'), user.tenant)
    assert.equal(headers.get('X-Mira-Identity-Epoch'), '1')
    assert.deepEqual(JSON.parse(init.body), {})
    signals.push(init.signal)
    return stop.promise
  })
  for (const change of ['space', 'role', 'actor', 'tenant', 'identityEpoch', 'logout', 'close']) {
    clearPrincipal()
    session = user
    stop = Promise.withResolvers()
    await refreshPrincipal()
    const view = new AbortController()
    const result = libraryStatus(view.signal)
    const pendingSignal = signals.shift()
    assert.ok(pendingSignal, change)
    assert.equal(pendingSignal.aborted, false)
    if (change === 'space') {
      session = { ...user, space: 'sales' }
      await switchSpace('sales')
    } else if (change === 'role') {
      session = { ...user, permissions: [] }
      await refreshPrincipal()
    } else if (change === 'close') view.abort()
    else if (change === 'logout') clearPrincipal()
    else {
      session = { ...user, [change]: change === 'identityEpoch' ? 2 : 'other' }
      await assert.rejects(refreshPrincipal(), { code: 'UNAUTHENTICATED' })
      assert.equal(principal.value, null)
    }
    assert.equal(pendingSignal.aborted, true, change)
    stop.resolve(Response.json({ state: 'unbound', revision: 0 }))
    await assert.rejects(result, { code: 'STALE_SCOPE' })
  }
})

test('只展示本次授权复核的引用，任何一条失效均不交付旧片段', async (t) => {
  assert.deepEqual(Object.keys(products), ['ragflow', 'dify', 'fastgpt'])
  let revoked = false
  const input = { query: '请假', expectedRevision: 2 }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body)
    if (url === '/api/v1/knowledge/search') {
      assert.deepEqual(body, { requestId: 'lookup', ...input, basisId: 'grant' })
      return Response.json({
        items: [
          { citationId: '1', text: 'old' },
          { citationId: '2', text: 'old' },
        ],
      })
    }
    assert.equal(url, '/api/v1/knowledge/citation')
    assert.equal(body.basisId, 'grant')
    assert.deepEqual(body.citationIds, ['1', '2'])
    if (revoked) return Response.json({ code: 'FORBIDDEN' }, { status: 403 })
    return Response.json({
      items: body.citationIds.map((citationId) => ({
        citationId,
        title: '考勤',
        documentId: 'doc',
        chunkId: 'part',
        text: 'verified',
        score: 1,
      })),
    })
  })
  const read = () => search('lookup', input, new AbortController().signal, 'grant')
  assert.deepEqual(
    (await read()).map((x) => x.text),
    ['verified', 'verified'],
  )
  revoked = true
  await assert.rejects(read(), { code: 'FORBIDDEN', status: 403 })
})

test('工作台离线显示恢复提示，保持服务端权限错误，不自动重放提交', async (t) => {
  const attempts = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    attempts.push(url)
    if (attempts.length === 1) throw TypeError('Failed to fetch')
    return Response.json({ code: 'FORBIDDEN' }, { status: 403 })
  })
  await assert.rejects(post('/api/v1/knowledge/bind', { requestId: 'r' }), (error) =>
    /连接中断/.test(explain(error)),
  )
  assert.deepEqual(attempts, ['/api/v1/knowledge/bind'])
  await assert.rejects(libraryStatus(), { status: 403, code: 'FORBIDDEN' })
  assert.deepEqual(attempts, ['/api/v1/knowledge/bind', '/api/v1/knowledge/status'])
})
