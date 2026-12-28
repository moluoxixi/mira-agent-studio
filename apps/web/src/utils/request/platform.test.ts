import assert from 'node:assert/strict'
import test from 'node:test'
import { deferred } from '../../../tests/helpers/deferred.ts'
import {
  can,
  clearPrincipal,
  detectPlatform,
  explain,
  PlatformError,
  post,
  principal,
  refreshPrincipal,
  switchSpace,
} from './platform.ts'

const user = {
  tenant: 'north',
  actor: 'clerk',
  space: 'store',
  identityEpoch: 1,
  node: false,
  permissions: ['jobs.read'],
}

test('费率、可用额度、结算和授权变化提示各自的核对方式', () => {
  assert.match(explain(new PlatformError(503, 'PRICE_UNAVAILABLE')), /费率.*计量单位/)
  assert.match(explain(new PlatformError(429, 'BUDGET_EXCEEDED')), /额度.*预算/)
  assert.match(explain(new PlatformError(503, 'BUDGET_UNAVAILABLE')), /预算.*核对/)
  assert.match(explain(new PlatformError(409, 'BUDGET_CONFLICT')), /原编号.*结算/)
  assert.match(explain(new PlatformError(409, 'RECONFIRM_REQUIRED')), /刷新.*重新确认/)
})

test('T75 | 仅认可 Java、Hono 的 DB03 安装，旧配置、404、超时和未授权分别提示且不会请求业务接口', async (t) => {
  let reply = Response.json({})
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    paths.push(path)
    assert.equal(init.cache, 'no-store')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal)
    return reply
  })
  for (const backend of ['java', 'hono']) {
    reply = Response.json({ schemaVersion: 'DB03', backend })
    assert.equal(await detectPlatform(), 'DB03')
  }
  for (const body of [
    null,
    [],
    {},
    { schemaVersion: 'legacy', backend: 'java' },
    { schemaVersion: 'DB03', backend: 'other' },
    { schemaVersion: 'DB04', backend: 'hono' },
  ]) {
    reply = Response.json(body)
    await assert.rejects(detectPlatform(), { code: 'PROFILE_INVALID', message: /无法识别/ })
  }
  for (const [status, code] of [
    [404, 'PROFILE_MISSING'],
    [401, 'FORBIDDEN'],
    [403, 'FORBIDDEN'],
    [502, 'PROFILE_UNAVAILABLE'],
  ] as const) {
    reply = Response.json({ code: 'NOT_VISIBLE', message: '内部数据' }, { status })
    await assert.rejects(detectPlatform(), { status, code, message: /^(?!.*内部数据)/ })
  }
  assert.deepEqual(paths, Array(12).fill('/api/v1/profile'))
  t.mock.method(globalThis, 'fetch', async () => {
    throw new DOMException('内部数据', 'TimeoutError')
  })
  await assert.rejects(detectPlatform(), { code: 'PROFILE_TIMEOUT', message: /超时/ })
})
test('工作台切换空间时拒收旧账号旧范围的迟到响应，撤权立即清屏', async (t) => {
  const later = deferred<Response>()
  t.after(() => {
    principal.value = null
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    if (url === '/api/v1/session')
      return Response.json({ ...user, space: headers.get('X-Mira-Space') || 'store' })
    assert.equal(headers.get('X-Mira-User'), user.actor)
    assert.equal(headers.get('X-Mira-Tenant'), user.tenant)
    assert.equal(headers.get('X-Mira-Identity-Epoch'), '1')
    if (headers.get('X-Mira-Space') === 'sales')
      return Response.json({ code: 'UNAUTHENTICATED' }, { status: 401 })
    return later.promise
  })
  await refreshPrincipal()
  assert.ok(can('jobs.read') && !can('jobs.submit'))
  const previous = post('/api/v1/jobs/list')
  await switchSpace('sales')
  later.resolve(Response.json({ private: '上一空间' }))
  await assert.rejects(previous, { code: 'STALE_SCOPE' })
  await assert.rejects(post('/api/v1/jobs/list'), { status: 401 })
  assert.equal(principal.value, null)
})

test('T75 | 切换空间期间的后台复核不能让工作台退回原空间', async (t) => {
  t.after(clearPrincipal)
  principal.value = user
  const sales = deferred<Response>()
  const spaces: (string | null)[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const space = new Headers(init.headers).get('X-Mira-Space')
    spaces.push(space)
    return space === 'sales' ? sales.promise : Response.json(user)
  })
  const switching = switchSpace('sales')
  const background = refreshPrincipal()
  sales.resolve(Response.json({ ...user, space: 'sales' }))
  const [selected, refreshed] = await Promise.allSettled([switching, background])
  assert.equal(selected.status, 'fulfilled')
  assert.equal(refreshed.status === 'rejected' && refreshed.reason.code, 'STALE_SCOPE')
  assert.equal(principal.value?.space, 'sales')
  assert.deepEqual(spaces, ['sales'])
})

test('T75 | 周期检查与回到前台同时刷新时共用在途复核，不打断撤权响应', async (t) => {
  t.after(clearPrincipal)
  principal.value = user
  const response = deferred<Response>()
  const fetch = t.mock.method(globalThis, 'fetch', () => response.promise)
  const checks = [refreshPrincipal(), refreshPrincipal()]
  response.resolve(Response.json({ code: 'UNAUTHENTICATED' }, { status: 401 }))
  await Promise.all(checks.map((check) => assert.rejects(check, { status: 401 })))
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(principal.value, null)
})

test('T75 | 改选空间后丢弃旧检查的迟到错误，切回原选择会撤销在途切换', async (t) => {
  t.after(clearPrincipal)
  principal.value = user
  const older = deferred<Response>()
  const current = deferred<Response>()
  const cancelled = deferred<Response>()
  const pending = [older, current, cancelled]
  t.mock.method(globalThis, 'fetch', async () => {
    const reply = pending.shift()
    assert.ok(reply)
    return reply.promise
  })
  const first = switchSpace('sales')
  const second = switchSpace(null)
  older.resolve(Response.json({ code: 'UNAUTHENTICATED' }, { status: 401 }))
  await assert.rejects(first, { code: 'STALE_SCOPE' })
  assert.equal(principal.value?.space, 'store')
  current.resolve(Response.json({ ...user, space: null }))
  await second
  assert.equal(principal.value?.space, null)

  const abandoned = switchSpace('sales')
  await switchSpace(null)
  cancelled.resolve(Response.json({ ...user, space: 'sales' }))
  await assert.rejects(abandoned, { code: 'STALE_SCOPE' })
  assert.equal(principal.value?.space, null)
})

test('客户端禁止向工作台之外投送会话，不能接受机器会话或非对象', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...user, node: true }))
  await assert.rejects(post('https://example.invalid/api/jobs'))
  await assert.rejects(refreshPrincipal())
  assert.equal(principal.value, null)
})
