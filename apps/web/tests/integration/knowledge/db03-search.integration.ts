import { renderView } from '../../helpers/vue.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { ref } from 'vue'
import { useOperation } from '../../../src/composables/useOperation.ts'
import * as platform from '../../../src/utils/request/platform.ts'
import * as enterprise from '../../../src/modules/resources/knowledge/enterprise.ts'
import * as knowledge from '../../../src/modules/resources/knowledge/public.ts'
import { useKnowledgeSearch } from '../../../src/modules/resources/knowledge/composables/useKnowledgeSearch.ts'
import { useExpiration } from '../../../src/modules/resources/authoring/composables/useExpiration.ts'
import { useConversation } from '../../../src/modules/workbench/chat/composables/useConversation.ts'
import { deferred, visit } from '../../helpers/studio.ts'

test('检索进行中不提示上次待核对，只有原号未结案时才提示复核', async (t) => {
  const root = 'modules/resources/knowledge/'
  const file = root + 'pages/platform/index'
  const { mount, imports, read } = visit(t, 'knowledge')
  const pending = ref('')
  const result = deferred<never>()
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = {
    ...platform,
    can: (p: string) => ['knowledge.search', 'knowledge.citation'].includes(p),
  }
  imports['modules/resources/authoring/public'] = {
    ...read('modules/resources/authoring/composables/useResourceAction.ts'),
    useExpiration,
  }
  imports[root + 'enterprise'] = {
    ...enterprise,
    libraryStatus: async () => ({ state: 'ready', revision: 1, provider: 'dify', sourceId: 'guide' }),
  }
  imports[root + 'composables/useKnowledgeSearch'] = {
    useKnowledgeSearch: () => ({
      pending,
      restore: () => {},
      start() {
        pending.value = 'original-id'
        return result.promise
      },
    }),
  }
  const page = await mount(file)
  const view = renderView(file, page)
  page.query.value = '库存'
  const running = page.runSearch()
  const loading = await view()
  assert.match(loading, /正在检索/)
  assert.doesNotMatch(loading, /上次检索待核对|按原号核对/)
  result.reject(new TypeError('offline'))
  await running
  assert.match(await view(), /上次检索待核对.*original-id.*按原号核对/s)
})

test('T05 | 知识库断线后只按原号核对，缺失或不完整的回执不清除待核状态', async (t) => {
  const root = 'modules/resources/knowledge/'
  const { mount, imports, read, browser } = visit(t, 'knowledge')
  Object.assign(browser, { confirm: () => true })
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = platform
  imports['modules/resources/authoring/public'] = {
    ...read('modules/resources/authoring/composables/useResourceAction.ts'),
    useExpiration,
  }
  imports[root + 'enterprise'] = enterprise
  imports[root + 'composables/useKnowledgeSearch'] = { useKnowledgeSearch }
  imports[root + 'pages/platform/client'] = read(root + 'pages/platform/client.ts')
  platform.principal.value = {
    tenant: 'north',
    actor: 'admin',
    space: 'sales',
    identityEpoch: 1,
    node: false,
    permissions: 'status catalog probe bind repair disable documents chunks issue withdraw'
      .split(' ')
      .map((action) => 'knowledge.' + action),
  }
  t.after(() => {
    platform.principal.value = null
  })
  const source = { sourceId: 'guide', provider: 'dify' }
  const calls: { path: string; body: Record<string, unknown> }[] = []
  let result: object
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/status')) return Response.json({ state: 'unbound', revision: 0 })
    if (path.endsWith('/catalog')) return Response.json({ sources: [source] })
    calls.push({ path, body: JSON.parse(String(init.body)) })
    if (calls.length === 1) throw new TypeError('connection lost')
    if (calls.length === 2) return Response.json({ code: 'DELIVERY_UNKNOWN' }, { status: 409 })
    return Response.json(calls.length === 3 ? {} : result)
  })
  const page = await mount(root + 'pages/platform/index')
  const knowledgeView = renderView(root + 'pages/platform/index', page)
  async function recover(operation: string, run: () => Promise<unknown>, receipt: object) {
    calls.length = 0
    result = receipt
    await run()
    const key = page.op.key
    assert.ok(key, operation)
    if (operation === 'probe' && page.status.value.state === 'unbound') {
      const locked = await knowledgeView()
      assert.doesNotMatch(locked, /<BaseSelect\b/)
      assert.ok(locked.includes(source.sourceId) && locked.includes(page.op.reason))
    }
    const path = '/api/v1/knowledge/' + operation
    assert.equal(calls[0].path, path)
    assert.equal(calls[0].body.requestId, key)
    assert.ok(!('lookupOnly' in calls[0].body))
    for (let i = 1; i <= 3; i++) {
      await page.op.retry()
      assert.deepEqual(calls[i], { path, body: { ...calls[0].body, lookupOnly: true } })
      assert.equal(page.op.key, i < 3 ? key : undefined)
    }
    assert.equal(page.op.error, '')
  }
  const proof = { ...source, confirmation: 'verified', expiresMs: Date.now() + 60000 }
  const ready = { ...source, state: 'ready', bindingId: 'kb', revision: 1, canBrowse: true }
  const doc = { id: 'doc', title: '手册', ready: true, documentVersion: 'v1' }
  const documents = { page: 1, more: false, items: [doc] }
  await recover('probe', page.probe, proof)
  await recover('bind', page.enable, ready)
  await recover('documents', () => page.list(1), documents)
  await recover('chunks', () => page.read(doc, 1), {
    page: 1,
    more: false,
    items: [{ id: 'piece', text: '已核对片段', truncated: false }],
  })
  assert.equal(page.current.value?.id, doc.id)
  assert.equal(page.parts.value.items[0].text, '已核对片段')
  page.closeDocument()
  assert.equal(page.docs.value?.page, 1)
  await recover('issue', () => page.issue(doc, true), { documentVersion: 'v1', active: true })
  await recover('documents', () => page.list(1), documents)
  await recover('withdraw', () => page.issue(doc, false), { documentVersion: 'v1', active: false })
  await recover('disable', page.disable, { ...ready, revision: 2, state: 'offline' })
  await recover('probe', page.probe, proof)
  await recover('repair', page.enable, { ...ready, revision: 3 })
})

