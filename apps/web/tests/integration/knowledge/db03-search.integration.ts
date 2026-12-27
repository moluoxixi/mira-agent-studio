import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Chat } from '@ai-sdk/vue'
import { useOperation } from '../../../src/composables/useOperation.ts'
import * as platform from '../../../src/utils/request/platform.ts'
import * as enterprise from '../../../src/modules/resources/knowledge/enterprise.ts'
import * as knowledge from '../../../src/modules/resources/knowledge/public.ts'
import { useKnowledgeSearch } from '../../../src/modules/resources/knowledge/composables/useKnowledgeSearch.ts'
import { useExpiration } from '../../../src/modules/resources/authoring/composables/useExpiration.ts'
import { jobTransport } from '../../../src/modules/workbench/chat/transport.ts'
import { deferred, visit } from '../../helpers/studio.ts'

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
    const { mount, imports, read } = visit(t, chat ? 'chat/helper/desk' : 'knowledge', {})
    imports['@ai-sdk/vue'] = { Chat }
    imports['composables/useOperation'] = { useOperation }
    imports['utils/request/platform'] = platform
    imports['modules/workbench/chat/transport'] = { jobTransport }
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
      chat ? 'modules/workbench/chat/pages/db03/index' : 'modules/resources/knowledge/pages/platform/index',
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
