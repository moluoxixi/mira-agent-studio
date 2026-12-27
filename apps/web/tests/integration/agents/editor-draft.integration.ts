import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { visit, deferred, type Row } from '../../helpers/studio.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import { explain, PlatformError, requestId } from '../../../src/utils/request/platform.ts'
import * as studio from '../../../src/modules/workbench/agent/studio.ts'

const model = { id: 'basic', version: 1, preferred: true }
function draft(revision: number) {
  return {
    revision,
    title: '库存台账 ' + revision,
    config: {
      prompt: '复核库存',
      delivery: 'whole',
      execution: 'answer',
      model,
      environmentId: 'store',
      tools: [],
    },
  }
}
async function openEditor(t: TestContext, path = 'agents/edit/a/d') {
  const { mount, imports, studio: shell } = visit(t, path)
  const saves: Row[] = []
  const reads: Row[] = []
  const navigations: string[] = []
  const first = deferred<number>()
  const trial = t.mock.fn()
  imports['router/navigation'] = { ...shell, go: (target: string) => navigations.push(target) }
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = {
    can: (name: string) => ['agents.draft', 'agents.save'].includes(name),
    explain,
    PlatformError,
    requestId,
  }
  imports['modules/workbench/agent/studio'] = studio
  imports['modules/workbench/agent/client'] = {
    editorOptions: async () => ({
      models: [model],
      environments: [{ environmentId: 'store', preferred: true }],
    }),
    readDraft: async (input: Row) => draft(reads.push(input)),
    saveDraft: async (key: Row, content: Row) => {
      saves.push({ key, content })
      return saves.length === 1 ? first.promise : key.expectedRevision + 1
    },
  }
  imports['modules/workbench/agent/trial'] = { testDraft: trial }
  imports['modules/workbench/tasks/public'] = { toolLabel: (name: string) => name }
  const page = await mount('modules/workbench/agent/components/DraftEditor/index')
  assert.equal(page.loaded.value, true)
  return { page, first, trial, reads, saves, navigations, ui: shell.ui }
}
test('保存期间继续输入保留本地内容，试跑与送审仍需先保存新修改', async (t) => {
  const { page, first, saves, ui, trial } = await openEditor(t)
  page.draft.value.title = '第一次修改'
  const pending = page.save()
  page.draft.value.title = '继续修改'
  await page.save()
  assert.equal(saves.length, 1)
  assert.equal(saves[0].content.title, '第一次修改')
  first.resolve(2)
  await pending
  assert.equal(page.draft.value.title, '继续修改')
  assert.equal(page.draft.value.revision, 2)
  assert.match(page.ready.value, /先保存/)
  await page.trial()
  assert.equal(trial.mock.callCount(), 0)
  assert.ok(ui.dirty)
  await page.save()
  assert.equal(saves[1].key.expectedRevision, 2)
  assert.equal(saves[1].content.title, '继续修改')
  assert.equal(ui.dirty, false)
})

test('遇到版本冲突只核对原地址的草稿，人工确认前保留本地修改', async (t) => {
  const { page, first, saves, reads, ui } = await openEditor(t)
  page.draft.value.title = '本地'
  const pending = page.save()
  first.reject(new PlatformError(409, 'REVISION_CONFLICT'))
  await pending
  assert.deepEqual(reads, Array(2).fill({ agentId: 'a', draftId: 'd' }))
  assert.deepEqual(page.differences.value, [{ name: '名称', mine: '本地', saved: '库存台账 2' }])
  assert.equal(page.draft.value.revision, 1)
  assert.equal(saves.length, 1)
  page.acceptBase()
  assert.equal(ui.dirty, true)
  assert.equal(page.draft.value.title, '本地')
  await page.save()
  assert.equal(saves[1].key.expectedRevision, 2)
  assert.notEqual(saves[0].key.requestId, saves[1].key.requestId)
  assert.equal(ui.dirty, false)
})
test('写入结果未知时只在手动原样重试时沿用操作号', async (t) => {
  const { page, first, saves } = await openEditor(t)
  page.draft.value.title = '重新核对'
  const pending = page.save()
  first.reject(new TypeError('offline'))
  await pending
  assert.match(page.error.value, /连接中断/)
  assert.equal(saves.length, 1)
  await page.save()
  assert.deepEqual(saves[0], saves[1])
})

test('新建草稿只带已选默认模型和环境，保存确认后直达对应稿件', async (t) => {
  const { page, first, saves, navigations, reads } = await openEditor(t, 'agents/new')
  assert.deepEqual(page.draft.value.config, {
    delivery: 'whole',
    execution: 'answer',
    model: { id: 'basic', version: 1 },
    environmentId: 'store',
    tools: [],
  })
  page.draft.value.title = '新稿'
  const pending = page.save()
  assert.deepEqual(navigations, [])
  first.resolve(1)
  await pending
  const { agentId, draftId, expectedRevision } = saves[0].key
  assert.equal(expectedRevision, 0)
  assert.equal(reads.length, 0)
  assert.deepEqual(navigations, ['agents/edit/' + agentId + '/' + draftId])
})

test('保存过程中离开编辑页，迟到的成功或冲突响应不跳转或重新读稿', async (t) => {
  for (const conflict of [true, false]) {
    const { page, first, navigations, reads, ui } = await openEditor(t, 'agents/new')
    page.draft.value.title = '正在保存'
    const pending = page.save()
    page.unmount()
    if (conflict) first.reject(new PlatformError(409, 'REVISION_CONFLICT'))
    else first.resolve(1)
    await pending
    assert.equal(ui.dirty, false)
    assert.deepEqual(navigations, [])
    assert.deepEqual(reads, [])
  }
})
