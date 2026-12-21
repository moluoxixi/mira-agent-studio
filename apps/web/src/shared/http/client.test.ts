import test from 'node:test'
import assert from 'node:assert/strict'
import { createClient } from './client.ts'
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
