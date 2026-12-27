import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { useOperation } from '../../../src/composables/useOperation.ts'
import * as platform from '../../../src/utils/request/platform.ts'
import * as client from '../../../src/modules/resources/a2a/client.ts'
import { visit } from '../../helpers/studio.ts'

function openDesk(t: TestContext) {
  const { mount, imports, read } = visit(t, 'a2a')
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = platform
  imports['modules/resources/a2a/client'] = client
  imports['modules/resources/authoring/public'] = read(
    'modules/resources/authoring/composables/useResourceAction.ts',
  )
  return mount('modules/resources/a2a/pages/platform/index')
}

test('T29 · 重开委托页能翻到早期消息，按原号查回执不会发件或回填原文', async (t) => {
  platform.principal.value = {
    tenant: 'north',
    actor: 'reader',
    space: 'sales',
    node: false,
    identityEpoch: 1,
    permissions: ['a2a.cards', 'a2a.read', 'a2a.send'],
  }
  t.after(() => {
    platform.principal.value = null
  })
  const remote = [
    { cardId: 'card', name: '外部复核', version: '1.0.0', connectionId: 'link', connectionRevision: 1 },
  ]
  const first = {
    delegationId: 'recent',
    messageId: 'newer',
    cardId: 'card',
    revision: 1,
    state: 'unknown',
    createdMs: 30,
  }
  const old = { ...first, delegationId: 'old', messageId: 'original', createdMs: 10 }
  const cursor = { delegationId: 'recent', createdMs: 30, pending: true }
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    calls.push(path)
    const body = JSON.parse(String(options.body))
    if (path.endsWith('/read')) {
      assert.deepEqual(body, { delegationId: 'old' })
      return Response.json({ ...old, state: 'done', revision: 2, result: '已核对' })
    }
    assert.equal(path, '/api/v1/a2a/cards')
    if (!Object.keys(body).length) return Response.json({ local: [], remote, history: [first], next: cursor })
    if (body.messageId) assert.deepEqual(body, { cardId: 'card', messageId: 'original' })
    else assert.deepEqual(body, cursor)
    return Response.json({ local: [], remote, history: [old] })
  })
  const page = await openDesk(t)
  assert.equal(page.pending.value.messageId, 'newer')
  await page.earlier()
  assert.deepEqual(page.data.value.history, [first, old])
  assert.equal(page.data.value.next, undefined)
  page.originalId.value = 'original'
  await page.lookupOriginal()
  assert.equal(page.opened.value.result, '已核对')
  assert.equal(page.data.value.history[0].result, undefined)
  assert.equal(page.draft.value, '')
  assert.deepEqual(
    calls.map((path) => path.split('/').at(-1)),
    ['cards', 'cards', 'cards', 'read'],
  )
})

test('T29 · 绑定名片断线后只查原回执，查无结果保留原操作号', async (t) => {
  platform.principal.value = {
    tenant: 'north',
    actor: 'admin',
    space: 'sales',
    node: false,
    identityEpoch: 1,
    permissions: ['a2a.cards', 'a2a.inspect', 'a2a.bind'],
  }
  t.after(() => {
    platform.principal.value = null
  })
  const calls: object[] = []
  const digest = 'e'.repeat(64)
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/v1/a2a/cards') return Response.json({ local: [], remote: [], history: [] })
    assert.equal(path, '/api/v1/a2a/bind')
    calls.push(JSON.parse(String(options.body)))
    if (calls.length === 1) throw new TypeError('disconnected')
    if (calls.length === 2) return Response.json({ code: 'DELIVERY_UNKNOWN' }, { status: 409 })
    return Response.json({ cardId: 'saved', digest })
  })
  const page = await openDesk(t)
  page.inspected.value = { link: { id: 'other', version: 1 }, card: { digest } }
  await page.bind()
  const requestId = page.op.key
  assert.ok(requestId)
  await page.op.retry()
  assert.equal(page.op.key, requestId)
  await page.op.retry()
  assert.equal(page.op.key, undefined)
  const input = { requestId, id: 'other', version: 1, expectedRevision: 0, digest }
  assert.deepEqual(calls, [input, { ...input, lookupOnly: true }, { ...input, lookupOnly: true }])
})
