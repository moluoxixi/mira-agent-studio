import assert from 'node:assert/strict'
import test from 'node:test'
import type { JobDetail } from '@mira/contracts/jobs/platform'
import { jobTransport } from '../../../src/modules/workbench/chat/transport.ts'
import { useConversation } from '../../../src/modules/workbench/chat/composables/useConversation.ts'
import {
  createConversation,
  sessionMessages,
  type SessionMessage,
} from '../../../src/modules/workbench/chat/conversation.ts'
import { choiceTag, fieldLabels, payerLabel } from '../../../src/modules/workbench/agent/sharing.ts'
import { useCitationSearch } from '../../../src/modules/resources/knowledge/public.ts'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { deferred, visit } from '../../helpers/studio.ts'
import { setImmediate } from 'node:timers/promises'
import { activeJob, jobLabel, toolLabel } from '../../../src/modules/workbench/tasks/status.ts'
import { renderView } from '../../helpers/vue.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import { explain, PlatformError, requestId, principal } from '../../../src/utils/request/platform.ts'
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
  const { mount, imports } = visit(t, 'agents/available')
  const current = { ...offered, revision: 5, fields: ['text'] } as AgentPath
  let reads = 0
  const sent: Array<Record<string, unknown>> = []
  const visits: string[] = []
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
  imports['modules/workbench/chat/composables/useConversation'] = { useConversation }
  imports['modules/workbench/tasks/public'] = {
    scheduleReason: () => false,
    toolLabel: (name: string) => name,
  }
  const open = () =>
    mount<[string, string]>(
      'modules/workbench/chat/components/SessionDetail/index',
      {
        agentId: 'clerk',
        basisId: 'sales',
        reference: auto ? 'auto-pilot-2-' + offered.revision : undefined,
      },
      (event, id) => {
        assert.equal(event, 'turn')
        visits.push(id)
      },
    )
  return { open, current, sent, visits, reads: () => reads }
}

test('从自动选版进入后须保留试点依据，进入时修订变化不可按显式授权提交', async (t) => {
  const pick: AgentPath = { ...offered, choice: { kind: 'pilot', revision: 2, expiresMs: offered.expiresMs } }
  const { open, sent } = editor(t, pick)
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)))
    return Response.json({ ...first, selection: pick })
  })
  const page = await open()
  assert.equal(page.error.value, '')
  page.input.value = '使用试点版本'
  await page.send()
  assert.deepEqual(sent[0]?.selection, pick)
  const changed = editor(t, { ...pick, choice: { kind: 'default', revision: 3 } })
  const stale = await changed.open()
  assert.match(stale.error.value, /选择|变化/)
  assert.equal(stale.selected.value, '')
  stale.input.value = '不可沿用旧试点'
  await stale.send()
  assert.equal(sent.length, 1)
})

test('明确拒绝可以直接改正，丢回执只按原号和原文核对', async (t) => {
  const { open, sent, visits } = editor(t)
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/jobs')
    sent.push(JSON.parse(String(init.body)))
    if (sent.length === 1) return Response.json({ code: 'INVALID_REQUEST' }, { status: 400 })
    if (sent.length === 2) throw new TypeError('offline')
    return Response.json({ ...first, selection: offered })
  })
  const page = await open()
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
  assert.deepEqual(visits, ['turn'])
})

test('首问范围收窄保留问题与用户附件，确认新范围并取下不再适用的附件后由本人发送', async (t) => {
  const { open, current, sent, visits, reads } = editor(t)
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/jobs')
    sent.push(JSON.parse(String(init.body)))
    return sent.length === 1
      ? Response.json({ code: 'ROUTE_CHANGED' }, { status: 409 })
      : Response.json({ ...first, selection: current })
  })
  const page = await open()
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
  assert.deepEqual(visits, ['turn'])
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
  offset: 0 as const,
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
  const trace: unknown[] = []
  const transport = jobTransport(
    createConversation({
      current: () => job,
      input: () => assert.fail('恢复不能重发提问'),
      accepted: () => assert.fail('恢复不能创建新任务'),
      progress: (state) => steps.push(state),
      complete: (item) => done.push(item),
      trace: (item) => trace.push(item),
    }),
  )
  async function resume(deltas?: string[]) {
    const stream = await transport.reconnectToStream({ chatId: job.sessionId })
    assert.ok(stream)
    const reader = stream.getReader()
    let text = ''
    try {
      for (;;) {
        const item = await reader.read()
        if (item.done) return text
        if (item.value.type === 'text-start') text = ''
        if (item.value.type === 'text-delta') {
          text += item.value.delta
          deltas?.push(item.value.delta)
        }
      }
    } finally {
      reader.releaseLock()
    }
  }
  return { resume, done, steps, trace, transport }
}

