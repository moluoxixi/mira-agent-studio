import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { AgentPath } from '@mira/contracts/platform'
import { setImmediate } from 'node:timers/promises'
import { deferred, visit } from '../../helpers/studio.ts'
import { renderView } from '../../helpers/vue.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import * as platform from '../../../src/utils/request/platform.ts'
import * as agents from '../../../src/modules/workbench/agent/public.ts'
import { agentTabs } from '../../../src/modules/workbench/agent/permission.ts'
import { useConversation } from '../../../src/modules/workbench/chat/composables/useConversation.ts'
import * as tasks from '../../../src/modules/workbench/tasks/public.ts'
import { useCitationSearch } from '../../../src/modules/resources/knowledge/public.ts'

const assistant: AgentPath = {
  agentId: 'clerk',
  basisId: 'sales',
  title: '库存助手',
  version: 1,
  revision: 4,
  state: 'active',
  targetKind: 'space',
  target: 'sales',
  fields: ['text'],
  payer: 'consumer',
  purpose: 'chat',
  expiresMs: Date.now() + 86400000,
}
const first = {
  jobId: 'turn',
  attemptId: 'one',
  sessionId: 'dialog',
  agentId: 'clerk',
  basisId: 'sales',
  state: 'succeeded',
  version: 1,
  revision: 1,
  updatedMs: 1,
  round: 1,
}
const center = 'modules/workbench/agent/pages/db03/index'
const component = 'modules/workbench/chat/components/SessionDetail/index'
const page = 'modules/workbench/chat/pages/db03/index'
function setup(t: TestContext, permissions = ['jobs.read', 'jobs.list']) {
  const context = visit(t, 'agents/available')
  const { imports, current, studio } = context
  platform.principal.value = {
    actor: 'reader',
    tenant: 'tenant',
    space: 'sales',
    identityEpoch: 1,
    node: false,
    permissions: ['agents.available', 'agents.resolveRoute', 'jobs.submit', ...permissions],
  }
  t.after(() => {
    platform.principal.value = null
  })
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = platform
  imports['modules/workbench/agent/permission'] = { agentTabs }
  imports['modules/workbench/agent/sharing'] = agents
  imports['modules/workbench/agent/client'] = agents
  imports['modules/workbench/agent/public'] = agents
  imports['modules/workbench/tasks/public'] = tasks
  imports['modules/resources/knowledge/public'] = { useCitationSearch }
  imports['modules/workbench/chat/composables/useConversation'] = { useConversation }
  imports['router/navigation'] = {
    current,
    leave: () => !studio.ui.dirty,
    go: (path: string) => {
      current.value = path
    },
  }
  imports['modules/workbench/agent/dialog'] = context.read('modules/workbench/agent/dialog.ts')
  return context
}

