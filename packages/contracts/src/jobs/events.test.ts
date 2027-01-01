import assert from 'node:assert/strict'
import test from 'node:test'
import { isProgressPage, progressFrame } from './platform.ts'

const item = { seq: 8, attemptId: 'first', type: 'running', occurredMs: 5 }
function frame(id: string) {
  return 'event: running\r\nid: ' + id + '\r\ndata: ' + JSON.stringify(item)
}

test('进度帧只接受精确匹配的正整数游标，心跳不推进进度', () => {
  assert.deepEqual(progressFrame(frame('8'), 'job'), { name: 'progress', data: item })
  assert.equal(progressFrame(': ping', 'job'), undefined)
  for (const id of ['', '0', '-1', '08', '8e0', '8.0', '8 ', '9007199254740992', '7'])
    assert.throws(() => progressFrame(frame(id), 'job'))
  assert.throws(() => progressFrame(frame('8') + '\nid: 8', 'job'))
  assert.throws(() => progressFrame(frame('8').replace('event: running', 'event: done'), 'job'))
})

test('续接页必须承接已确认游标，不能跳号、重放或用缺少快照的重置覆盖记录', () => {
  const page = { lastSeq: 8, terminal: false, items: [item] }
  assert.ok(isProgressPage(page, 'job', 7))
  assert.ok(!isProgressPage(page, 'job', 6))
  assert.ok(!isProgressPage(page, 'job', 8))
  assert.ok(!isProgressPage({ ...page, reset: true, items: [] }, 'job', 7))
  assert.ok(isProgressPage({ ...page, items: [] }, 'job', 8))
})