test('从已保存片段恢复时不回退到旧帧，调试只暴露进度计数，取消订阅后可重新连接', async (t) => {
  const check = open({ ...first, answer: snapshot('盘点结果', 3) })
  const final = snapshot('盘点结果已复核', 4, true)
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path.endsWith('/events'))
      return sse(event(1, 'running') + answer('旧片段', 1) + event(2, 'succeeded'))
    return Response.json({ ...first, state: 'succeeded', answer: final })
  })
  const stream = await check.transport.reconnectToStream({ chatId: 'dialog' })
  assert.ok(stream)
  const reader = stream.getReader()
  await reader.read()
  await reader.read()
  assert.deepEqual((await reader.read()).value, { type: 'text-delta', id: 'one', delta: '盘点结果' })
  await reader.cancel()
  assert.equal(await check.resume(), '盘点结果已复核')
  assert.equal(check.done.length, 1)
  assert.deepEqual(check.trace.at(-1), { seq: 2, reconnects: 0, length: final.length })
  assert.doesNotMatch(JSON.stringify(check.trace), /盘点|片段|复核|turn|one/)
})

test('重连时详情已保存的新片段优先于补页中的旧片段', async (t) => {
  const check = open()
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path === '/api/jobs/turn/events')
      return ++calls === 1 ? sse(event(1, 'running')) : sse(event(2, 'succeeded'))
    if (path === '/api/v1/jobs/read')
      return Response.json(
        calls === 1
          ? { ...first, answer: snapshot('已核对 8 箱', 3) }
          : { ...first, state: 'succeeded', answer: snapshot('已核对 8 箱。', 4, true) },
      )
    assert.equal(path, '/api/v1/jobs/events')
    return Response.json({ lastSeq: 1, terminal: false, items: [], answer: snapshot('暂记 6 箱', 2) })
  })
  const deltas: string[] = []
  await check.resume(deltas)
  assert.deepEqual(deltas, ['已核对 8 箱', '。'])
  assert.deepEqual(check.trace.at(-1), { seq: 2, reconnects: 1, length: '已核对 8 箱。'.length })
})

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

test('同轮实时与历史消息沿用相同标识，只展示当前尝试的最新正文和服务端操作', () => {
  const job = { ...first, text: '**原问题**', tool: 'stock_lookup', answer: snapshot('已保存', 1) }
  const message: SessionMessage = {
    id: 'one',
    role: 'assistant',
    parts: [
      { type: 'text', text: '已更正的旧片段', state: 'done' },
      { type: 'text', text: '**8 箱**', state: 'streaming' },
    ],
  }
  const live = sessionMessages(job, { message, state: 'running' })
  const saved = sessionMessages({ ...job, state: 'receipt', answer: snapshot('**8 箱**', 2, true) })
  assert.deepEqual(
    live.map((item) => item.id),
    saved.map((item) => item.id),
  )
  assert.deepEqual(
    live.map((item) => item.role),
    ['user', 'assistant'],
  )
  assert.deepEqual(live[0].parts, [{ type: 'text', text: '**原问题**' }])
  for (const [user, assistant] of [live, saved]) {
    assert.notEqual(user.id, assistant.id)
    assert.deepEqual(
      assistant.parts.filter((p) => p.type === 'text').map((p) => p.text),
      ['**8 箱**'],
    )
    assert.equal(assistant.parts.find((p) => p.type === 'data-tool')?.data.name, 'stock_lookup')
  }
  assert.equal(live[1].parts.find((p) => p.type === 'text')?.state, 'streaming')
  assert.equal(saved[1].parts.find((p) => p.type === 'text')?.state, 'done')
  assert.equal(saved[1].parts.find((p) => p.type === 'data-actions')?.data.state, 'receipt')
  const other = sessionMessages(job, { state: 'running', message: { ...message, id: 'other' } })
  assert.equal(other[1].parts.find((p) => p.type === 'text')?.text, '已保存')
})