test('弹窗和工作台共用一轮对话，弹窗可继续追问和切换历史，未保存时保留现场', async (t) => {
  const { mount, studio, current } = setup(t)
  const sent: Record<string, unknown>[] = []
  const second = { ...first, round: 2, jobId: 'next', attemptId: 'two' }
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (path === '/api/v1/agents/available') return Response.json({ items: [assistant] })
    if (path === '/api/jobs') {
      sent.push(body)
      return Response.json(sent.length === 1 ? { ...first, selection: assistant } : second)
    }
    if (path === '/api/v1/jobs/list') {
      assert.deepEqual(body, { sessionId: 'dialog' })
      const other = { ...first, sessionId: 'elsewhere', jobId: 'private' }
      return Response.json({ items: sent.length > 1 ? [second, other, first] : [first, other] })
    }
    assert.equal(path, '/api/v1/jobs/read')
    const job = body.jobId === 'turn' ? first : second
    return Response.json({
      ...job,
      text: sent[job.round - 1].text,
      answer: { attemptId: job.attemptId, offset: 0, text: '**8**', length: 5, finished: true, updatedMs: 2 },
    })
  })
  const agent = await mount(center)
  agent.query.value = '库存'
  agent.begin(agent.paths.value[0])
  assert.deepEqual(agent.entry.value, { agentId: 'clerk', basisId: 'sales' })
  const modal = await renderView(center, agent)()
  // vueuc's focus trap looks for the first DIV sibling. Other roots lose keyboard input.
  assert.match(modal, /<NModal\b[^>]*><div\b[^>]*role="dialog"[^>]*aria-modal="true"/)
  assert.match(modal, /<SessionDetail\b[^>]*embedded/)
  const open = () =>
    mount<[string, string]>(component, { ...agent.entry.value, embedded: true }, (event, id) => {
      assert.equal(event, 'turn')
      agent.openTurn(id)
    })
  const draft = await open()
  draft.input.value = '还剩多少？'
  agent.closeDialog()
  assert.ok(agent.entry.value)
  await draft.send()
  assert.equal(studio.ui.dirty, false)
  assert.deepEqual(agent.entry.value, { jobId: 'turn' })
  draft.unmount()
  const detail = await open()
  assert.equal(detail.messages.value[0].parts[0].text, '还剩多少？')
  detail.input.value = '分布在哪些仓库？'
  agent.openTurn()
  assert.deepEqual(agent.entry.value, { jobId: 'turn' })
  await Promise.all([detail.send(), detail.send()])
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1], {
    submissionId: sent[1].submissionId,
    text: '分布在哪些仓库？',
    sessionId: 'dialog',
    expectedRound: 1,
  })
  assert.deepEqual(agent.entry.value, { jobId: 'next' })
  detail.unmount()
  const next = await open()
  assert.deepEqual(next.previous.value, [first, second])
  assert.equal(current.value, 'agents/available')
  agent.openTurn('turn')
  assert.deepEqual(agent.entry.value, { jobId: 'turn' })
  agent.openTurn()
  assert.equal(agent.entry.value.agentId, 'clerk')
  agent.closeDialog()
  assert.equal(agent.entry.value, undefined)
  assert.equal(agent.query.value, '库存')
  current.value = 'chat/job/next'
  const route = await mount(page)
  const full = await mount(component, route.entry)
  assert.deepEqual(full.messages.value, next.messages.value)
  route.openTurn('turn')
  assert.equal(current.value, 'chat/job/turn')
  route.openTurn()
  assert.equal(current.value, 'chat')
})

test('另一入口追问后只重读本会话轮次，保留草稿并阻止从旧轮发送', { timeout: 5000 }, async (t) => {
  const { mount } = setup(t)
  const next = { ...first, round: 2, jobId: 'next', attemptId: 'two', state: 'queued' }
  const updated = deferred<void>()
  let sent = 0
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/v1/agents/available') return Response.json({ items: [assistant] })
    if (path === '/api/v1/jobs/read')
      return Response.json({
        ...first,
        text: '原问题',
        answer: { attemptId: 'one', offset: 0, text: '原回答', length: 3, finished: true, updatedMs: 2 },
      })
    if (path === '/api/jobs') {
      sent++
      return Response.json(next)
    }
    assert.equal(path, '/api/v1/jobs/list')
    assert.deepEqual(JSON.parse(String(init.body)), { sessionId: 'dialog' })
    if (sent) updated.resolve()
    return Response.json({ items: sent ? [next, { ...next, sessionId: 'other' }, first] : [first] })
  })
  const dialog = await mount(component, { jobId: first.jobId, embedded: true })
  const desk = await mount(component, { jobId: first.jobId })
  dialog.input.value = '未发出的草稿'
  desk.input.value = '从详情页追问'
  await desk.send()
  desk.unmount()
  await updated.promise
  await setImmediate()
  assert.deepEqual(dialog.previous.value, [first, next])
  assert.equal(dialog.messages.value[1].parts[0].text, '原回答')
  assert.equal(dialog.input.value, '未发出的草稿')
  assert.match(dialog.reason.value, /最新一轮/)
  await dialog.send()
  assert.equal(sent, 1)
})

