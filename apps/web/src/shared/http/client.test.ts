import test from 'node:test'
import assert from 'node:assert/strict'
import { createClient, restoreWorkspace } from './client.ts'
import { registerImpactDialog } from './impact.ts'
import { deferred } from '../../../tests/helpers/deferred.ts'
import type { ImpactPreview } from '@mira/contracts/impact'

const preview: ImpactPreview = { lock: 'review-1', title: '变更', changed: false, items: [], changes: [] }
for (const transition of ['same', 'team', 'account', 'logout', 'cancel']) {
  test('影响确认仅由发起账号在原团队提交一次 · ' + transition, async (t) => {
    const original = { me: { id: 'account-a' }, team: { id: 'team-a' } }
    let scope: typeof original | undefined = original
    const api = createClient(() => scope)
    const shown = deferred<ImpactPreview>()
    const confirming = deferred<boolean>()
    const calls: unknown[] = []
    registerImpactDialog(async (data) => {
      shown.resolve(data)
      return confirming.promise
    })
    t.after(() => registerImpactDialog())
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(url, '/api/action')
      assert.equal(new Headers(init.headers).get('X-Mira-User'), 'account-a')
      calls.push(JSON.parse(String(init.body)))
      return calls.length === 1
        ? Response.json({ impactPreview: preview }, { status: 409 })
        : Response.json({ ok: true })
    })
    const input = { team: 'team-a', op: 'model.update' }
    const request = api('action', input)
    assert.deepEqual(await shown.promise, preview)
    scope = structuredClone(original)
    if (transition === 'account') scope.me.id = 'other'
    if (transition === 'team') scope.team.id = 'team-b'
    if (transition === 'logout') scope = undefined
    confirming.resolve(transition !== 'cancel')
    if (transition === 'same') {
      assert.deepEqual(await request, { ok: true })
      assert.deepEqual(calls, [input, { ...input, impactLock: preview.lock }])
    } else {
      await assert.rejects(
        request,
        transition === 'team' ? /团队已切换/ : transition === 'cancel' ? /已取消/ : /账号已切换/,
      )
      assert.deepEqual(calls, [input])
    }
  })
}

test('首次恢复上次使用的团队时，只用已登录账号读取指定团队并拒绝错配的响应', async (t) => {
  const first = { me: { id: 'owner' }, team: { id: 'a' } }
  const last = { me: { id: 'owner' }, team: { id: 'b' } }
  let response = last
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/state')
    assert.equal(new Headers(init.headers).get('X-Mira-User'), 'owner')
    assert.deepEqual(JSON.parse(String(init.body)), { team: 'b', skillView: 'index' })
    return Response.json(response)
  })
  assert.equal(await restoreWorkspace(first, 'a'), first)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await restoreWorkspace(first, 'b'), last)
  for (response of [first, { me: { id: 'other' }, team: { id: 'b' } }])
    await assert.rejects(restoreWorkspace(first, 'b'), /账号或团队已变化/)
  assert.equal(fetch.mock.callCount(), 3)
})

test('业务授权暂不可用时传递稳定错误码，不自动重试原申请', async (t) => {
  const api = createClient(() => ({ me: { id: 'operator' }, team: { id: 'sales' } }))
  const code = 'TARGET_AUTHORIZATION_UNAVAILABLE'
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, '/api/business')
    attempts++
    return Response.json({ code }, { status: 503 })
  })
  await assert.rejects(api('business', { op: 'confirm', id: 'request-1', revision: 1 }), {
    status: 503,
    code,
  })
  assert.equal(attempts, 1)
})
