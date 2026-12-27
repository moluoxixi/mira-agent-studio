import assert from 'node:assert/strict'
import test from 'node:test'
import { testDraft } from '../../../src/modules/workbench/agent/trial.ts'
import { visit, deferred } from '../../helpers/studio.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import { explain, PlatformError, requestId } from '../../../src/utils/request/platform.ts'
import * as studio from '../../../src/modules/workbench/agent/studio.ts'
import { setImmediate } from 'node:timers/promises'

const key = { agentId: 'a', draftId: 'd', expectedRevision: 1, requestId: 'once' }
const question = { question: '清点' }
const start = { runId: 'trial', type: 'started', delivery: 'stream' }
const partial = { runId: 'trial', type: 'snapshot', answer: '盘点' }
const receipt = { ...partial, type: 'receipt', receiptId: 'frame', answer: '盘点完成🔎' }
const result = { runId: 'trial', delivery: 'stream', state: 'verified', answer: receipt.answer }
const done = { type: 'result', result }

test('跨窗口换题后只按重新读取的修订试跑和送审，读取在途不能覆盖编辑', async (t) => {
  const { mount, imports } = visit(t, 'agents/edit/a/d', {})
  const model = { id: 'clerk', version: 1 }
  const set = (revision: number) => ({
    revision,
    items: [{ id: 'same', question: '第' + revision + '题', contains: '核对' }],
  })
  const later = deferred<ReturnType<typeof set>>()
  const revisions: number[] = []
  let reads = 0
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, explain, PlatformError, requestId }
  imports['modules/workbench/agent/studio'] = studio
  imports['modules/workbench/agent/client'] = {
    editorOptions: async () => ({ models: [model], environments: [{ environmentId: 'env' }] }),
    readDraft: async () => ({
      revision: 1,
      title: '盘点',
      config: { model, environmentId: 'env', prompt: '盘点', delivery: 'whole', execution: 'answer' },
    }),
    readSamples: async () => (++reads < 3 ? set(reads) : later.promise),
    submitDraft: async (change: { expectedSampleRevision: number }) => {
      revisions.push(change.expectedSampleRevision)
    },
  }
  imports['modules/workbench/agent/trial'] = {
    trialStatus: async () => ({ sampleRevision: 2, delivery: 'whole', verified: true }),
    testDraft: async (change: { expectedSampleRevision: number }) => {
      revisions.push(change.expectedSampleRevision)
      return result
    },
  }
  const page = await mount('modules/workbench/agent/components/DraftEditor/index')
  assert.match(page.gate.value, /其他窗口/)
  await page.refreshSamples()
  await setImmediate()
  assert.equal(page.sampleSet.value.items[0].question, '第2题')
  assert.equal(page.gate.value, '')
  await page.trial(0)
  await page.submit()
  assert.deepEqual(revisions, [2, 2])
  const pending = page.refreshSamples()
  page.sampleSet.value.items[0].question = '编辑中的问题'
  later.resolve(set(3))
  await pending
  assert.equal(page.sampleSet.value.items[0].question, '编辑中的问题')
  assert.equal(page.changedSet.value, true)
})
function sse(...frames: { type: string }[]) {
  return new Response(
    frames.map((frame) => 'event: ' + frame.type + '\ndata: ' + JSON.stringify(frame) + '\n\n').join(''),
    {
      headers: { 'Content-Type': 'text/event-stream' },
    },
  )
}
test('编辑器按试跑号确认完整回答，仅重读结果时不再次确认', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls++
    assert.equal(init.method, 'POST')
    const body = JSON.parse(String(init.body))
    if (url === '/api/run') {
      assert.equal(new Headers(init.headers).get('accept'), 'text/event-stream')
      assert.deepEqual(body, { ...key, ...question })
      return calls === 1 ? sse(start, partial, receipt, done) : sse(done)
    }
    assert.equal(url, '/api/v1/agents/trialReceipt')
    assert.deepEqual(body, { runId: 'trial', receiptId: 'frame' })
    return Response.json({ runId: 'trial', received: true })
  })
  const seen: string[] = []
  const run = () =>
    testDraft(key, question, new AbortController().signal, (r, end) =>
      seen.push(String(end) + ' ' + (r.answer ?? '')),
    )
  assert.deepEqual(await run(), result)
  assert.deepEqual(await run(), result)
  assert.deepEqual(seen, ['false ', 'false 盘点', 'true 盘点完成🔎'])
  assert.equal(calls, 3)
})
test('试跑停止、串号、整段提前出字和缺接收回执均不确认', async (t) => {
  let frames: { type: string }[] = []
  const mock = t.mock.method(globalThis, 'fetch', async () => sse(...frames))
  for (const row of [
    [start, partial, receipt, done],
    [start, { ...receipt, runId: 'other' }],
    [{ ...start, delivery: 'whole' }, partial],
    [start, done],
    [start],
  ]) {
    frames = row
    const controller = new AbortController()
    await assert.rejects(
      testDraft(key, question, controller.signal, (r) => {
        if (r.answer === partial.answer) controller.abort()
      }),
    )
  }
  assert.equal(mock.mock.calls.length, 5)
})
