import test from 'node:test'
import assert from 'node:assert/strict'
import { reactive, shallowRef } from 'vue'
import { deferred, visit } from '../../helpers/studio.ts'
import { assertGuardedButtons, compileView } from '../../helpers/vue.ts'
import { explain } from '../../../src/utils/request/platform.ts'

const file = 'modules/workbench/agent/components/DependencyPanel/index'
const resource = 'modules/workbench/agent/dependencies'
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
