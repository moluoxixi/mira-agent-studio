import assert from 'node:assert/strict'
import test from 'node:test'
import type { JobDetail } from '@mira/contracts/jobs/platform'
import { jobTransport } from '../../../src/modules/workbench/chat/transport.ts'
import { choiceTag, fieldLabels, payerLabel } from '../../../src/modules/workbench/agent/sharing.ts'
import { useCitationSearch } from '../../../src/modules/resources/knowledge/public.ts'
import { Chat } from '@ai-sdk/vue'
import { deferred, visit } from '../../helpers/studio.ts'
import { setImmediate } from 'node:timers/promises'
import { activeJob } from '../../../src/modules/workbench/tasks/status.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import { explain, PlatformError, requestId } from '../../../src/utils/request/platform.ts'
import { submitJob } from '../../../src/modules/workbench/tasks/client.ts'
import type { AgentPath } from '@mira/contracts/platform'

const first: JobDetail = {
  jobId: 'turn',
  sessionId: 'dialog',
  agentId: 'clerk',
  basisId: 'sales',
  attemptId: 'one',
  state: 'running',
  version: 1,
  round: 1,
  revision: 1,
  updatedMs: 1,
  text: '本轮问题',
}
const offered: AgentPath = {
  agentId: 'clerk',
  basisId: 'sales',
  title: '库存助手',
  version: 1,
  revision: 4,
  state: 'active',
  targetKind: 'space',
  target: 'sales',
  fields: ['files', 'text'],
  payer: 'consumer',
  purpose: 'chat',
  expiresMs: Date.now() + 86400000,
}
const ask = {
  agentId: 'clerk',
  basisId: 'sales',
  submissionId: 'checked',
  text: '本轮问题',
  selection: offered,
}

test('首次提问必须带所见条件，回执中的付款方、版本和使用依据逐项一致', async (t) => {
  let calls = 0
  let selection: unknown = offered
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    calls++
    assert.deepEqual(JSON.parse(String(init.body)), ask)
    return Response.json({ ...first, selection })
  })
  await assert.rejects(submitJob({ ...ask, selection: undefined } as unknown as typeof ask), /核对/)
  assert.equal(calls, 0)
  const mismatches: Partial<AgentPath>[] = [
    { payer: 'source' },
    { revision: 6 },
    { fields: ['text'] },
    { version: 2 },
    { choice: { kind: 'default', revision: 1 } },
  ]
  for (const change of mismatches) {
    selection = { ...offered, ...change }
    await assert.rejects(submitJob(ask), /回执/)
  }
  selection = offered
  assert.equal((await submitJob(ask)).jobId, first.jobId)
})

test('第三方代付必须已同意，收件或代付条件有变不能将回执视为成功', async (t) => {
  const selection: AgentPath = {
    ...offered,
    payer: 'sponsor',
    sponsorSpace: 'hq',
    sponsorship: 'approved',
    fields: ['text', 'deliver'],
  }
  const submission = { ...ask, selection }
  const sent: unknown[] = []
  let echo: AgentPath = selection
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)))
    return Response.json({ ...first, selection: echo })
  })
  for (const sponsorship of ['pending', 'revoked'] as const)
    await assert.rejects(submitJob({ ...submission, selection: { ...selection, sponsorship } }), /核对/)
  assert.equal(sent.length, 0)
  for (const different of [
    { ...selection, sponsorSpace: 'other' },
    { ...selection, fields: ['text'] as AgentPath['fields'] },
  ]) {
    echo = different
    await assert.rejects(submitJob(submission), /回执/)
  }
  echo = selection
  assert.equal((await submitJob(submission)).jobId, first.jobId)
  assert.deepEqual(sent, [submission, submission, submission])
})

