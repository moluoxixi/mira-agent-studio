import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { nextTick, reactive } from 'vue'
import * as spec from '@mira/domain/tool-spec'
import * as knowledge from '@mira/domain/knowledge'
import * as resources from '../../../src/composables/useResources.ts'
import { visit, type Row } from '../../helpers/studio.ts'
import { compileView } from '../../helpers/vue.ts'

const folder = 'modules/resources/mcp/'
const conn = {
  id: 'warehouse',
  name: '仓库',
  type: 'http',
  operation: { method: 'GET', path: '/stock', personal: false },
}
const mcp = { id: 'catalog', name: '商品', type: 'http' }
function fixture(t: TestContext) {
  const ctx = visit(t, 'mcp', {})
  const { state, studio, imports, read } = ctx
  studio.admin.value = true
  const dialogs: Row[] = []
  Object.assign(studio, { show: (action: string, payload: Row) => dialogs.push({ action, payload }) })
  Object.assign(state.value, { sources: [mcp, conn] })
  Object.assign(state.value.team, { agents: [] })
  imports['@mira/domain/knowledge'] = knowledge
  imports['@mira/domain/tool-spec'] = spec
  imports['composables/useResources'] = resources
  for (const name of ['useServices', 'useToolBuilder']) {
    const id = folder + 'composables/' + name
    imports[id] = read(id + '.ts')
  }
  return { ...ctx, dialogs }
}
test('连接管理指定来源，接入已有服务、打开已有工具或新建业务工具互不串用', async (t) => {
  const { studio, dialogs, mount, state } = fixture(t)
  async function open(id: string, team = 'A') {
    Object.assign(studio.ui, { connectionHint: { id, team } })
    const result = await mount(folder + 'index')
    assert.equal((studio.ui as Row).connectionHint, undefined)
    return result
  }
  assert.equal((await open('catalog', 'B')).builder.value, undefined)
  assert.equal((await open('unknown')).builder.value, undefined)
  assert.equal(dialogs.length, 0)
  await open('catalog')
  assert.equal(dialogs[0].payload.source, mcp.id)
  assert.equal(dialogs[0].payload.id, undefined)
  const form = await open('warehouse')
  assert.equal(form.builder.value.connection.id, conn.id)
  const {
    source,
    spec: fields,
    confirmed,
    fill,
  } = await mount(folder + 'components/ToolBuilder/index', form.builder.value)
  assert.equal(source.value, conn.id)
  assert.equal(fields.value.path, conn.operation.path)
  assert.equal(studio.ui.dirty, false)
  confirmed.value = true
  assert.ok(fill({ ...spec.blankSpec(), name: 'find', path: '/inventory' }))
  assert.equal(source.value, conn.id)
  assert.equal(confirmed.value, false)
  const cap = { id: 'one', kind: 'tool', name: 'inventory_lookup' }
  Object.assign(state.value.team, {
    services: [
      { id: 'a', source: mcp.id },
      { id: 'b', source: conn.id, capabilities: [cap] },
    ],
  })
  await open('catalog')
  assert.equal(dialogs[1].payload.id, 'a')
  const again = await open('warehouse')
  assert.equal(again.detail.value.c.name, cap.name)
  assert.equal(again.builder.value, undefined)
  const service = {
    id: 'b',
    name: 'inventory_lookup',
    managedApi: true,
    source: conn.id,
    capabilities: [cap],
  }
  Object.assign(state.value.team, { services: [service] })
  again.keyword.value = '仓库'
  assert.equal(again.items.value[0].c.name, cap.name)
})
test('接口提取后先核对，修改原文撤销结果，来源与方法或路径不一致时提示', async (t) => {
  const { mount } = fixture(t)
  const events: unknown[][] = []
  const form = await mount(folder + 'components/SpecImport/index', { endpoint: conn }, (...args: unknown[]) =>
    events.push(args),
  )
  form.raw.value = '测试业务查询'
  await nextTick()
  const value = { ...spec.blankSpec(), name: 'lookup_stock', path: '/stock' }
  form.review(value, 'AI')
  assert.equal(events.length, 0)
  form.raw.value = '已替换接口文档'
  await nextTick()
  form.adopt()
  assert.equal(events.length, 0)
  form.review(value, 'OpenAPI')
  form.adopt()
  assert.deepEqual(events, [['pick', value]])
  for (const [method, path, mismatch] of [
    ['GET', '/stock', false],
    ['POST', '/stock', true],
    ['GET', '/other', true],
  ]) {
    const panel = await mount(folder + 'components/SpecReview/index', {
      spec: { ...value, method, path },
      origin: 'AI',
      endpoint: conn,
    })
    assert.equal(panel.mismatch.value, mismatch)
  }
  for (const name of ['Connect', 'ToolDetails', 'AdvicePanel', 'FieldRows'])
    compileView(folder + 'components/' + name + '/index.vue')
})

test('新连接不默认选中第一项，已指定的连接失效后也不改选其他来源', async (t) => {
  const { state, studio, mount } = fixture(t)
  const dialog = folder + 'components/Connect/index'
  const add = await mount(dialog)
  assert.equal(add.source.value, '')
  assert.match(add.why.value, /选择要连接/)
  Object.assign(studio.ui, { payload: { source: mcp.id } })
  const selected = await mount(dialog)
  assert.equal(selected.source.value, mcp.id)
  Object.assign(state.value, { sources: [{ ...mcp, id: 'different' }] })
  await nextTick()
  assert.match(selected.why.value, /连接已变更/)
  assert.notEqual(selected.source.value, 'different')
})

test('多项或写操作须手选，切换和定义替换清空参数，布尔否与未填分开', async (t) => {
  const { mount } = fixture(t)
  const dialog = 'modules/management/business/components/Operation/index'
  const make = (id: string, readOnly: boolean) => ({
    service: { id: 'erp', name: '库存' },
    cap: {
      id,
      name: id,
      readOnly,
      definition: 'v1',
      schema: {
        properties: { active: { type: 'boolean' }, region: { type: 'string', enum: ['east', 'west'] } },
        required: ['active'],
      },
    },
  })
  const read = make('read', true),
    write = make('write', false)
  const tools = reactive([read, write])
  const saved: Row[] = []
  const form = await mount(dialog, { tools }, (_name: string, event: Row) => saved.push(event))
  assert.equal(form.key.value, '')
  assert.ok(form.why.value)
  form.key.value = 'erp/read'
  await nextTick()
  form.choose()
  assert.match(form.error.value, /active/)
  form.values.value.active = false
  form.choose()
  assert.deepEqual(saved[0].args, { active: false })
  form.key.value = 'erp/write'
  await nextTick()
  assert.deepEqual(form.values.value, {})
  form.values.value.region = 'east'
  tools[1].cap.definition = 'v2'
  await nextTick()
  assert.equal(form.key.value, '')
  assert.deepEqual(form.values.value, {})
  assert.ok(form.selectionChanged.value)
  assert.equal((await mount(dialog, { tools: [write] })).key.value, '')
  assert.equal((await mount(dialog, { tools: [read] })).key.value, 'erp/read')
  const stale = await mount(dialog, {
    tools: [read],
    value: { service: 'erp', cap: 'old', args: { active: true } },
  })
  assert.equal(stale.key.value, '')
  assert.ok(stale.selectionChanged.value)
})
