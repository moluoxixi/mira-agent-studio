import assert from 'node:assert/strict'
import test from 'node:test'
import { createApp } from './app.ts'

test('骨架仅提供存活检查，未开放业务接口', async () => {
  const app = createApp()
  const response = await app.request('/healthz')
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal((await app.request('/api/v1/session', { method: 'POST' })).status, 404)
})
