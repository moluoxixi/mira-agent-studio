import test from 'node:test'
import assert from 'node:assert/strict'
import { shallowRef } from 'vue'
import * as upgrades from '@mira/contracts/upgrades'
import { visit } from '../../helpers/studio.ts'
import { assertGuardedButtons, compileView } from '../../helpers/vue.ts'
import { explain } from '../../../src/utils/request/platform.ts'

const file = 'modules/workbench/agent/components/UpgradePanel/index'
const resource = 'modules/workbench/agent/upgrades'
const key = {
  eventId: '1'.repeat(64),
  sourceId: '2'.repeat(64),
  targetId: '3'.repeat(64),
  stamp: '4'.repeat(64),
  agentId: 'shelf',
  version: 1,
}
const original = {
  title: '补货助手',
  kind: 'skill',
  resourceId: 'stock',
  from: 1,
  to: 2,
  difference: 'compatible',
  key,
}
const batch = { batchId: 'batch', count: 2 }

test('版本页明确确认后才起稿，响应丢失查原号，处理中切换空间停止后续项', async (t) => {
  assertGuardedButtons(compileView(file + '.vue').source)
  const { mount, imports, read } = visit(t, 'agents/versions')
  const principal = shallowRef({ space: 'north' })
  const steps: string[] = []
  let history = false
  imports['utils/request/platform'] = {
    principal,
    can: () => true,
    explain,
    requestId: () => 'original',
    post: async (path: string, input: Record<string, unknown>) => {
      assert.equal(path, '/api/v1/creation/upgradeDrafts')
      steps.push(String(input.step))
      if (input.step === 'history') {
        if (!history) return { items: [] }
        assert.equal(input.requestId, 'original')
        return { items: [{ ...batch, processed: 0, createdMs: 111 }] }
      }
      if (input.step === 'list')
        return {
          items: [
            original,
            { ...original, key: { ...key, agentId: 'warehouse' } },
            { ...original, key: { ...key, agentId: 'review' }, difference: 'definition' },
          ],
          partial: false,
        }
      if (input.step === 'start') {
        assert.equal(input.requestId, 'original')
        assert.deepEqual(input.items, [key, { ...key, agentId: 'warehouse' }])
        history = true
        throw new TypeError('connection lost')
      }
      assert.equal(input.step, 'advance')
      assert.equal(input.batchId, batch.batchId)
      assert.equal(input.slot, 0)
      principal.value = { space: 'south' }
      return {
        batchId: 'batch',
        slot: 0,
        phase: 'created',
        agentId: 'shelf',
        version: 1,
        draftId: 'private',
        revision: 1,
      }
    },
  }
  imports['@mira/contracts/upgrades'] = upgrades
  for (const name of ['composables/useOperation', resource]) imports[name] = read(name + '.ts')
  const page = await mount(file)
  assert.equal(page.allowed.value, true)
  await page.load()
  const [first, second, review] = page.page.value.items
  page.toggle(review)
  assert.equal(page.picks.value.length, 0)
  assert.match(page.blocked(review), /核对/)
  page.toggle(first)
  page.toggle(second)
  await page.create()
  assert.deepEqual(steps, ['history', 'list'])
  page.confirming.value = true
  await page.create()
  assert.equal(page.pending.value, 'original')
  assert.ok(page.error.value)
  await page.recover()
  assert.equal(page.pending.value, '')
  assert.equal(page.history.value[0].batchId, 'batch')
  await page.resume(page.history.value[0])
  assert.deepEqual(steps, ['history', 'list', 'start', 'history', 'advance'])
  assert.deepEqual(page.results.value, [])
  assert.equal(page.active.value, undefined)
  assert.deepEqual(page.history.value, [])
  assert.equal(page.page.value, undefined)
})

test('核对其他客户端已办完的批次，途中断开后仍只读原结果', async (t) => {
  const { mount, imports, read } = visit(t, 'agents/versions')
  const completed = { ...batch, processed: batch.count, createdMs: 111 }
  const sent: Record<string, unknown>[] = []
  const query = (slot: number) => ({ step: 'result', batchId: batch.batchId, slot })
  imports['utils/request/platform'] = {
    principal: shallowRef({ space: 'north' }),
    can: () => true,
    explain,
    post: async (_path: string, input: Record<string, unknown>) => {
      if (input.step === 'history') return { items: [completed] }
      sent.push(input)
      if (sent.length === 2) throw new TypeError('connection lost')
      return { batchId: batch.batchId, slot: input.slot, phase: 'denied' }
    },
  }
  imports['@mira/contracts/upgrades'] = upgrades
  for (const name of ['composables/useOperation', resource]) imports[name] = read(name + '.ts')
  const page = await mount(file)
  await page.resume(completed)
  assert.ok(page.error.value)
  assert.deepEqual(sent, [query(0), query(1)])
  await page.resume(page.active.value)
  assert.deepEqual(sent, [query(0), query(1), query(0), query(1)])
  assert.equal(page.results.value.length, 2)
})

test('批次回执不允许越项或夹带撤权后的稿号', async (t) => {
  const { imports, read } = visit(t, 'agents/versions')
  const result = { batchId: batch.batchId, slot: 0, phase: 'denied' }
  let next = { ...result }
  imports['utils/request/platform'] = { post: async () => next }
  imports['@mira/contracts/upgrades'] = upgrades
  const { advanceUpgrade } = read(resource + '.ts')
  assert.deepEqual(await advanceUpgrade(batch.batchId, 0), result)
  await assert.rejects(advanceUpgrade('different', 0), /原编号/)
  await assert.rejects(advanceUpgrade('batch', 1), /原编号/)
  next = Object.assign({}, result, { draftId: 'private' })
  await assert.rejects(advanceUpgrade('batch', 0), /原编号/)
})
