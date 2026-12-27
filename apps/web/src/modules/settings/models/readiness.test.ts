import assert from 'node:assert/strict'
import test from 'node:test'
import { evidence, draftIssue, readModelImpact } from './readiness.ts'
test('T04 停用前区分被引用但未调用的版本、待核费用和未开放的范围', () => {
  const input = {
    items: [],
    dependencies: {
      releases: 2,
      deployments: 3,
      pilots: 1,
      candidates: 1,
      jobs: 4,
      waiting: 2,
      pending: 1,
      heldE8: 200,
    },
  }
  assert.deepEqual(readModelImpact(input), input)
  assert.deepEqual(readModelImpact({ items: [], dependencies: { pending: 0 } }).dependencies, { pending: 0 })
  assert.throws(() => readModelImpact({ items: [] }))
  assert.throws(() => readModelImpact({ ...input, dependencies: { pending: -1 } }))
  assert.throws(() => readModelImpact({ ...input, dependencies: { pending: 1, jobs: 1, waiting: 3 } }))
  assert.throws(() => readModelImpact({ ...input, items: [{ purpose: 'chat', state: 'done', calls: -1 }] }))
})
test('T21 绑定精确版本与最近一次探测，未知或失败后不得误用旧结果', () => {
  const row = { id: 'basic', version: 1 }
  const run = { ...row, state: 'verified', createdMs: 2000, runId: 'confirmed' }
  assert.equal(evidence(row, [run])?.runId, 'confirmed')
  assert.equal(evidence({ ...row, version: 2 }, [run]), undefined)
  assert.equal(evidence(row, [run, { ...run, createdMs: 3000, state: 'unknown' }]), undefined)
  assert.equal(evidence(row, [{ ...run, state: 'failed' }]), undefined)
})
test('T04 限制输出长度，不接受越界或路径穿越的模型名', () => {
  assert.equal(draftIssue('basic', 'provider/chat', 8192, 256), '')
  assert.ok(draftIssue('basic', '../chat', 8192, 256))
  assert.ok(draftIssue('basic', 'provider/chat', 128, 128))
})