test('空间复查后重建弹窗只重读已受理轮次，关闭、离开或切换身份范围后不再恢复', async (t) => {
  const { mount, current } = setup(t)
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    calls.push(path)
    if (path === '/api/v1/agents/available') return Response.json({ items: [assistant] })
    if (path === '/api/v1/jobs/list') return Response.json({ items: [first] })
    assert.equal(path, '/api/v1/jobs/read')
    assert.deepEqual(JSON.parse(String(init.body)), { jobId: first.jobId })
    return Response.json({
      ...first,
      text: '原问题',
      answer: { attemptId: 'one', offset: 0, text: '已核对', length: 3, finished: true, updatedMs: 2 },
    })
  })
  const accepted = async () => {
    const agent = await mount(center)
    agent.begin(assistant)
    agent.openTurn(first.jobId)
    agent.unmount()
  }
  await accepted()
  const restored = await mount(center)
  assert.deepEqual(restored.entry.value, { jobId: first.jobId })
  const detail = await mount(component, { ...restored.entry.value, embedded: true })
  assert.equal(detail.messages.value[1].parts[0].text, '已核对')
  assert.equal(calls.includes('/api/jobs'), false)
  detail.unmount()
  restored.closeDialog()
  restored.unmount()
  const closed = await mount(center)
  assert.equal(closed.entry.value, undefined)
  closed.unmount()
  await accepted()
  current.value = 'home'
  current.value = 'agents/available'
  const returned = await mount(center)
  assert.equal(returned.entry.value, undefined)
  returned.unmount()
  for (const change of [{ space: 'store' }, { identityEpoch: 2 }, { permissions: ['agents.available'] }]) {
    await accepted()
    platform.principal.value = { ...platform.principal.value!, ...change }
    const next = await mount(center)
    assert.equal(next.entry.value, undefined)
    next.unmount()
  }
})

test('弹窗保留自动选版依据，只有提交权限的账号可核对受理编号，不读取正文', async (t) => {
  const { mount, current } = setup(t, [])
  const selected = { ...assistant, choice: { kind: 'default', revision: 6 } }
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    calls.push(path)
    if (path === '/api/v1/agents/available') return Response.json({ items: [assistant] })
    if (path === '/api/v1/agents/resolveRoute') return Response.json(selected)
    assert.equal(path, '/api/jobs')
    assert.deepEqual(JSON.parse(String(init.body)).selection, selected)
    return Response.json({ ...first, selection: selected })
  })
  const agent = await mount(center)
  await agent.choose(assistant.agentId)
  assert.equal(agent.entry.value.reference, 'auto-default-6-4')
  const draft = await mount(component, { ...agent.entry.value, embedded: true }, () =>
    assert.fail('越权打开'),
  )
  draft.input.value = '提交本轮'
  await draft.send()
  await draft.send()
  assert.equal(draft.submitted.value, 'turn')
  assert.equal(current.value, 'agents/available')
  assert.deepEqual(calls.slice(2), ['/api/v1/agents/available', '/api/v1/agents/resolveRoute', '/api/jobs'])
  const blocked = await mount(component, { jobId: 'turn' })
  assert.match(blocked.error.value, /无法读取/)
  assert.equal(calls.length, 5)
})

test('关闭弹窗取消未完成的历史请求，迟到结果不会更新已关闭的会话', async (t) => {
  const { mount } = setup(t)
  const response = deferred<Response>()
  let signal: AbortSignal | undefined
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/v1/jobs/read') return Response.json({ ...first, state: 'running', text: '问题' })
    assert.equal(path, '/api/v1/jobs/list')
    signal = init.signal!
    return response.promise
  })
  const detail = await mount(component, { jobId: 'turn', embedded: true })
  detail.unmount()
  assert.equal(signal?.aborted, true)
  response.resolve(Response.json({ items: [first] }))
  await setImmediate()
  assert.deepEqual(detail.messages.value, [])
  assert.deepEqual(detail.previous.value, [])
})

test('关闭弹窗时取消在途提交，迟到的受理回执不会打开下一轮或清掉其他草稿', async (t) => {
  const { mount, studio } = setup(t)
  const response = deferred<Response>()
  const started = deferred<AbortSignal>()
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/v1/agents/available') return Response.json({ items: [assistant] })
    assert.equal(path, '/api/jobs')
    started.resolve(init.signal!)
    return response.promise
  })
  const turns: string[] = []
  const draft = await mount<[string, string]>(component, { embedded: true }, (_, id) => turns.push(id))
  draft.input.value = '查看库存'
  const submit = draft.send()
  const signal = await started.promise
  draft.unmount()
  assert.equal(signal.aborted, true)
  assert.equal(studio.ui.dirty, false)
  const next = await mount(component, { embedded: true })
  next.input.value = '保留新问题'
  response.resolve(Response.json({ ...first, selection: assistant }))
  await submit
  assert.deepEqual(turns, [])
  assert.equal(studio.ui.dirty, true)
  assert.equal(next.input.value, '保留新问题')
})