test('消息列表区分用户原文、助手正文、工具进度和来自任务的选择卡片', async () => {
  const render = (job: JobDetail, allowed = true) =>
    renderView('modules/workbench/chat/components/SessionMessages/index', {
      messages: sessionMessages(job),
      can: () => allowed,
      jobLabel,
      toolLabel,
    })()
  const html = await render({
    ...first,
    text: '<b>查库存</b>',
    tool: 'stock_lookup',
    state: 'receipt',
    answer: snapshot('**8 箱**', 2, true),
  })
  assert.match(html, /&lt;b&gt;查库存&lt;\/b&gt;/)
  assert.match(html, /ChatMarkdown[^>]*content="\*\*8 箱\*\*"/)
  assert.match(html, /查询库存/)
  assert.match(html, /已收到回执/)
  assert.match(html, /选择下一步/)
  assert.match(html, /JobActions/)
  const plain = await render({
    ...first,
    state: 'succeeded',
    answer: snapshot('data-tool: stock_lookup', 2, true),
  })
  assert.doesNotMatch(plain, /查询库存|选择下一步/)
  const confirm = { ...first, state: 'confirm', tool: 'submit_outbound', callId: 'txn' }
  assert.match(await render(confirm), /核对业务信息后确认/)
  assert.doesNotMatch(await render(confirm, false), /核对业务信息后确认/)
  assert.doesNotMatch(await render({ ...first, state: 'receipt' }, false), /选择下一步/)
  assert.match(await render({ ...first, state: 'needs_input' }, false), /等待补充资料/)
})

test('对话内补充资料的草稿随卡片关闭释放，不影响其他编辑器', async (t) => {
  const { mount, imports, studio } = visit(t, 'agents/available')
  imports['composables/useOperation'] = { useOperation }
  const openCard = () =>
    mount('modules/workbench/tasks/components/JobActions/index', {
      job: { ...first, state: 'needs_input' },
    })
  const card = await openCard()
  const other = await openCard()
  card.text.value = '先核对'
  other.text.value = '稍后办理'
  await setImmediate()
  assert.equal(studio.ui.dirty, true)
  card.unmount()
  assert.equal(studio.ui.dirty, true)
  other.unmount()
  assert.equal(studio.ui.dirty, false)
})

test('助手回复支持流式代码和完整表格，HTML 只作文本，图片不发起请求', async (t) => {
  const { imports, read } = visit(t, 'chat')
  imports['markstream-vue'] = await import('markstream-vue')
  const ChatMarkdown = read('modules/workbench/chat/components/ChatMarkdown/index.vue', true).default
  const render = (content: string, final: boolean) =>
    renderToString(createSSRApp(ChatMarkdown, { content, final }))
  const partial =
    '## 库存\n\n**补货**\n\n<i>原文</i>\n\n![商品图](https://example.org/a)\n\n```js\nconst stock = 8'
  const streaming = await render(partial, false)
  const saved = await render(partial + '\n```\n\n|商品|件数|\n|---|---:|\n|苹果|8|', true)
  for (const html of [streaming, saved]) {
    assert.match(html, /<h2\b[^>]*>.*库存.*<\/h2>/)
    assert.match(html, /<strong\b[^>]*>.*补货.*<\/strong>/)
    assert.match(html, /<pre\b[^>]*>[\s\S]*const stock = 8/)
    assert.match(html, /&lt;i&gt;原文&lt;\/i&gt;/)
    assert.match(html, /商品图/)
    assert.doesNotMatch(html, /<img\b|<i\b|example\.org/)
  }
  assert.match(saved, /<table\b[^>]*>.*苹果.*<\/table>/)
})

test('对话页只渲染 SDK 更正后的片段，撤权清空临时答案与历史，恢复只读原任务', async (t) => {
  const { mount, imports } = visit(t, 'chat/job/turn')
  const pending = deferred<Response>()
  const result = snapshot('已核实 8 箱', 4, true)
  let reads = 0
  imports['modules/resources/knowledge/public'] = { useCitationSearch }
  imports['modules/workbench/agent/public'] = { availableAgents: async () => [offered] }
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, explain, PlatformError, requestId }
  imports['modules/workbench/chat/composables/useConversation'] = { useConversation }
  principal.value = {
    actor: 'reader',
    tenant: 'demo',
    space: 'sales',
    node: false,
    identityEpoch: 1,
    permissions: ['jobs.read', 'jobs.list', 'jobs.events'],
  }
  t.after(() => {
    principal.value = null
  })
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/v1/jobs/list') {
      assert.deepEqual(JSON.parse(String(init.body)), { sessionId: first.sessionId })
      return Response.json({ items: [{ ...first, text: undefined }] })
    }
    if (path === '/api/jobs/turn/events')
      return sse(
        event(1, 'running') +
          answer('暂记 6 箱', 1) +
          answer('已核实', 3) +
          answer('暂记 6 箱半', 2) +
          event(2, 'succeeded'),
      )
    assert.equal(path, '/api/v1/jobs/read')
    assert.deepEqual(JSON.parse(String(init.body)), { jobId: first.jobId })
    if (++reads === 2) return pending.promise
    return Response.json(reads === 1 ? first : { ...first, state: 'succeeded', answer: result })
  })
  const page = await mount('modules/workbench/chat/components/SessionDetail/index', { jobId: 'turn' })
  await setImmediate()
  const reply = () => page.messages.value[1]?.parts.find((part: { type: string }) => part.type === 'text')
  assert.equal(reply()?.text, '已核实')
  assert.equal(reply()?.state, 'streaming')
  assert.equal(page.state.value, 'running', '回读最终正文前不能把临时片段标为已完成')
  assert.equal(page.trace.value, undefined)
  assert.equal(page.previous.value.length, 1)
  pending.resolve(Response.json({ code: 'NOT_VISIBLE' }, { status: 404 }))
  await setImmediate()
  assert.deepEqual(page.messages.value, [])
  assert.equal(page.job.value, undefined)
  assert.equal(page.previous.value.length, 0)
  assert.equal(page.choices.value.length, 0)
  assert.ok(page.error.value)
  await page.reload()
  assert.equal(reply()?.text, '已核实 8 箱')
  assert.equal(reply()?.state, 'done')
  assert.equal(page.state.value, 'succeeded')
  assert.equal(reads, 3)
})