function editor(t: Parameters<typeof visit>[0], auto?: AgentPath) {
  const { mount, imports, studio } = visit(
    t,
    'chat/clerk/sales' + (auto ? '/auto-pilot-2-' + offered.revision : ''),
    {},
  )
  const current = { ...offered, revision: 5, fields: ['text'] } as AgentPath
  let reads = 0
  const sent: Array<Record<string, unknown>> = []
  const visits: string[] = []
  imports['@ai-sdk/vue'] = { Chat }
  imports['modules/resources/knowledge/public'] = { useCitationSearch }
  imports['modules/workbench/agent/public'] = {
    availableAgents: async () => [reads++ ? current : offered],
    resolveRoute: async () => auto,
    choiceTag,
    fieldLabels,
    payerLabel,
  }
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, explain, PlatformError, requestId }
  imports['modules/workbench/chat/transport'] = { jobTransport }
  imports['modules/workbench/tasks/public'] = {
    scheduleReason: () => false,
    toolLabel: (name: string) => name,
  }
  imports['router/navigation'] = { ...studio, go: (path: string) => visits.push(path) }
  return { mount, current, sent, visits, reads: () => reads }
}

test('从自动选版进入后须保留试点依据，进入时修订变化不可按显式授权提交', async (t) => {
  const pick: AgentPath = { ...offered, choice: { kind: 'pilot', revision: 2, expiresMs: offered.expiresMs } }
  const { mount, sent } = editor(t, pick)
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)))
    return Response.json({ ...first, selection: pick })
  })
  const page = await mount('modules/workbench/chat/pages/db03/index')
  assert.equal(page.error.value, '')
  page.input.value = '使用试点版本'
  await page.send()
  assert.deepEqual(sent[0]?.selection, pick)
  const changed = editor(t, { ...pick, choice: { kind: 'default', revision: 3 } })
  const stale = await changed.mount('modules/workbench/chat/pages/db03/index')
  assert.match(stale.error.value, /选择|变化/)
  assert.equal(stale.selected.value, '')
  stale.input.value = '不可沿用旧试点'
  await stale.send()
  assert.equal(sent.length, 1)
})

test('明确拒绝可以直接改正，丢回执只按原号和原文核对', async (t) => {
  const { mount, sent, visits } = editor(t)
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/jobs')
    sent.push(JSON.parse(String(init.body)))
    if (sent.length === 1) return Response.json({ code: 'INVALID_REQUEST' }, { status: 400 })
    if (sent.length === 2) throw new TypeError('offline')
    return Response.json({ ...first, selection: offered })
  })
  const page = await mount('modules/workbench/chat/pages/db03/index')
  page.input.value = '旧问题'
  await page.send()
  assert.equal(page.uncertain.value, false)
  assert.equal(page.input.value, '旧问题')
  page.input.value = '新问题'
  await page.send()
  assert.equal(page.uncertain.value, true)
  assert.notEqual(sent[0].submissionId, sent[1].submissionId)
  assert.equal(sent[1].text, '新问题')
  await page.send()
  assert.equal(sent.length, 2)
  await page.send(true)
  assert.deepEqual(sent[1], sent[2])
  assert.deepEqual(visits, ['chat/job/turn'])
})

test('首问范围收窄保留问题与用户附件，确认新范围并取下不再适用的附件后由本人发送', async (t) => {
  const { mount, current, sent, visits, reads } = editor(t)
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/jobs')
    sent.push(JSON.parse(String(init.body)))
    return sent.length === 1
      ? Response.json({ code: 'ROUTE_CHANGED' }, { status: 409 })
      : Response.json({ ...first, selection: current })
  })
  const page = await mount('modules/workbench/chat/pages/db03/index')
  page.input.value = '需要核对库存'
  page.documents.value = [{ fileId: 'file', name: '原件.csv' }]
  await page.send()
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].selection, offered)
  assert.equal(page.input.value, '需要核对库存')
  assert.equal(page.uncertain.value, false)
  assert.equal(page.routeChanged.value, true)
  assert.equal(page.selected.value, '')
  assert.equal(page.documents.value.length, 1)
  assert.equal(reads(), 2)
  page.acceptSelection('sales')
  assert.match(page.reason.value, /附件/)
  await page.send()
  assert.equal(sent.length, 1)
  page.documents.value = []
  await page.send()
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1].selection, current)
  assert.notEqual(sent[0].submissionId, sent[1].submissionId)
  assert.equal(sent[1].text, '需要核对库存')
  assert.ok(!('fileIds' in sent[1]))
  assert.deepEqual(visits, ['chat/job/turn'])
})
const event = (seq: number, type: string, attemptId = 'one') =>
  'id: ' +
  seq +
  '\nevent: ' +
  type +
  '\ndata: ' +
  JSON.stringify({ seq, type, attemptId, occurredMs: seq }) +
  '\n\n'
