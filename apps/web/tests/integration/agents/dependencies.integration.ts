import test from 'node:test'
import assert from 'node:assert/strict'
import { reactive, shallowRef } from 'vue'
import { deferred, visit } from '../../helpers/studio.ts'
import { assertGuardedButtons, compileView, renderView } from '../../helpers/vue.ts'
import { explain } from '../../../src/utils/request/platform.ts'

const file = 'modules/workbench/agent/components/DependencyPanel/index'
const resource = 'modules/workbench/agent/dependencies'

test('工具待办区分未读、分页未匹配和空列表；技能默认收起并只统计技能', async (t) => {
  const { mount, imports, read, calls } = visit(t, 'mcp')
  const principal = shallowRef({ space: 'sales', actor: 'author' })
  const skill = { dependencyId: 'abc', phase: 'assigned', kind: 'skill', revision: 1 }
  const service = { ...skill, dependencyId: 'xyz', kind: 'service' }
  imports['utils/request/platform'] = {
    principal,
    can: () => true,
    explain,
    async post(_path: string, input: { inbox: boolean; afterId?: string }) {
      calls.push(input)
      if (calls.length === 1) return { items: [skill], next: 'abc' }
      if (calls.length === 2) return { items: [] }
      if (calls.length === 3) throw new TypeError('offline')
      return { items: [skill, service] }
    },
  }
  for (const name of ['composables/useOperation', resource]) imports[name] = read(name + '.ts')
  const tools = await mount(file, { kind: 'tool' })
  const view = renderView(file, { ...tools, creationId: undefined })
  assert.doesNotMatch(await view(), /暂无交给我的接入需求|按原号找回/)
  assert.equal(calls.length, 0)
  await tools.toggleInbox()
  assert.match(await view(), /请加载更多/)
  await tools.refresh(true)
  assert.equal(calls[1].afterId, 'abc')
  assert.match(await view(), /暂无交给我的接入需求/)
  await tools.toggleInbox()
  assert.doesNotMatch(await view(), /暂无交给我的接入需求|按原号找回/)
  await tools.toggleInbox()
  assert.equal(calls.length, 2)
  await tools.refresh()
  const failed = await view()
  assert.match(failed, /role="alert".*刷新待办/s)
  assert.doesNotMatch(failed, /暂无交给我的接入需求/)
  await tools.refresh()
  assert.deepEqual(tools.rows.value, [service])
  assert.doesNotMatch(await view(), /role="alert"/)
  const skills = await mount(file, { kind: 'skill' })
  assert.equal(skills.expanded.value, false)
  assert.deepEqual(skills.rows.value, [skill])
  const collapsed = await renderView(file, { ...skills, creationId: undefined })()
  assert.match(collapsed, /1 项/)
  assert.doesNotMatch(collapsed, /子单号|abc/)
})

test('补齐旧方案的迟到响应不能改动当前缺口，换空间清空版本与子单', async (t) => {
  assertGuardedButtons(compileView(file + '.vue').source)
  const { mount, imports, read } = visit(t, 'agents/edit/stock/first')
  const principal = shallowRef({ space: 'sales', actor: 'author' })
  const props = reactive({ creationId: 'original', planId: 'old' })
  const stale = deferred<object>()
  imports['utils/request/platform'] = {
    principal,
    can: () => true,
    explain,
    post: async (path: string, input: Record<string, string>) => {
      assert.equal(path, '/api/v1/creation/resume')
      if (input.dependencyId)
        return {
          dependencyId: input.dependencyId,
          kind: 'skill',
          phase: 'submitted',
          revision: 2,
          owner: true,
          worker: false,
          creationId: 'another',
          planId: 'another-plan',
          scope: { outputs: [] },
          check: 'pending',
        }
      if (input.planId === 'old') return stale.promise
      return { creationId: input.creationId, planId: input.planId, items: [] }
    },
  }
  for (const name of ['composables/useOperation', resource]) imports[name] = read(name + '.ts')
  const component = await mount(file, props)
  const loading = component.refresh()
  props.planId = 'current'
  stale.resolve({
    creationId: 'original',
    planId: 'old',
    items: [{ dependencyId: 'lost', phase: 'submitted', revision: 1, kind: 'skill' }],
  })
  await loading
  assert.equal(component.page.value, undefined)
  await component.refresh()
  assert.equal(component.page.value.planId, 'current')
  await component.inspect('ticket')
  assert.equal(component.detail.value, undefined)
  assert.match(component.error.value, /原稿/)
  component.id.value = 'stock'
  component.serviceId.value = 'shelf'
  component.version.value = 5
  component.serviceVersion.value = 4
  principal.value = { space: 'private', actor: 'other' }
  assert.equal(component.page.value, undefined)
  assert.equal(component.detail.value, undefined)
  assert.equal(component.lookup.value, '')
  assert.equal(component.id.value, '')
  assert.equal(component.serviceId.value, '')
  assert.equal(component.version.value, 1)
  assert.equal(component.serviceVersion.value, 1)
  assert.equal(component.assignee.value, 'other')
})
