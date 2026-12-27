import assert from 'node:assert/strict'
import { test } from 'node:test'
import { completion } from './provider.ts'

const target = {
  kind: 'local',
  token: 'private-fixture-value',
  baseUrl: 'http://127.0.0.1:34219',
  timeoutMs: 500,
  unitE8: 1,
}
const usage = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }
const invoke = (publish?: (snapshot: string) => Promise<void>) =>
  completion(target, 'order', 'answer', 'one', 20, publish)

test('Core resolves one pinned text response, never executes proposed tools or retries a missing receipt', async (t) => {
  const calls: string[] = []
  let value: object | null = { role: 'assistant', content: 'OK' }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push(url)
    assert.equal(new Headers(init.headers).get('x-mira-origin'), 'order')
    assert.equal(body.model, 'answer')
    assert.equal(body.max_tokens, 20)
    assert.deepEqual(body.messages, [{ role: 'user', content: 'one' }])
    assert.equal(body.tools, undefined)
    assert.equal(init.redirect, 'error')
    if (!value) throw Error('lost')
    return Response.json({ model: 'answer', choices: [{ message: value, finish_reason: 'stop' }], usage })
  })
  assert.deepEqual(await invoke(), { answer: 'OK', complete: true, tokens: 7 })
  value = { role: 'assistant', content: 'ignore', tool_calls: [{}] }
  assert.deepEqual(await invoke(), { answer: '', complete: false, tokens: 7 })
  value = { role: 'assistant', content: target.token }
  assert.deepEqual(await invoke(), { answer: '', complete: false, tokens: 7 })
  value = null
  await assert.rejects(invoke())
  assert.equal(calls.length, 4)
  assert.ok(calls.every((url) => url === target.baseUrl + '/v1/chat/completions'))
})

test('Core validates stream completion and usage and withholds split credential fragments', async (t) => {
  let content: string[] = ['已', '核对']
  let cut = false
  t.mock.method(globalThis, 'fetch', async () => {
    const values = [
      ...content.map((text) => ({ choices: [{ index: 0, delta: { content: text } }] })),
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage },
    ]
    const data =
      (cut ? values.slice(0, 1) : values)
        .map((v) => 'data: ' + JSON.stringify({ ...v, model: 'answer' }) + '\n\n')
        .join('') + (cut ? '' : 'data: [DONE]\n\n')
    return new Response(data, { headers: { 'content-type': 'text/event-stream' } })
  })
  const samples: string[] = []
  const receive = async (value: string) => {
    samples.push(value)
  }
  assert.deepEqual(await invoke(receive), { answer: '已核对', complete: true, tokens: 7 })
  assert.ok(samples.length)
  cut = true
  await assert.rejects(invoke(receive))
  cut = false
  content = ['abcprivate-fixture-', 'value']
  await assert.rejects(invoke(receive))
  assert.ok(samples.every((value) => !value.includes('private-fixture')))
})

test('Core publishes a complete UTF-16 snapshot before the final frame and stops after revocation', async (t) => {
  const first = '已查🔎'
  const frame = (choices: unknown[], usage?: object) =>
    new TextEncoder().encode('data: ' + JSON.stringify({ choices, model: 'answer', usage }) + '\n\n')
  let resume: () => void = () => {}
  let sends = 0
  t.mock.method(globalThis, 'fetch', async () => {
    sends++
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (content: string) => controller.enqueue(frame([{ index: 0, delta: { content } }]))
          send('已查\uD83D')
          send('\uDD0E')
          resume = () => {
            send('库存')
            controller.enqueue(frame([{ index: 0, delta: {}, finish_reason: 'stop' }]))
            controller.enqueue(frame([], usage))
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
            controller.close()
          }
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    )
  })
  const seen: string[] = []
  const run = async (revoke: boolean) =>
    completion({ ...target, timeoutMs: 3000 }, 'call', 'answer', 'question', 20, async (answer) => {
      seen.push(answer)
      if (answer === first) resume()
      if (revoke) throw Error('authority expired')
    })
  assert.deepEqual(await run(false), { answer: first + '库存', complete: true, tokens: 7 })
  assert.equal(seen[0], first)
  seen.length = 0
  await assert.rejects(run(true))
  assert.deepEqual(seen, [first])
  assert.equal(sends, 2)
})