const snapshot = (text: string, updatedMs: number, finished = false) => ({
  attemptId: 'one',
  offset: 0,
  text,
  length: text.length,
  updatedMs,
  finished,
})
const answer = (text: string, updated: number) =>
  'event: answer\ndata: ' + JSON.stringify(snapshot(text, updated)) + '\n\n'
const sse = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })

function open(job = first) {
  const done: JobDetail[] = []
  const steps: string[] = []
  const transport = jobTransport({
    current: () => job,
    input: () => assert.fail('恢复不能重发提问'),
    accepted: () => assert.fail('恢复不能创建新任务'),
    progress: (state) => steps.push(state),
    complete: (item) => done.push(item),
  })
  async function resume() {
    const stream = await transport.reconnectToStream({ chatId: job.sessionId })
    assert.ok(stream)
    const reader = stream.getReader()
    let text = ''
    try {
      for (;;) {
        const item = await reader.read()
        if (item.done) return text
        if (item.value.type === 'text-start') text = ''
        if (item.value.type === 'text-delta') text += item.value.delta
      }
    } finally {
      reader.releaseLock()
    }
  }
  return { resume, done, steps }
}

test('断开后按进度序号补页，快照单独去重，原提问不重发', async (t) => {
  const check = open()
  const paths: string[] = []
  const cursors: string[] = []
  const result = snapshot('库存已核对🔎', 4, true)
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    paths.push(path)
    if (path === '/api/jobs/turn/events') {
      cursors.push(new Headers(init.headers).get('Last-Event-ID')!)
      return cursors.length === 1
        ? sse(event(1, 'running') + answer('库存', 1) + 'event: answer\ndata: {')
        : sse(event(2, 'running') + answer('库存', 1) + answer('库存已核对🔎', 3) + event(3, 'succeeded'))
    }
    if (path === '/api/v1/jobs/events') {
      assert.deepEqual(JSON.parse(String(init.body)), { jobId: 'turn', after_seq: 1 })
      return Response.json({
        lastSeq: 2,
        terminal: false,
        items: [{ seq: 2, type: 'running', attemptId: 'one', occurredMs: 2 }],
        answer: snapshot('库存已', 2),
      })
    }
    assert.equal(path, '/api/v1/jobs/read')
    return Response.json(cursors.length === 1 ? first : { ...first, state: 'succeeded', answer: result })
  })
  assert.equal(await check.resume(), result.text)
  assert.deepEqual(cursors, ['0', '2'])
  assert.deepEqual(check.steps, ['running', 'succeeded'])
  assert.deepEqual(
    check.done.map((row) => row.answer),
    [result],
  )
  assert.equal(paths.length, 5)
})

test('同一尝试较新的零偏移全文可以更正前缀，过时帧不能覆盖更正', async (t) => {
  const check = open()
  const result = snapshot('已核实 8 箱', 4, true)
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path === '/api/jobs/turn/events')
      return sse(
        event(1, 'running') +
          answer('暂记 6 箱', 1) +
          answer('已核实', 3) +
          answer('暂记 6 箱半', 2) +
          event(2, 'succeeded'),
      )
    assert.equal(path, '/api/v1/jobs/read')
    return Response.json({ ...first, state: 'succeeded', answer: result })
  })
  assert.equal(await check.resume(), result.text)
  assert.deepEqual(
    check.done.map((job) => job.answer),
    [result],
  )
})

