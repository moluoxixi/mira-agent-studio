import { test } from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, ref } from 'vue'
import { useCapabilitySearch } from './composables/useCapabilitySearch.ts'
import { PlatformError, principal } from '../../../utils/request/platform.ts'
import type { CapabilityDescription, SearchQuery } from '@mira/contracts/capabilities'
import { resolveAsset } from './client.ts'

const item = {
  capabilityId: '1'.repeat(64),
  ref: { kind: 'tool', id: 'read', version: 2, serviceId: 'stockroom', serviceVersion: 1 },
  definition: {
    title: '库存查询',
    digest: 'h'.repeat(43),
    action: 'stock.read',
    effect: 'read',
    fields: ['sku', 'available'],
  },
  description: { title: '门店现货', revision: 2 },
  access: { path: 'gateway', bind: true, request: false, copy: false },
} as const
const page = { items: [item], total: 2, coverage: 'partial', questions: ['请核对单位'], next: 'next-page' }
test('T63 搜索按用途翻页，网络失败按原号重试，查看详情失权则清空名称、计数和历史', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const purpose = ref<SearchQuery['purpose']>('author')
  const state = scope.run(() =>
    useCapabilitySearch(
      () => purpose.value,
      () => 'tool',
    ),
  )!
  const calls: { path: string; input: SearchQuery }[] = []
  const replies = [
    Response.json(page),
    new TypeError('offline'),
    Response.json({ ...page, next: undefined }),
    Response.json(page),
    Response.json(item),
    Response.json({ code: 'NOT_VISIBLE' }, { status: 404 }),
  ]
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    calls.push({ path, input: JSON.parse(String(init.body)) })
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return reply
  })
  assert.ok(state.reason.value)
  state.query.value = ' 门店现货 '
  await state.search()
  assert.equal(state.page.value?.total, 2)
  assert.equal(state.page.value?.coverage, 'partial')
  assert.equal(calls[0].path, '/api/v1/capabilities/search')
  assert.deepEqual(calls[0].input, {
    query: '门店现货',
    requestId: calls[0].input.requestId,
    purpose: 'author',
    kind: 'tool',
    pageSize: 20,
  })
  const result = state.page.value!.items[0]
  await state.search('next')
  assert.equal(state.page.value, undefined)
  assert.ok(state.retry.value)
  assert.equal(calls[1].input.cursor, page.next)
  await state.search('retry')
  assert.deepEqual(calls[1], calls[2])
  assert.equal(state.pages.value.length, 2)
  await state.search('previous')
  assert.equal(calls[3].input.cursor, undefined)
  assert.notEqual(calls[0].input.requestId, calls[3].input.requestId)
  await state.inspect(result)
  assert.equal(state.target.value?.capabilityId, item.capabilityId)
  await state.inspect(result)
  assert.equal(state.page.value, undefined)
  assert.equal(state.target.value, undefined)
  assert.deepEqual(state.pages.value, [])
  assert.match(state.error.value, /权限/)
  assert.doesNotMatch(state.error.value, /门店现货/)
})
test('T63 改用途、换空间、旧游标、快速切回同名输入均不留旧页或建议', async (t) => {
  const scope = effectScope()
  t.after(() => {
    scope.stop()
    principal.value = null
  })
  const purpose = ref<SearchQuery['purpose']>('browse')
  const state = scope.run(() =>
    useCapabilitySearch(
      () => purpose.value,
      () => '',
    ),
  )!
  let finish!: (value: Response) => void
  const pending = new Promise<Response>((resolve) => {
    finish = resolve
  })
  const replies = [
    pending,
    Response.json(page),
    Response.json(page),
    Response.json(page),
    Response.json({ code: 'REVISION_CONFLICT' }, { status: 409 }),
  ]
  t.mock.method(globalThis, 'fetch', async () => replies.shift())
  state.query.value = '库存'
  const delayed = state.search()
  state.query.value = '别名'
  state.query.value = '库存'
  finish(Response.json(page))
  await delayed
  assert.equal(state.page.value, undefined)
  await state.search()
  assert.equal(state.pages.value.length, 1)
  purpose.value = 'author'
  assert.equal(state.page.value, undefined)
  await state.search()
  principal.value = { actor: 'reader', space: 'other' } as NonNullable<typeof principal.value>
  assert.equal(state.page.value, undefined)
  await state.search()
  await state.search('next')
  assert.equal(state.retry.value, undefined)
  assert.deepEqual(state.pages.value, [])
  assert.match(state.error.value, /重新搜索/)
})

