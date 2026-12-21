import assert from 'node:assert/strict'
import test from 'node:test'
import type { JobEvent } from '@mira/contracts/jobs/events'
import { eventNumber, timelineRows } from './timeline.ts'

test('时间线只合并相邻、同一执行和同轮的回答，并保留真实编号范围与末帧字数', () => {
  const event = (seq: number, info: Partial<JobEvent> = {}): JobEvent => ({
    id: String(seq),
    job: 'j',
    session: 'c',
    seq,
    at: seq,
    attempt: 1,
    type: 'text',
    run: 'a',
    status: 'running',
    chars: seq * 5,
    ...info,
  })
  const input = [
    event(1),
    event(2),
    event(3),
    event(5),
    event(6, { run: 'b' }),
    event(7, { run: 'b', attempt: 2 }),
    event(8, { type: 'done' }),
  ]
  const rows = timelineRows(input)
  assert.deepEqual(rows.map(eventNumber), ['8', '7', '6', '5', '1–3'])
  assert.equal(rows.at(-1)?.chars, 15)
  assert.equal(input[0].seq, 1)
  assert.ok(!('fromSeq' in input[2]))
  assert.deepEqual(timelineRows([]), [])
})