test('对话页只渲染 SDK 更正后的片段，撤权清空临时答案与历史，恢复只读原任务', async (t) => {
  const { mount, imports } = visit(t, 'chat/job/turn', {})
  const pending = deferred<Response>()
  const result = snapshot('已核实 8 箱', 4, true)
  let reads = 0
  imports['@ai-sdk/vue'] = { Chat }
  imports['modules/resources/knowledge/public'] = { useCitationSearch }
  imports['modules/workbench/agent/public'] = { availableAgents: async () => [offered] }
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, explain, PlatformError, requestId }
  imports['modules/workbench/chat/transport'] = { jobTransport }
  imports['modules/workbench/tasks/public'] = {
    activeJob,
    readJob: async (id: string) => {
      assert.equal(id, first.jobId)
      return ++reads === 1 ? first : { ...first, state: 'succeeded', answer: result }
    },
    platformJobs: async () => [first],
  }
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path === '/api/jobs/turn/events')
      return sse(
        event(1, 'running') + answer('暂记 6 箱', 1) + answer('已核实', 3) + answer('暂记 6 箱半', 2),
      )
    assert.equal(path, '/api/v1/jobs/read')
    return pending.promise
  })
  const page = await mount('modules/workbench/chat/pages/db03/index')
  await setImmediate()
  assert.equal(page.partial.value, '已核实')
  assert.equal(page.previous.value.length, 1)
  pending.resolve(Response.json({ code: 'NOT_VISIBLE' }, { status: 404 }))
  await setImmediate()
  assert.equal(page.partial.value, undefined)
  assert.equal(page.job.value, undefined)
  assert.equal(page.previous.value.length, 0)
  assert.equal(page.choices.value.length, 0)
  assert.ok(page.error.value)
  await page.reload()
  assert.equal(page.job.value.answer.text, '已核实 8 箱')
  assert.equal(reads, 2)
})

test('采购换尝试只交接到本任务的待确认步骤，无计划文本外泄', async (t) => {
  const job = { ...first, tool: 'purchase_fulfillment' }
  const changed = { ...job, state: 'waiting', revision: 3, attemptId: 'two', purchaseStep: 'purchase' }
  let saved = changed
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path === '/api/jobs/turn/events') return sse(event(1, 'running') + event(2, 'waiting', 'two'))
    assert.equal(path, '/api/v1/jobs/read')
    return Response.json(saved)
  })
  const check = open(job)
  assert.equal(await check.resume(), '')
  assert.deepEqual(check.done, [changed])
  for (const other of [
    { ...changed, state: 'running' },
    { ...changed, sessionId: 'other' },
    { ...changed, round: 2 },
  ]) {
    saved = other
    const stale = open(job)
    await assert.rejects(stale.resume(), /执行已更新/)
    assert.equal(stale.done.length, 0)
  }
})

test('失权立即断开，既不退回分页也不采信其他尝试的回答', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return calls === 1
      ? Response.json({ code: 'NOT_VISIBLE' }, { status: 404 })
      : sse(event(1, 'running') + answer('当前', 1) + event(2, 'running', 'new'))
  })
  const check = open()
  await assert.rejects(check.resume(), { code: 'NOT_VISIBLE' })
  assert.equal(calls, 1)
  await assert.rejects(check.resume(), /切换执行/)
  assert.equal(calls, 2)
  assert.deepEqual(check.done, [])
})

test('同一尝试进入待办理时主动结束长连接，回读原任务供用户确认', async (t) => {
  const check = open()
  let cancelled = false
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    calls.push(path)
    if (path === '/api/jobs/turn/events')
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(event(1, 'running') + event(2, 'waiting')))
          },
          cancel() {
            cancelled = true
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    assert.equal(path, '/api/v1/jobs/read')
    return Response.json({ ...first, state: 'waiting', revision: 2 })
  })
  const pending = check.resume()
  await setImmediate()
  assert.equal(cancelled, true)
  assert.equal(await pending, '')
  assert.deepEqual(check.steps, ['running', 'waiting'])
  assert.equal(check.done[0].state, 'waiting')
  assert.deepEqual(calls, ['/api/jobs/turn/events', '/api/v1/jobs/read'])
})

