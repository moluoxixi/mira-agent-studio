import assert from 'node:assert/strict'
import test from 'node:test'
import { useOperation } from '../../../src/composables/useOperation.ts'
import * as platform from '../../../src/utils/request/platform.ts'
import { useExpiration } from '../../../src/modules/resources/authoring/composables/useExpiration.ts'
import * as suite from '../../../src/modules/settings/environments/suite.ts'
import { visit } from '../../helpers/studio.ts'

test('T35 · 断线或回执不符时按原号核对环境操作，不再创建新演练', async (t) => {
  platform.principal.value = {
    tenant: 'north',
    actor: 'admin',
    space: 'sales',
    node: false,
    identityEpoch: 1,
    permissions: ['catalog', 'configure', 'check', 'publish', 'withdraw', 'bind'].map((v) => 'runtime.' + v),
  }
  t.after(() => {
    platform.principal.value = null
  })
  const { mount, imports, read, browser } = visit(t, 'environments/E3/1')
  Object.assign(browser, { confirm: () => true })
  const base = 'modules/settings/environments/'
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = platform
  imports['modules/resources/authoring/public'] = {
    ...read('modules/resources/authoring/composables/useResourceAction.ts'),
    useExpiration,
  }
  imports[base + 'suite'] = suite
  imports[base + 'client'] = read(base + 'client.ts')
  const suites = Array.from({ length: 4 }, (_, i) => ({
    suiteId: 'E' + (i + 1),
    provider: i < 2 ? 'aliyun' : 'fast',
    engine: i % 2 ? 'dsh' : 'codex',
    revision: 1,
    sequence: 2,
    checkNo: 1,
    expiresAt: 0,
    recheck: i === 2 ? 'create' : 'none',
    timeoutSeconds: 1200,
    saveReserveSeconds: 60,
    idleDestroySeconds: 0,
    evidence: 'withdrawn',
    published: false,
    canBind: false,
  }))
  const fast = suites[2]
  const calls: { path: string; body: Record<string, unknown> }[] = []
  let reply: object
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/v1/environments/catalog')
      return Response.json({ rehearsal: true, suites, bindings: [] })
    calls.push({ path, body: JSON.parse(String(options.body)) })
    if (calls.length === 1) throw new TypeError('disconnected')
    if (calls.length === 2) return Response.json({ code: 'DELIVERY_UNKNOWN' }, { status: 409 })
    if (calls.length === 3) return Response.json({ suiteId: 'E4' })
    return Response.json(reply)
  })
  const page = await mount(base + 'pages/platform/index')
  assert.equal(page.draft.value.suiteId, 'E3')
  assert.equal(page.draft.value.revision, 1)
  assert.equal(page.linkedBinding.value, false)
  page.catalog.value.bindings.push({ suiteId: 'E3', revision: 1, environmentId: 'stock' })
  assert.equal(page.linkedBinding.value, true)
  const pin = { suiteId: 'E3', revision: 1 }
  const cases = [
    ['configure', () => page.configure(), { ...fast, revision: 2 }],
    ['check', () => page.recheck(fast), { ...pin, jobId: 'j', sequence: 2, checkNo: 2, phase: 'create' }],
    ['publish', () => page.publish(fast, true), { ...pin, sequence: 3, published: true }],
    ['withdraw', () => page.publish(fast, false), { ...pin, sequence: 3, published: false }],
    ['bind', () => page.bind(), { ...pin, environmentId: 'office', sequence: 2, checkNo: 1 }],
  ] as const
  for (const [name, submit, receipt] of cases) {
    calls.length = 0
    reply = receipt
    page.draft.value = { ...fast }
    if (name === 'bind') page.name.value = 'office'
    await submit()
    const requestId = page.op.key
    assert.ok(requestId, name)
    const path = '/api/v1/environments/' + name
    assert.equal(calls[0].path, path)
    assert.equal(calls[0].body.requestId, requestId)
    assert.ok(!('lookupOnly' in calls[0].body))
    for (let i = 1; i <= 3; i++) {
      await page.op.retry()
      assert.deepEqual(calls[i], { path, body: { ...calls[0].body, lookupOnly: true } })
      assert.equal(page.op.key, i < 3 ? requestId : undefined, name)
    }
    assert.equal(calls.length, 4)
  }
})
