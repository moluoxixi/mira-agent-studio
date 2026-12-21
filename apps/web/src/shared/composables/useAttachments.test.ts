import test from 'node:test'
import assert from 'node:assert/strict'
import { useAttachments, attachmentLimit } from './useAttachments.ts'
import { mountSetup } from '../../../tests/helpers/setup.ts'
import { deferred } from '../../../tests/helpers/deferred.ts'
import type { ResourceFile } from '@mira/contracts/files'

test('第二批读取途中移除的附件不会复现，重复选择不会覆盖在途批次', async (t) => {
  const next = deferred<ResourceFile>()
  const { result: a } = mountSetup(t, () =>
    useAttachments(async (f) => (f.name === 'b' ? next.promise : { name: f.name, text: '文字' })),
  )
  await a.append([new File([], 'a')])
  const read = a.append([new File([], 'b')])
  assert.match(a.why.value, /读取/)
  a.files.value.splice(0, 1)
  await a.append([new File([], 'c')])
  next.resolve({ name: 'b', text: '乙' })
  await read
  assert.deepEqual(a.files.value, [{ name: 'b', text: '乙' }])
  assert.equal(a.why.value, '')
})

test('附件的数量和字数在复用与选取时共用限额，失败的批次不部分写入', async (t) => {
  const { result: a } = mountSetup(t, () =>
    useAttachments(async (f) => ({ name: f.name, text: await f.text() })),
  )
  const file = (n: number) => new File(['字'.repeat(n)], '表')
  await a.append([file(119997)])
  await assert.rejects(a.append([file(1), file(3)]), /12 万字/)
  assert.equal(a.files.value.length, 1)
  assert.match(attachmentLimit(a.files.value, [{ name: '长', text: '1234' }]), /12 万字/)
  await a.append([file(1), file(1), file(1)])
  assert.equal(a.files.value.length, 4)
  assert.match(a.why.value, /4 份/)
  await assert.rejects(a.append([file(0)]), /4 份/)
  a.clear()
  assert.equal(a.files.value.length, 0)
  assert.equal(a.why.value, '')
})