test('T63 选用共享项按接收单核实本地标识、摘要和修订，未接收或不能绑定时拒绝', async (t) => {
  const description: CapabilityDescription = {
    capabilityId: '1'.repeat(64),
    ref: { kind: 'skill', itemId: 'offer', version: 2 },
    definition: { title: '核对库存', digest: 'a'.repeat(64) },
    description: { title: '现货', revision: 2 },
    access: { path: 'reference', bind: true, request: false, copy: false },
  }
  const ref = { kind: 'skill', id: 'installed', version: 2 }
  const record = {
    source: 'from',
    target: 'here',
    author: 'author',
    title: '核对库存',
    itemId: 'offer',
    kind: 'skill',
    version: 2,
    revision: 4,
    expiresMs: Date.now() + 10000,
    digest: 'b'.repeat(64),
    mode: 'reference',
    state: 'approved',
    received: 'installed',
    localId: 'installed',
  }
  const local = { ...description, ref }
  const current = { ...description.definition, version: 2 }
  const replies: unknown[] = []
  const calls: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    calls.push([path, JSON.parse(String(init.body))])
    return Response.json(replies.shift())
  })
  await assert.rejects(
    resolveAsset({ ...description, access: { ...description.access, bind: false } }, 'here'),
    PlatformError,
  )
  assert.equal(calls.length, 0)
  for (const change of [
    { itemId: 'different' },
    { target: 'there' },
    { version: 4 },
    { received: null, localId: null },
    { expiresMs: 10 },
    { mode: 'copy' },
  ]) {
    replies.push({ items: [{ ...record, ...change }] })
    await assert.rejects(resolveAsset(description, 'here'), PlatformError)
  }
  for (const items of [[], [record, record]]) {
    replies.push({ items })
    await assert.rejects(resolveAsset(description, 'here'), PlatformError)
  }
  replies.push({ items: [record] }, { ...local, capabilityId: '2'.repeat(64) })
  await assert.rejects(resolveAsset(description, 'here'), PlatformError)
  replies.push({ items: [record] }, local, { ...current, digest: 'c'.repeat(64) })
  await assert.rejects(resolveAsset(description, 'here'), PlatformError)
  replies.push({ items: [record] }, local, current)
  assert.deepEqual(await resolveAsset(description, 'here'), { id: 'installed', version: 2 })
  assert.deepEqual(calls.slice(-3), [
    ['/api/v1/catalog/list', { itemId: record.itemId }],
    ['/api/v1/capabilities/describe', ref],
    ['/api/v1/catalog/resolve', ref],
  ])
})

test('T63 从发现到选用再次查授权，迟到绑定不回填，资格变更不残留原结果', async (t) => {
  const scope = effectScope()
  t.after(() => scope.stop())
  const state = scope.run(() =>
    useCapabilitySearch(
      () => 'author',
      () => 'tool',
    ),
  )!
  const replies = [page, item, page, { ...item, access: { ...item.access, bind: false, request: true } }]
  t.mock.method(globalThis, 'fetch', async () => Response.json(replies.shift()))
  state.query.value = '现货'
  await state.search()
  const row = state.page.value!.items[0]
  let calls = 0
  await state.choose(row, async (_, keep) => {
    state.query.value = '其他'
    if (keep()) calls++
    return '已选用'
  })
  assert.equal(calls, 0)
  assert.equal(state.notice.value, '')
  await state.search()
  await state.choose(row, async () => {
    calls++
    return '已选用'
  })
  assert.equal(calls, 0)
  assert.equal(state.page.value, undefined)
  assert.equal(state.target.value, undefined)
  assert.match(state.error.value, /重新搜索/)
})
