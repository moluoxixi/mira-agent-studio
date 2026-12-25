import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { nextTick, ref } from 'vue'
import { emptyConfig } from '@mira/domain/types'
import type { ResourceFile } from '@mira/contracts/files'
import { deferred, visit } from '../../../../../tests/helpers/studio.ts'
import { mountSetup } from '../../../../../tests/helpers/setup.ts'

function draft(t: TestContext) {
  const { imports, studio } = visit(t, 'workroom', {})
  const useDraft: typeof import('./useDraft.ts').useDraft =
    imports['modules/workbench/chat/composables/useDraft'].useDraft
  const first = deferred<ResourceFile>()
  let count = 0
  imports['utils/files/extract'].extractFile = (file: File) =>
    ++count === 1 ? first.promise : { name: file.name, text: '正文' }
  const { result, unmount } = mountSetup(t, () =>
    useDraft(ref(emptyConfig('local')), ref(true), ref(false), ref('')),
  )
  return { draft: result, first, studio, unmount }
}
test('草稿切换后读第二批文件，旧批次失败不会撤销新附件或修改幂等键', async (t) => {
  const { draft: d, first, studio } = draft(t)
  const old = d.addFiles([new File(['a'], '旧文件')])
  assert.equal(d.reading.value, true)
  d.reset()
  d.prompt.value = '新草稿'
  await d.addFiles([new File(['b'], '当前文件')])
  const key = d.nonce.value
  first.reject(new Error('旧文件读取错误'))
  await old
  await nextTick()
  assert.deepEqual(
    d.files.value.map((f) => f.name),
    ['当前文件'],
  )
  assert.equal(d.nonce.value, key)
  assert.equal(d.reading.value, false)
  assert.equal(studio.ui.dirty, true)
  d.reset()
  await nextTick()
  assert.notEqual(d.nonce.value, key)
  assert.equal(studio.ui.dirty, false)
})
test('离开后不再追加附件，一批超限时整批退回且能继续添加', async (t) => {
  const a = draft(t)
  const job = a.draft.addFiles([new File(['x'], '不应加入')])
  a.unmount()
  a.first.resolve({ name: '不应加入', text: '读取结束' })
  await job
  assert.deepEqual(a.draft.files.value, [])
  const b = draft(t)
  b.first.resolve({ name: '超限', text: '字'.repeat(120001) })
  await assert.rejects(b.draft.addFiles([new File(['1'], '超限'), new File(['2'], '应一并退回')]), /12 万字/)
  assert.deepEqual([...b.draft.files.value], [])
  assert.equal(b.draft.reading.value, false)
  await b.draft.addFiles([new File(['3'], '重试')])
  assert.equal(b.draft.files.value[0].name, '重试')
})