test('流式回复转为待核对时按原单更新可用操作，清除临时答案且不重发', async (t) => {
  const check = open({ ...first, answer: snapshot('暂记', 1) })
  const saved = { ...first, state: 'unknown', revision: 3 }
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    paths.push(path)
    if (path === '/api/jobs/turn/events')
      return sse(event(1, 'running') + answer('暂记三箱', 2) + event(2, 'unknown'))
    return Response.json(saved)
  })
  await assert.rejects(check.resume(), /临时回答已清除/)
  assert.deepEqual(check.done, [saved])
  assert.deepEqual(sessionMessages(check.done[0])[1].parts, [{ type: 'data-actions', data: saved }])
  assert.deepEqual(paths, ['/api/jobs/turn/events', '/api/v1/jobs/read'])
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
  const { imports, mount, studio } = visit(t, 'tasks/turn')
  const subscriptions: { signal: AbortSignal; next: ReturnType<typeof deferred<string>> }[] = []
  const saved = {
    ...first,
    channel: 'intake',
    revision: 2,
    state: 'succeeded',
    answer: snapshot('合计 91', 4, true),
  }
  let live = false,
    pages = 0,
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
    progressPage: async (id: string, after: number, _: unknown, stateOnly: boolean) => {
      assert.deepEqual([id, after, stateOnly], ['turn', 0, true])
      pages++
      return { lastSeq: 1, items: [{ seq: 1 }] }
    },
    async *watchJob(id: string, after: number, signal: AbortSignal, stateOnly: boolean) {
      assert.deepEqual([id, after, stateOnly], ['turn', 1, true])
      const next = deferred<string>()
      subscriptions.push({ signal, next })
      yield { name: 'progress', data: { seq: 2, attemptId: saved.attemptId, type: await next.promise } }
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
  assert.equal(pages, 1)
  assert.deepEqual(
    page.history.value.map((e: { seq: number }) => e.seq),
    [1, 2],
  )
})

test('详情收到第 65 条进度时保留首屏和继续加载入口', async (t) => {
  const { imports, mount } = visit(t, 'tasks/turn')
  let finished = false
  const cursors: number[] = []
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: (key: string) => key.startsWith('jobs.'), explain }
  imports['modules/workbench/tasks/status'] = { activeJob }
  imports['modules/workbench/tasks/client'] = {
    readJob: async () => (finished ? { ...first, state: 'succeeded' } : first),
    progressPage: async (_: string, after: number) => {
      cursors.push(after)
      return { lastSeq: finished ? 65 : 64, items: Array.from({ length: 64 }, (_, i) => ({ seq: i + 1 })) }
    },
    async *watchJob() {
      finished = true
      yield { name: 'progress', data: { seq: 65, attemptId: first.attemptId, type: 'succeeded' } }
    },
  }
  const page = await mount('modules/workbench/tasks/pages/db03/index')
  assert.deepEqual(cursors, [0, 0])
  assert.equal(page.history.value.length, 64)
  assert.equal(page.more.value, true)
  assert.equal(page.detail.value.state, 'succeeded')
})

test('详情订阅被拒立即清屏，静默断流只按原游标核权一次，普通断网保留已知进度', async (t) => {
  for (const mode of ['denied', 'closed', 'offline']) {
    const { imports, mount } = visit(t, 'tasks/turn')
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