test('详情页只跟进原任务，编辑时停止订阅，忽略旧帧，确认后读到完整答复', async (t) => {
  const { imports, mount, studio } = visit(t, 'tasks/turn', {})
  const subscriptions: { signal: AbortSignal; next: ReturnType<typeof deferred<string>> }[] = []
  const saved = {
    ...first,
    channel: 'intake',
    revision: 2,
    state: 'succeeded',
    answer: snapshot('合计 91', 4, true),
  }
  let live = false,
    reads = 0
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = {
    can: (key: string) => ['jobs.read', 'jobs.events'].includes(key),
    explain,
  }
  imports['modules/workbench/tasks/status'] = { activeJob }
  imports['modules/workbench/tasks/client'] = {
    readJob: async (id: string) => {
      assert.equal(id, 'turn')
      reads++
      return live ? saved : { ...first, channel: 'intake' }
    },
    progressPage: async () => ({ lastSeq: live ? 2 : 1, items: [{ seq: 1 }, ...(live ? [{ seq: 2 }] : [])] }),
    async *watchJob(id: string, after: number, signal: AbortSignal) {
      assert.deepEqual([id, after], ['turn', 1])
      const next = deferred<string>()
      subscriptions.push({ signal, next })
      yield { name: 'progress', data: { seq: 2, type: await next.promise } }
    },
  }
  const page = await mount('modules/workbench/tasks/pages/db03/index')
  assert.equal(subscriptions.length, 1)
  studio.ui.dirty = true
  await setImmediate()
  assert.ok(subscriptions[0].signal.aborted)
  studio.ui.dirty = false
  await setImmediate()
  subscriptions[0].next.resolve('succeeded')
  await setImmediate()
  assert.equal(reads, 1)
  live = true
  subscriptions[1].next.resolve('succeeded')
  await setImmediate()
  assert.equal(page.detail.value.answer.text, '合计 91')
  assert.equal(reads, 2)
  assert.equal(subscriptions.length, 2)
  assert.deepEqual(
    page.history.value.map((e: { seq: number }) => e.seq),
    [1, 2],
  )
})

test('详情订阅被拒立即清屏，静默断流只按原游标核权一次，普通断网保留已知进度', async (t) => {
  for (const mode of ['denied', 'closed', 'offline']) {
    const { imports, mount } = visit(t, 'tasks/turn', {})
    const cursors: number[] = []
    let reads = 0
    imports['composables/useOperation'] = { useOperation }
    imports['utils/request/platform'] = {
      can: (key: string) => key.startsWith('jobs.'),
      PlatformError,
      explain,
    }
    imports['modules/workbench/tasks/status'] = { activeJob }
    imports['modules/workbench/tasks/client'] = {
      readJob: async () => {
        reads++
        return first
      },
      progressPage: async (id: string, after: number) => {
        assert.equal(id, 'turn')
        cursors.push(after)
        if (after === 1) throw new PlatformError(404, 'NOT_VISIBLE')
        return { lastSeq: 1, items: [{ seq: 1 }] }
      },
      async *watchJob() {
        if (mode === 'denied') throw new PlatformError(403, 'FORBIDDEN')
        if (mode === 'offline') throw new TypeError('offline')
      },
    }
    const page = await mount('modules/workbench/tasks/pages/db03/index')
    assert.ok(page.error.value)
    assert.deepEqual(cursors, mode === 'closed' ? [0, 1] : [0])
    assert.equal(reads, 1)
    assert.equal(page.detail.value?.jobId, mode === 'offline' ? 'turn' : undefined)
    assert.equal(page.history.value.length, mode === 'offline' ? 1 : 0)
  }
})

test('分批提取跨尝试回到同一材料单的待确认处，不采信未完成正文或另一任务', async (t) => {
  const files = Array.from({ length: 13 }, (_, i) => ({
    fileId: 'f' + i,
    name: i + '.txt',
    mediaType: 'text/plain',
    size: 2,
    digest: '1'.repeat(64),
  }))
  const job: JobDetail = { ...first, channel: 'intake', files }
  const ready = { ...job, attemptId: 'two', revision: 4, state: 'waiting' }
  let saved: JobDetail = ready
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path === '/api/jobs/turn/events')
      return sse(
        event(1, 'running') +
          event(2, 'queued', 'two') +
          event(3, 'running', 'two') +
          event(4, 'waiting', 'two'),
      )
    assert.equal(path, '/api/v1/jobs/read')
    return Response.json(saved)
  })
  const good = open(job)
  assert.equal(await good.resume(), '')
  assert.deepEqual(good.done, [ready])
  for (const changed of [
    { ...ready, channel: 'chat' as const },
    { ...ready, files: files.slice(1) },
    { ...ready, files: files.map((f, i) => (i === 6 ? { ...f, digest: '2'.repeat(64) } : f)) },
    { ...ready, files: files.toReversed() },
    { ...ready, revision: job.revision },
    { ...ready, basisId: 'other' },
  ]) {
    saved = changed
    const stale = open(job)
    await assert.rejects(stale.resume(), /执行已更新/)
    assert.deepEqual(stale.done, [])
  }
})
