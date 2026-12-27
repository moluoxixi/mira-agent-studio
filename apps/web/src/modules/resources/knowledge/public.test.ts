import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { principal } from '../../../utils/request/platform.ts'
import { useKnowledgeSearch } from './composables/useKnowledgeSearch.ts'
import { resolveCitation, useCitationSearch } from './public.ts'

const user = {
  tenant: 'north',
  actor: 'reader',
  space: 'sales',
  identityEpoch: 1,
  node: false,
  permissions: [],
}
const active = { bindingId: 'a', sourceId: 'guide', state: 'ready', provider: 'dify', revision: 3 } as const
const visible = { title: '采购流程', text: '以审批版本为准', citationId: 'mine' }
const hit = { ...visible, documentId: 'doc', chunkId: 'chunk', score: 0.4 }
function browser(t: TestContext) {
  const saved = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => {
      saved.set(key, value)
    },
    removeItem: (key: string) => {
      saved.delete(key)
    },
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  principal.value = user
  t.after(() => {
    principal.value = null
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  return { saved, storage }
}

test('T05 | 对话检索在本空间核对状态，同号查回引用，停用后不请求上游', async (t) => {
  const { saved } = browser(t)
  let basis = 'order-basis'
  const chat = useCitationSearch(new AbortController().signal, () => basis)
  const sent: unknown[] = []
  let active = true
  let original = ''
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body))
    sent.push([path, body])
    if (path.endsWith('/search')) original ||= body.requestId
    const value = path.endsWith('/status')
      ? {
          bindingId: 'a',
          sourceId: 'guide',
          state: active ? 'ready' : 'offline',
          provider: 'dify',
          revision: 3,
        }
      : path.endsWith('/search')
        ? { items: [{ citationId: 'mine', text: '旧摘要' }] }
        : hit
    return new Response(JSON.stringify(value))
  })
  assert.deepEqual(await chat.start('  采购  '), [visible])
  assert.ok(original)
  assert.equal(saved.size, 0)
  assert.deepEqual(await resolveCitation('mine'), visible)
  assert.deepEqual(sent, [
    ['/api/v1/knowledge/status', {}],
    [
      '/api/v1/knowledge/search',
      { query: '采购', expectedRevision: 3, requestId: original, basisId: 'order-basis' },
    ],
    ['/api/v1/knowledge/citation', { citationId: 'mine', basisId: 'order-basis' }],
    ['/api/v1/knowledge/citation', { citationId: 'mine' }],
  ])
  assert.deepEqual(await chat.start('采购'), [visible])
  assert.deepEqual(sent.slice(4), [
    ['/api/v1/knowledge/status', {}],
    ['/api/v1/knowledge/search', { requestId: original, lookupOnly: true, basisId: 'order-basis' }],
    ['/api/v1/knowledge/citation', { citationId: 'mine', basisId: 'order-basis' }],
  ])
  active = false
  await assert.rejects(chat.start('采购'), /知识源/)
  assert.equal(sent.length, 8)
  basis = ''
  await assert.rejects(chat.start('采购'), /授权/)
  assert.equal(sent.length, 8)
  assert.equal(saved.size, 0)
})

