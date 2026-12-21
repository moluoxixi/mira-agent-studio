import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeFrame, encodeFrame, parseCursor, type JobEvent } from './events.ts'

test('任务事件游标只接受可精确表示的十进制非负整数', () => {
  for (const s of ['', '01', '-1', '1e2', '1.0', '9007199254740992', ' 0'])
    assert.equal(parseCursor(s), undefined)
  for (const n of [0, 9, Number.MAX_SAFE_INTEGER]) assert.equal(parseCursor(String(n)), n)
})
test('事件记录可通过 SSE 往返，心跳和未识别的事件不影响游标', () => {
  const event: JobEvent = {
    job: '任务',
    session: 's',
    id: 'id',
    seq: 8,
    status: 'done',
    attempt: 1,
    at: 5,
    type: 'done',
  }
  const frame = encodeFrame('job', event, event.seq)
  assert.deepEqual(decodeFrame(frame), { name: 'job', data: event })
  assert.equal(decodeFrame(': ping'), undefined)
  assert.equal(decodeFrame('event: future\ndata: abc'), undefined)
  assert.deepEqual(decodeFrame('event: answer\r\ndata: {\r\ndata: "text":"你好"}')?.data, { text: '你好' })
  assert.throws(() => decodeFrame(frame.replace('id: 8', 'id: 7')))
  assert.throws(() => decodeFrame('event: reset\ndata: {"oldest":-1}'))
  assert.throws(() => decodeFrame('event: job\ndata: {"job":"s","seq":"1"}'))
})
