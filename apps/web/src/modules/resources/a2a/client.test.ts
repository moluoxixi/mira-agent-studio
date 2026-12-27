import assert from 'node:assert/strict'
import test from 'node:test'
import {
  directory,
  eligibleConnections,
  moreHistory,
  findOriginal,
  openMessage,
  readDelegation,
  reviewCard,
  summarize,
  unresolved,
  type RemoteCard,
} from './client.ts'

const link = { id: 'review', version: 2, revision: 2, state: 'active', kind: 'a2a', createdMs: 20 }
const grant = {
  id: 'review',
  version: 2,
  target: 'sales',
  purpose: 'a2a',
  agentId: '',
  revision: 1,
  state: 'active',
  expiresMs: 150,
}
const target: RemoteCard = {
  cardId: 'card',
  name: '外部核对',
  version: '1.0.0',
  connectionId: 'review',
  connectionRevision: 2,
}
const record = {
  messageId: 'message',
  delegationId: 'delegation',
  cardId: 'card',
  state: 'unknown',
  revision: 1,
  createdMs: 300,
}

test('T29 · 重开页面从原记录恢复待核委托，其他名片和已完成委托不受影响', () => {
  const rows = [{ ...record, cardId: 'another' }, { ...record, state: 'done' }, record]
  assert.equal(unresolved(rows, 'card'), record)
  assert.equal(unresolved(rows, 'new'), undefined)
  assert.equal(unresolved(rows.slice(0, 2), 'card'), undefined)
  assert.equal(unresolved([{ ...record, state: 'cancel_pending' }], 'card')?.messageId, 'message')
})

test('T29 · 只选择本空间当前有协作用途的连接修订，不借用指定助手的授权', () => {
  const catalog = { items: [link, { ...link, version: 1 }], grants: [grant], targets: [] }
  assert.deepEqual(eligibleConnections(catalog, 'sales', 140), [link])
  for (const change of [
    { agentId: 'a' },
    { purpose: 'chat' },
    { target: 'other' },
    { state: 'revoked' },
    { expiresMs: 140 },
  ]) {
    assert.deepEqual(eligibleConnections({ ...catalog, grants: [{ ...grant, ...change }] }, 'sales', 140), [])
  }
})

test('T29 · 发件响应不明时按原消息定位后只查单，不发第二次', async (t) => {
  const paths: string[] = []
  let known = false
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    paths.push(path)
    const body = JSON.parse(String(options.body))
    if (path.endsWith('/send')) {
      assert.deepEqual(body, { requestId: 'req', cardId: 'card', messageId: 'message', text: '核对' })
      throw new TypeError('network')
    }
    if (path.endsWith('/cards')) {
      assert.deepEqual(body, { cardId: 'card', messageId: 'message' })
      return Response.json({ remote: [target], local: [], history: known ? [record] : [] })
    }
    assert.deepEqual(body, { delegationId: 'delegation' })
    return Response.json(record)
  })
  const send = openMessage(target, '核对', 'message')
  await assert.rejects(send('req'), TypeError)
  await assert.rejects(send('req'), { code: 'DELIVERY_UNKNOWN' })
  known = true
  assert.deepEqual(await send('req'), record)
  assert.deepEqual(
    paths.map((path) => path.split('/').at(-1)),
    ['send', 'cards', 'cards', 'read'],
  )
})

test('T29 · 继续查早期委托时按原游标翻页，丢弃已撤名片且按委托号去重', async (t) => {
  const next = { pending: true, createdMs: record.createdMs, delegationId: record.delegationId }
  const earlier = { ...record, delegationId: 'before', messageId: 'previous' }
  const expired = { ...record, delegationId: 'hidden', cardId: 'withdrawn' }
  const first = { remote: [target], local: [], history: [expired, record], next }
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    calls.push(path)
    const body = JSON.parse(String(options.body))
    assert.ok(path.endsWith('/cards'))
    if (body.messageId) return Response.json({ remote: [target], local: [], history: [earlier] })
    assert.deepEqual(body, next)
    return Response.json({ remote: [target], local: [], history: [record, earlier] })
  })
  const merged = await moreHistory(first)
  assert.deepEqual(merged.history, [record, earlier])
  assert.equal(merged.next, undefined)
  assert.deepEqual(await findOriginal('card', 'previous'), earlier)
  await assert.rejects(findOriginal('card', 'wrong'), { code: 'BAD_RESPONSE' })
  assert.equal(calls.length, 3)
})

test('T29 · 拒绝与末条记录不一致的翻页游标', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      remote: [target],
      local: [],
      history: [record],
      next: { pending: true, createdMs: record.createdMs, delegationId: 'wrong' },
    }),
  )
  await assert.rejects(directory(), { code: 'BAD_RESPONSE' })
})

test('T29 · 切到后台收到的委托回执只更新摘要，不把内容与对方内部编号留在列表', async (t) => {
  const summary = { ...record, state: 'done', revision: 2 }
  const receipt = { ...summary, remoteTask: 'remote-task', result: '仅在核对详情时查看' }
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ remote: [target], local: [], history: [receipt] }),
  )
  assert.deepEqual(summarize(receipt), summary)
  assert.deepEqual((await directory()).history, [summary])
})

test('T29 · 换目标、读到异单、异常地址时拒绝显示回执', async (t) => {
  t.mock.method(globalThis, 'fetch', async (path: string) =>
    Response.json(
      path.endsWith('/inspect')
        ? {
            name: '名片',
            version: '1.1',
            digest: 'a'.repeat(64),
            endpoint: 'https://user:secret@example.invalid/rpc',
          }
        : record,
    ),
  )
  await assert.rejects(readDelegation({ ...record, delegationId: 'other' }), { code: 'BAD_RESPONSE' })
  await assert.rejects(readDelegation({ ...record, cardId: 'other' }), { code: 'BAD_RESPONSE' })
  await assert.rejects(reviewCard(link), { code: 'BAD_RESPONSE' })
})
