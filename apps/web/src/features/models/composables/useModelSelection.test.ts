import test from 'node:test'
import assert from 'node:assert/strict'
import { ref, nextTick, effectScope } from 'vue'
import { useModelSelection } from './useModelSelection.ts'
import type { Model } from '@mira/contracts/models'

function setup() {
  const team = ref({ models: ['a'], defaultModel: 'a' })
  const providers = ref<Model[]>(
    ['a', 'b', 'c'].map((id) => ({ id, name: id, provider: 'local', ready: true, context: 4096 })),
  )
  const context = effectScope()
  const form = context.run(() => useModelSelection(team, providers))!
  return { team, providers, form, context }
}
test('模型选择只修改草稿，设置默认时一并启用，移除当前默认项给出恢复提示', (t) => {
  const { form, team, context } = setup()
  t.after(() => context.stop())
  form.prefer('b')
  form.prefer('b')
  assert.deepEqual(form.selection.value, { models: ['a', 'b'], defaultModel: 'b' })
  assert.deepEqual(form.previous.value, team.value)
  form.enable('b', false)
  assert.match(form.problem.value, /启用默认模型/)
  form.reset()
  assert.equal(form.problem.value, '')
})
test('其他管理员改动后及时刷新干净表单，保留未保存草稿并阻止覆盖', async (t) => {
  const { form, team, context } = setup()
  t.after(() => context.stop())
  team.value = { models: ['c'], defaultModel: 'c' }
  await nextTick()
  assert.equal(form.preferred.value, 'c')
  form.prefer('b')
  team.value = { models: ['a', 'c'], defaultModel: 'a' }
  await nextTick()
  assert.equal(form.preferred.value, 'b')
  assert.match(form.problem.value, /重新载入/)
  form.reset()
  assert.deepEqual(form.selection.value, team.value)
})