for (const mode of ['企业知识库', '对话']) {
  test('T05 | ' + mode + '丢响应重开仅查本人原号，现权回读完毕后才清除', async (t) => {
    const { saved } = browser(t)
    const chat = mode === '对话'
    let basis = 'order-basis'
    const open = () =>
      chat
        ? useCitationSearch(new AbortController().signal, () => basis)
        : useKnowledgeSearch(new AbortController().signal)
    const sent: unknown[] = []
    let checks = 0,
      reads = 0
    t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body))
      if (path.endsWith('/status')) return Response.json(active)
      if (path.endsWith('/citation')) {
        assert.deepEqual(body, { citationId: 'mine', ...(chat ? { basisId: basis } : {}) })
        if (++reads === 1) throw TypeError('response lost')
        return Response.json(hit)
      }
      sent.push(body)
      assert.deepEqual([...saved.values()], [body.requestId])
      if (!body.lookupOnly) throw TypeError('lost')
      if (++checks === 1) return Response.json({ code: 'DELIVERY_UNKNOWN' }, { status: 409 })
      return Response.json({ items: [{ citationId: hit.citationId, text: '未核对旧片段' }] })
    })
    const first = open()
    await assert.rejects(first.start('保密问题'), TypeError)
    const requestId = first.pending.value
    assert.ok(requestId)
    assert.doesNotMatch(
      JSON.stringify([...saved]),
      /保密问题|采购流程|审批版本|north|reader|sales|order-basis/,
    )
    for (const change of [
      { tenant: 'south' },
      { actor: 'other' },
      { space: 'store' },
      { identityEpoch: 2 },
    ]) {
      principal.value = { ...user, ...change }
      assert.equal(await open().restore(), '')
    }
    principal.value = user
    basis = 'other'
    assert.equal(await useCitationSearch(new AbortController().signal, () => basis).restore(), '')
    if (chat) assert.equal(await useKnowledgeSearch(new AbortController().signal).restore(), '')
    basis = 'order-basis'
    const reopened = open()
    assert.equal(await reopened.restore(), requestId)
    await assert.rejects(reopened.start('另一个问题'), /原号/)
    await assert.rejects(reopened.lookup(), { code: 'DELIVERY_UNKNOWN' })
    await assert.rejects(reopened.lookup(), TypeError)
    assert.equal(await open().restore(), requestId)
    assert.deepEqual(await reopened.lookup(), [chat ? visible : hit])
    assert.equal(reopened.pending.value, '')
    assert.equal(saved.size, 0)
    const original = { requestId, ...(chat ? { basisId: basis } : {}) }
    const check = { ...original, lookupOnly: true }
    assert.deepEqual(sent, [{ ...original, query: '保密问题', expectedRevision: 3 }, check, check, check])
  })
}

test('T05 | 保存原号失败不发送，明确拒绝不遗留待核记录', async (t) => {
  const { storage, saved } = browser(t)
  const search = useKnowledgeSearch(new AbortController().signal)
  const send = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ code: 'BUDGET_EXCEEDED' }, { status: 429 }),
  )
  const write = t.mock.method(storage, 'setItem', () => {
    throw new DOMException('blocked')
  })
  await assert.rejects(search.start('保密问题', active), /保存/)
  assert.equal(send.mock.callCount(), 0)
  write.mock.mockImplementation(() => {})
  await assert.rejects(search.start('保密问题', active), /保存/)
  assert.equal(send.mock.callCount(), 0)
  write.mock.restore()
  await assert.rejects(search.start('保密问题', active), { code: 'BUDGET_EXCEEDED' })
  assert.equal(send.mock.callCount(), 1)
  assert.equal(saved.size, 0)
  assert.equal(search.pending.value, '')
})

test('T05 | 付费后切换助手，迟到内容不可显示，找不到记录时仍保留原号', async (t) => {
  const { saved } = browser(t)
  let basis = 'desk'
  const requests: unknown[] = []
  const search = useCitationSearch(new AbortController().signal, () => basis)
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path.endsWith('/status')) return Response.json(active)
    if (path.endsWith('/citation')) {
      basis = 'another'
      return Response.json(hit)
    }
    const body = JSON.parse(String(options.body))
    requests.push(body)
    if (body.lookupOnly) return Response.json({ code: 'NOT_VISIBLE' }, { status: 404 })
    return Response.json({ items: [hit] })
  })
  await assert.rejects(search.start('待核对'), { code: 'STALE_SCOPE' })
  const [requestId] = saved.values()
  assert.ok(requestId)
  assert.equal(await search.restore(), '')
  basis = 'desk'
  await assert.rejects(search.lookup(), /原号/)
  assert.equal(await search.restore(), requestId)
  assert.deepEqual(requests, [
    { query: '待核对', basisId: basis, expectedRevision: 3, requestId },
    { lookupOnly: true, basisId: basis, requestId },
  ])
})
