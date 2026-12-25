import { deferred } from '../../../../../tests/helpers/deferred.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, ref, shallowRef } from 'vue'
import type { PolicyLibrary } from '@mira/domain/knowledge'
import type { ResourceFile } from '@mira/contracts/files'
import { useDocumentBatch } from './useDocumentBatch.ts'

function batch() {
  const context = effectScope()
  const id = ref('a')
  const allowed = ref(true)
  const first = deferred<ResourceFile>()
  let count = 0
  const lib = shallowRef({ documents: [{ name: '原文' }] } as PolicyLibrary)
  const state = context.run(() =>
    useDocumentBatch(
      lib,
      () => id.value + '-' + allowed.value,
      () => allowed.value,
      async (file) => {
        if (++count === 1) return first.promise
        return { name: file.name, text: '本次资料' }
      },
    ),
  )!
  return { state, id, allowed, first, context }
}
test('导入时切库再切回，晚到的旧附件不会替换新一批资料', async (t) => {
  const { state, id, first, context } = batch()
  t.after(() => context.stop())
  const previous = state.prepare([new File(['a'], '历史附件')])
  id.value = 'b'
  id.value = 'a'
  assert.equal(await state.prepare([new File(['b'], '本次资料')]), true)
  first.resolve({ name: '历史附件', text: '历史内容' })
  assert.equal(await previous, false)
  assert.equal(state.reading.value, false)
  assert.deepEqual(
    state.pending.value.map((f) => f.name),
    ['本次资料'],
  )
  state.pending.value[0].name = ' 原文 '
  assert.ok(state.conflict.value)
  id.value = 'b'
  assert.deepEqual(state.pending.value, [])
})
test('授权变化或离开知识库后，不再打开导入确认', async () => {
  for (const transition of ['revoke', 'unmount']) {
    const { state, allowed, first, context } = batch()
    try {
      const job = state.prepare([new File(['a'], '未确认')])
      if (transition === 'revoke') allowed.value = false
      else context.stop()
      first.resolve({ name: '已读', text: '原文' })
      assert.equal(await job, false)
      assert.deepEqual(state.pending.value, [])
    } finally {
      context.stop()
    }
  }
})

test('只向当前知识库报告读取失败，切库后的旧错误不会打断新导入', async (t) => {
  for (const changed of [false, true]) {
    const { state, id, first, context } = batch()
    t.after(() => context.stop())
    const job = state.prepare([new File(['a'], '旧文件')])
    if (changed) id.value = 'b'
    first.reject(new Error('读取失败'))
    if (changed) assert.equal(await job, false)
    else await assert.rejects(job, /读取失败/)
    assert.equal(state.reading.value, false)
    assert.equal(await state.prepare([new File(['b'], '新文件')]), true)
    assert.deepEqual(
      state.pending.value.map((f) => f.name),
      ['新文件'],
    )
  }
})

test('多文件部分解析失败保留已读文档，重试只处理该文件，撤权时一起清空', async (t) => {
  const { state, allowed, first, context } = batch()
  t.after(() => context.stop())
  const job = state.prepare([new File(['1'], '失败项'), new File(['2'], '完整项')], true)
  first.reject(new Error('暂时无法读取'))
  assert.equal(await job, true)
  assert.equal(state.pending.value.length, 1)
  assert.equal(state.failed.value[0].reason, '暂时无法读取')
  await state.retry(0)
  assert.deepEqual(
    state.pending.value.map((f) => f.name),
    ['完整项', '失败项'],
  )
  assert.equal(state.failed.value.length, 0)
  allowed.value = false
  assert.equal(state.pending.value.length, 0)
})
