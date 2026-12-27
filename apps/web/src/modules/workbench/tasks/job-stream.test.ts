import assert from 'node:assert/strict'
import test from 'node:test'
import type { JobEvent } from '@mira/contracts/jobs/events'
import { followJob } from './job-stream.ts'

test('ARCH-03 · 前端接收器跨 UTF-8 分段去重，跳号后以最后确认值续读', async (t) => {
  const encoder = new TextEncoder()
  let data = ''
  const headers = new Headers({ 'Content-Type': 'text/event-stream' })
  t.mock.method(globalThis, 'fetch', async () => {
    const bytes = encoder.encode(data)
    return new Response(
      new ReadableStream({
        start(c) {
          for (const n of bytes) c.enqueue(Uint8Array.of(n))
          c.close()
        },
      }),
      { headers },
    )
  })
  const seen: number[] = []
  let text = ''
  const receive = {
    online() {},
    event(e: JobEvent) {
      seen.push(e.seq)
    },
    answer(f: { text: string }) {
      text += f.text
    },
    reset() {},
    revoked() {},
    end() {},
  }
  const event = (seq: number) =>
    'id: ' + seq + '\nevent: job\ndata: ' + JSON.stringify({ seq, job: 'abc' }) + '\n\n'
  data = event(11) + event(11) + event(13)
  await assert.rejects(followJob('t', 'abc', 'u', 10, new AbortController().signal, receive), /补读/)
  data = event(12) + 'event: answer\ndata: {"text":"中文🎉"}\n\nevent: end\ndata: {}\n\n'
  await followJob('t', 'abc', 'u', 11, new AbortController().signal, receive)
  assert.deepEqual(seen, [11, 12])
  assert.equal(text, '中文🎉')
})

import { isReviewReport } from '@mira/contracts/jobs/platform'

test('协作记录按实例分列费用，不能将未释放的结果或自由文本作为复核结论', () => {
  const parent = { amountE8: 130, released: true }
  const step = { ...parent, agentId: 'stock', version: 2, step: 'review-1', state: 'done', result: '通过' }
  assert.ok(isReviewReport({ parent, items: [step] }))
  assert.ok(isReviewReport({ parent, items: [{ ...step, state: 'waiting', result: undefined }] }))
  for (const change of [
    { result: '仓储账号' },
    { state: 'waiting' },
    { released: false },
    { amountE8: 2.5 },
    { version: 0 },
  ]) {
    assert.ok(!isReviewReport({ parent, items: [{ ...step, ...change }] }))
  }
  assert.ok(!isReviewReport({ parent, items: [step, step] }))
})
