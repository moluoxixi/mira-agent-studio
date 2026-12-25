import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { reactive } from 'vue'
import * as bindings from '@mira/domain/mcp-bindings'
import * as knowledge from '@mira/domain/knowledge'
import * as execution from '@mira/domain/execution'
import { useLatest } from '../../../src/composables/useLatest.ts'
import { visit, deferred, type Row } from '../../helpers/studio.ts'
import { compileView } from '../../helpers/vue.ts'

const folder = 'modules/resources/knowledge/components/'
function fixture(t: TestContext) {
  const ctx = visit(t, 'knowledge', {})
  const { imports } = ctx
  const library = reactive<Row>({
    id: 'lib',
    type: 'knowledge',
    knowledgeAccess: 'read',
    enabled: true,
    allowed: ['one'],
    documents: [{ id: 'doc', name: '交接制度', v: 2 }],
  })
  const api: Row = {}
  imports['@mira/domain/knowledge'] = knowledge
  imports['@mira/domain/mcp-bindings'] = bindings
  imports['@mira/domain/execution'] = execution
  imports['composables/useLatest'] = { useLatest }
  imports['modules/resources/knowledge/client'] = api
  return { ...ctx, library, api }
}
test('企业知识库、同源维护、历史资料阅读和工具选择模板可以编译', () => {
  for (const view of [
    'EnterpriseLibrary',
    'LibraryConnection',
    'LibraryContent',
    'LegacyLibrary',
    'LibraryDocuments',
    'DocumentReader',
    'LibrarySearch',
    'DocumentExplorer',
    'LibrarySettings',
    'PlatformLibrary',
  ])
    compileView(folder + view + '/index.vue')
  compileView('modules/resources/knowledge/index.vue')
  compileView('modules/settings/team/components/EnterpriseDirectory/index.vue')
  compileView('modules/workbench/agent/pages/editor/components/ToolPicker/index.vue')
})
test('检索后只能按授权查看原文，问题变更、版本变化或撤权时不能回填旧片段', async (t) => {
  const { library, api, mount } = fixture(t)
  const late = deferred<Row[]>()
  const value = { text: '交接编号', origin: { doc: 'doc', version: 1 } }
  api.searchLibrary = () => late.promise
  const emitted: unknown[][] = []
  const form = await mount(folder + 'LibrarySearch/index', { library }, (...args: unknown[]) =>
    emitted.push(args),
  )
  form.query.value = '交接'
  const first = form.search()
  form.query.value = '清点'
  form.query.value = '交接'
  late.resolve([value])
  await first
  assert.equal(form.hits.value, undefined)
  await form.search()
  assert.equal(form.hits.value[0].text, value.text)
  library.allowed = [...library.allowed]
  assert.equal(form.hits.value[0].text, value.text)
  form.openHit(value)
  assert.deepEqual(emitted[0], ['read', library.documents[0], 1])
  library.knowledgeAccess = 'search'
  assert.equal(form.hits.value, undefined)
  form.openHit(value)
  assert.equal(emitted.length, 1)
  await form.search()
  library.knowledgeRevision = 2
  assert.equal(form.hits.value, undefined)
  library.knowledgeAccess = 'discover'
  assert.match(form.searchWhy.value, /权限/)
})
test('切换历史版本时清空上份正文，失败或乱序返回不泄露上份内容，过期请求不更新当前版本', async (t) => {
  const { library, api, mount } = fixture(t)
  const requests = [deferred<Row>(), deferred<Row>(), deferred<Row>()]
  let index = 0
  api.readVersion = () => requests[index++].promise
  const doc = library.documents[0]
  const props = reactive({ library, target: { doc, version: 2 }, maintain: true, controlled: false })
  const form = await mount(folder + 'DocumentReader/index', props)
  const reply = (v: number) => ({
    content: '正文 v' + v,
    parts: ['原文' + v],
    versions: [{ v, name: '原稿 v' + v }],
  })
  props.target = { doc, version: 1 }
  await setImmediate()
  requests[1].resolve(reply(1))
  await setImmediate()
  requests[0].resolve(reply(2))
  await setImmediate()
  assert.equal(form.snapshot.value, 1)
  assert.equal(form.name.value, '原稿 v1')
  assert.equal(form.body.value, '正文 v1')
  const read = form.read(doc, 2)
  assert.equal(form.body.value, '')
  assert.deepEqual(form.parts.value, [])
  requests[2].resolve({ versions: [] })
  await read
  assert.match(form.problem.value, /未能读取/)
  assert.equal(form.view.value, undefined)
  assert.deepEqual(form.versions.value, [])
})
test('工具选择按权限展示真实工具，名称可搜索，静态资源单列，未获授权项与知识库不进入候选', async (t) => {
  const { library, state, mount } = fixture(t)
  const service = {
    id: 's',
    name: '商品服务',
    enabled: true,
    type: 'sample',
    allowed: ['lookup', 'manual'],
    capabilities: [
      { kind: 'tool', id: 'lookup', name: 'lookup', desc: 'sku' },
      { kind: 'tool', id: 'not-allowed', name: 'other' },
      { kind: 'resource', id: 'manual', name: '文件' },
    ],
    labels: { lookup: { label: '商品核对', purpose: '读出名称' } },
  }
  const env = { ...execution.standardEnvironment, enforceAll: true }
  Object.assign(state.value.team, { services: [service, library], environments: [env] })
  const config = reactive({ services: [{ id: 's', caps: ['lookup'] }] })
  const panel = await mount('modules/workbench/agent/pages/editor/components/ToolPicker/index', { config })
  assert.equal(panel.tab.value, '工具')
  panel.keyword.value = '核对'
  assert.equal(panel.visible.value.length, 1)
  assert.match(panel.visible.value[0].reason, /运行环境/)
  panel.choose('只读资源')
  assert.equal(panel.visible.value.length, 1)
  assert.equal(panel.visible.value[0].reason, '')
  panel.choose('已选择')
  assert.equal(panel.visible.value[0].c.id, 'lookup')
  assert.equal(panel.items.value.length, 2)
})
