import assert from 'node:assert/strict'
import test from 'node:test'
import { deferred } from '../../../tests/helpers/deferred.ts'
import {
  can,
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

test('工作台仅凭明确的服务端响应选代，离线或错误版本不降级', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ schemaVersion: 'DB03', backend: 'java' }),
  )
  assert.equal(await detectPlatform(), 'DB03')
  fetch.mock.mockImplementation(async () => Response.json({ schemaVersion: 'legacy', backend: 'java' }))
  assert.equal(await detectPlatform(), 'legacy')
  fetch.mock.mockImplementation(async () => Response.json({ schemaVersion: 'DB04' }))
  await assert.rejects(detectPlatform())
  fetch.mock.mockImplementation(async () => Response.json({}, { status: 502 }))
  await assert.rejects(detectPlatform())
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

test('客户端禁止向工作台之外投送会话，不能接受机器会话或非对象', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...user, node: true }))
  await assert.rejects(post('https://example.invalid/api/jobs'))
  await assert.rejects(refreshPrincipal())
  assert.equal(principal.value, null)
})