for (const chat of [false, true]) {
  const title = chat ? '聊天' : '企业知识库'
  test('T05 | ' + title + '页重开时先显示待核原号，无需填写或重发问题', async (t) => {
    const original = crypto.randomUUID()
    const restored = deferred<void>()
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    let saved: string | null = original
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem() {
          restored.resolve()
          return saved
        },
        setItem() {
          assert.fail('不应分配新号')
        },
        removeItem() {
          saved = null
        },
      },
    })
    platform.principal.value = {
      tenant: 'north',
      actor: 'reader',
      space: 'shop',
      identityEpoch: 1,
      node: false,
      permissions: [
        'knowledge.status',
        'knowledge.search',
        'knowledge.citation',
        'agents.available',
        'jobs.submit',
      ],
    }
    t.after(() => {
      platform.principal.value = null
      if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
      else Reflect.deleteProperty(globalThis, 'localStorage')
    })
    const basis = chat ? { basisId: 'desk' } : {}
    const checks: unknown[] = []
    t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body))
      if (path.endsWith('/status'))
        return Response.json({
          state: 'ready',
          revision: 3,
          provider: 'dify',
          bindingId: 'a',
          sourceId: 'guide',
        })
      if (path.endsWith('/citation')) {
        assert.deepEqual(body, { citationId: 'item', ...basis })
        return Response.json({
          citationId: 'item',
          text: '现权片段',
          title: '手册',
          documentId: 'd',
          chunkId: 'c',
        })
      }
      assert.equal(path, '/api/v1/knowledge/search')
      checks.push(body)
      return Response.json({ items: [{ citationId: 'item', text: '过期' }] })
    })
    const { mount, imports, read } = visit(t, chat ? 'chat/helper/desk' : 'knowledge')
    imports['composables/useOperation'] = { useOperation }
    imports['utils/request/platform'] = platform
    imports['modules/workbench/chat/composables/useConversation'] = { useConversation }
    imports['modules/workbench/agent/public'] = {
      availableAgents: async () => [{ agentId: 'helper', basisId: 'desk', fields: ['knowledge'] }],
    }
    imports['modules/resources/knowledge/public'] = knowledge
    imports['modules/resources/knowledge/enterprise'] = enterprise
    imports['modules/resources/knowledge/composables/useKnowledgeSearch'] = { useKnowledgeSearch }
    imports['modules/resources/authoring/public'] = {
      ...read('modules/resources/authoring/composables/useResourceAction.ts'),
      useExpiration,
    }
    const page = await mount(
      chat
        ? 'modules/workbench/chat/components/SessionDetail/index'
        : 'modules/resources/knowledge/pages/platform/index',
      chat ? { agentId: 'helper', basisId: 'desk' } : {},
    )
    await restored.promise
    await setImmediate()
    assert.equal(page.pendingSearch.value, original)
    if (chat) assert.equal(page.library.value, true)
    assert.equal((chat ? page.question : page.query).value, '')
    assert.deepEqual(checks, [])
    await (chat ? page.find() : page.runSearch())
    assert.deepEqual(checks, [{ requestId: original, lookupOnly: true, ...basis }])
    assert.equal((chat ? page.results : page.hits).value[0].text, '现权片段')
    assert.equal(page.pendingSearch.value, '')
    assert.equal(saved, null)
  })
}
