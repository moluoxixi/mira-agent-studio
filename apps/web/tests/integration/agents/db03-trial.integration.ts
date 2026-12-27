import type { ResourceCommand } from '@mira/contracts/operations'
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
  const { mount, imports } = visit(t, 'agents/edit/a/d')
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
function sse(...frames: { type: string; result?: unknown }[]) {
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
      assert.deepEqual(body, { ...key, ...question, ...(calls > 1 && { lookupOnly: true }) })
      return calls === 1 ? sse(start, partial, receipt, done) : sse(done)
    }
    assert.equal(url, '/api/v1/agents/trialReceipt')
    assert.deepEqual(body, { runId: 'trial', receiptId: 'frame' })
    return Response.json({ runId: 'trial', received: true })
  })
  const seen: string[] = []
  const run = (lookupOnly = false) =>
    testDraft(
      { ...key, ...(lookupOnly && { lookupOnly: true }) },
      question,
      new AbortController().signal,
      (r, end) => seen.push(String(end) + ' ' + (r.answer ?? '')),
    )
  assert.deepEqual(await run(), result)
  assert.deepEqual(await run(true), result)
  assert.deepEqual(seen, ['false ', 'false 盘点', 'true 盘点完成🔎'])
  assert.equal(calls, 3)
})
test('按原号核对拒绝新投递帧、异模式回执和残缺结果，均不确认投递', async (t) => {
  const replies = [
    sse(start, partial, receipt, done),
    sse({ type: 'result', result: { ...result, delivery: 'whole' } }),
    new Response('event: result\ndata: {\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
  ]
  for (const reply of replies) {
    const mock = t.mock.method(globalThis, 'fetch', async () => reply)
    await assert.rejects(
      testDraft(
        { ...key, lookupOnly: true },
        { ...question, delivery: 'stream' },
        new AbortController().signal,
        () => assert.fail('不应投递'),
      ),
      { code: 'BAD_RESPONSE' },
    )
    assert.equal(mock.mock.calls.length, 1)
    mock.mock.restore()
  }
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

test('T70 隔离试跑须核对本题与运行证据，缺失、串号、夹带写操作及保留题与普通问题串用均不采信', async (t) => {
  const report = {
    policyRevision: 1,
    traceId: 'trial',
    sampleId: 'independent',
    requests: 3,
    pages: 3,
    rows: 3,
    deliveries: 1,
    writes: 0,
    issues: [],
  }
  let response: unknown = { ...result, report }
  const mock = t.mock.method(globalThis, 'fetch', async () => sse({ type: 'result', result: response }))
  const run = (sample = true) =>
    testDraft(
      key,
      sample ? { sampleId: 'independent' } : question,
      new AbortController().signal,
      () => {},
      sample,
    )
  assert.deepEqual(await run(), response)
  await assert.rejects(run(false), { code: 'BAD_RESPONSE' })
  for (const other of [
    undefined,
    { ...report, sampleId: 'other' },
    { ...report, traceId: 'other' },
    { ...report, issues: ['PAGINATION'] },
    { ...report, writes: 1 },
  ]) {
    response = { ...result, report: other }
    await assert.rejects(run(), { code: 'BAD_RESPONSE' })
  }
  response = {
    ...result,
    state: 'failed',
    report: { ...report, deliveries: 0, issues: ['MISSING', 'PAGINATION'] },
  }
  assert.deepEqual(await run(), response)
  assert.equal(mock.mock.calls.length, 8)
})

test('T70 作者只保存选定的生成题，保护保留题，核对原单时保留后续修改', async (t) => {
  const { mount, imports, studio: workspace } = visit(t, 'agents/edit/a/d')
  const holdout = { id: 'fixed', question: '独立题', contains: '核对', required: true, holdout: true }
  const manual = { id: 'keep', question: '手写题', contains: '原文' }
  const set = { revision: 3, items: [manual, holdout] }
  const saves: { row: unknown; key: string; lookupOnly: boolean }[] = []
  const sample = { question: '缺项时如何处理？', contains: '追问' }
  const draft = { agentId: 'a', draftId: 'd', revision: 2 }
  const suggested = {
    kind: 'agent',
    creationId: 'plan',
    revision: 5,
    batch: 3,
    state: 'completed',
    confirmed: ['title'],
    goal: '当日解释',
    forbidden: '',
    draft,
    support: { samples: [{ question: '第一题', contains: '不采纳' }, sample] },
  }
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = {
    can: (id: string) => id !== 'agents.curate' && id !== 'agents.submit',
    principal: { value: { actor: 'author' } },
    explain,
    PlatformError,
    requestId,
  }
  imports['modules/workbench/agent/studio'] = studio
  imports['modules/workbench/agent/client'] = {
    editorOptions: async () => ({ models: [], environments: [] }),
    readDraft: async () => ({ revision: 2, title: '整理', config: { tools: [] } }),
    readSamples: async () => structuredClone(set),
    readCreation: async () => suggested,
    saveSamples: async (_: string, row: unknown, { requestId: key, lookupOnly }: ResourceCommand) => {
      saves.push({ row, key, lookupOnly: !!lookupOnly })
      if (saves.length === 1) throw new TypeError('offline')
      if (saves.length === 2) throw new PlatformError(409, 'DELIVERY_UNKNOWN')
      if (saves.length === 3) throw new PlatformError(409, 'BAD_RESPONSE')
      return saves.length
    },
  }
  const page = await mount('modules/workbench/agent/components/DraftEditor/index')
  const panel = await mount(
    'modules/workbench/agent/components/CreationPanel/index',
    { kind: 'agent', draft, samples: page.sampleSet.value.items },
    (event: string, payload: unknown) => {
      if (event === 'sample') page.addSample(payload)
    },
  )
  panel.key.value = 'plan'
  await panel.restore()
  assert.deepEqual(page.sampleSet.value, set)
  panel.queueSample(1)
  panel.queueSample(1)
  assert.equal(page.sampleSet.value.items.length, 3)
  const added = {
    id: page.sampleSet.value.items[2].id,
    ...sample,
    required: false,
    origin: { creationId: 'plan', batch: 3, index: 1 },
  }
  assert.deepEqual(page.sampleSet.value.items, [manual, holdout, added])
  assert.equal(saves.length, 0)
  page.removeSample(1)
  assert.deepEqual(page.sampleSet.value.items, [manual, holdout, added])
  page.sampleSet.value.items[1].contains = '篡改'
  assert.match(page.sampleProblem.value, /保留题/)
  await page.persistSamples()
  assert.equal(saves.length, 0)
  page.sampleSet.value.items[1].contains = '核对'
  await page.persistSamples()
  assert.deepEqual(saves, [
    { row: { revision: 3, items: [manual, holdout, added] }, key: saves[0].key, lookupOnly: false },
  ])
  page.sampleSet.value.items.pop()
  assert.ok(workspace.ui.dirty)
  await page.refreshSamples()
  assert.ok(page.samplePending.value)
  page.sampleSet.value.items[0].question = '后续修改'
  for (let i = 1; i <= 3; i++) {
    assert.equal(page.sampleSet.value.revision, 3)
    assert.equal(page.success.value, '')
    await page.persistSamples()
    assert.deepEqual(saves[i], { ...saves[0], lookupOnly: true })
  }
  assert.equal(page.sampleSet.value.revision, 4)
  assert.equal(page.sampleSet.value.items[0].question, '后续修改')
  assert.equal(page.changedSet.value, true)
  assert.match(page.success.value, /后续修改/)
  assert.equal(page.sampleSet.value.items.length, 2)
  await page.persistSamples()
  assert.equal(saves[4].lookupOnly, false)
  assert.deepEqual(saves[4].row, { revision: 4, items: [{ ...manual, question: '后续修改' }, holdout] })
  assert.notEqual(saves[4].key, saves[0].key)
  assert.equal(page.changedSet.value, false)
})

test('T70 隔离试跑失联后只按原模式和操作号回查，换题后清掉原回执', async (t) => {
  const { mount, imports } = visit(t, 'agents/edit/a/d')
  const model = { id: 'clerk', version: 1 }
  const binding = {
    serviceId: 'branches',
    version: 1,
    name: 'inventory',
    toolVersion: 3,
    definitionDigest: 'a'.repeat(43),
  }
  const check = { binding }
  const commands: { change: Parameters<typeof testDraft>[0]; input: unknown }[] = []
  let revision = 1
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, explain, PlatformError, requestId }
  imports['modules/workbench/agent/studio'] = studio
  imports['modules/workbench/agent/checks'] = await import('../../../src/modules/workbench/agent/checks.ts')
  imports['modules/workbench/agent/client'] = {
    editorOptions: async () => ({ models: [model], environments: [{ environmentId: 'env' }] }),
    readDraft: async () => ({
      revision: 2,
      title: '整理',
      config: {
        model,
        environmentId: 'env',
        prompt: '盘点',
        delivery: 'whole',
        execution: 'answer',
        tools: [{ ...binding, policy: { action: 'stock.read', effect: 'read' } }],
      },
    }),
    readSamples: async () => ({
      revision,
      items: [{ id: 'x', holdout: true, required: true, question: '请核对', contains: '核验', check }],
    }),
  }
  imports['modules/workbench/agent/trial'] = {
    trialStatus: async () => ({ sampleRevision: revision, delivery: 'whole', verified: true }),
    testDraft: async (
      change: Parameters<typeof testDraft>[0],
      input: unknown,
      signal: AbortSignal,
      _progress: unknown,
      isolated: boolean,
    ) => {
      assert.ok(isolated)
      commands.push({ change, input })
      if (commands.length === 1) throw new PlatformError(502, 'BAD_RESPONSE')
      if (commands.length === 2) throw new PlatformError(409, 'DELIVERY_UNKNOWN')
      if (commands.length === 3)
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      return { ...result, delivery: 'whole', report: { traceId: 'trial', sampleId: 'x' } }
    },
  }
  const page = await mount('modules/workbench/agent/components/DraftEditor/index')
  page.mode.value = 'whole'
  await page.trial(0)
  assert.ok(page.waitingTrials.value['sample-x'])
  assert.equal(Object.hasOwn(page.results.value, 'sample-x'), false)
  page.mode.value = 'stream'
  await page.trial(0)
  assert.ok(page.waitingTrials.value['sample-x'])
  assert.equal(Object.hasOwn(page.results.value, 'sample-x'), false)
  const checking = page.trial(0)
  page.stopTrial()
  await checking
  assert.ok(page.waitingTrials.value['sample-x'])
  await page.trial(0)
  assert.ok(!('lookupOnly' in commands[0].change))
  assert.deepEqual(
    commands.slice(1),
    Array(3).fill({ ...commands[0], change: { ...commands[0].change, lookupOnly: true } }),
  )
  assert.equal(page.waitingTrials.value['sample-x'], undefined)
  assert.equal(page.results.value['sample-x'].state, 'verified')
  await page.trial(0)
  assert.notEqual(commands[4].change.requestId, commands[0].change.requestId)
  assert.ok(!('lookupOnly' in commands[4].change))
  revision++
  await page.refreshSamples()
  assert.deepEqual(page.results.value, {})
})

test('T67 原稿修订未变时重新匹配仍需清掉旧回执并读回本次试跑条件', async (t) => {
  const { mount, imports } = visit(t, 'agents/edit/a/d')
  const model = { id: 'm', version: 1 }
  let checks = 0
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, explain, PlatformError, requestId }
  imports['modules/workbench/agent/studio'] = studio
  imports['modules/workbench/agent/client'] = {
    editorOptions: async () => ({ models: [model], environments: [{ environmentId: 'env' }] }),
    readDraft: async () => ({
      revision: 4,
      title: '核对库存',
      config: { model, environmentId: 'env', prompt: '盘点', delivery: 'whole', execution: 'answer' },
    }),
    readSamples: async () => ({ revision: 0, items: [] }),
  }
  imports['modules/workbench/agent/trial'] = {
    trialStatus: async () => ({
      sampleRevision: 0,
      delivery: 'whole',
      verified: ++checks === 1,
      needsTrial: checks !== 1,
    }),
  }
  const page = await mount('modules/workbench/agent/components/DraftEditor/index')
  assert.match(page.gateInfo.value, /已通过/)
  page.results.value.manual = result
  page.planChanged()
  await setImmediate()
  assert.deepEqual(page.results.value, {})
  assert.equal(page.draft.value.revision, 4)
  assert.equal(checks, 2)
  assert.match(page.gate.value, /试跑/)
})
