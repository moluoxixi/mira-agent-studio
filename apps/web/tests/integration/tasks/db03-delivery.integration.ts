import assert from 'node:assert/strict'
import test from 'node:test'
import { ref } from 'vue'
import type { AgentPath } from '@mira/contracts/platform'
import { useConversation } from '../../../src/modules/workbench/chat/composables/useConversation.ts'
import { choiceTag, fieldLabels, payerLabel } from '../../../src/modules/workbench/agent/sharing.ts'
import { useCitationSearch } from '../../../src/modules/resources/knowledge/public.ts'
import { submitJob } from '../../../src/modules/workbench/tasks/client.ts'
import { platform as tasks } from '../../../src/modules/workbench/tasks/route.ts'
import { platformRoutes } from '../../../src/router/routes.ts'
import { compileView, assertGuardedButtons } from '../../helpers/vue.ts'
import { visit } from '../../helpers/studio.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import { explain, PlatformError, requestId } from '../../../src/utils/request/platform.ts'

const base = 'modules/workbench/tasks/'
const offered: AgentPath = {
  agentId: 'clerk',
  basisId: 'sales',
  version: 1,
  title: '仓储复核员',
  state: 'active',
  revision: 4,
  targetKind: 'space',
  target: 'sales',
  fields: ['files', 'text', 'deliver'],
  payer: 'consumer',
  purpose: 'chat',
  expiresMs: Date.now() + 86400000,
}
test('首问选人只限当前授权，换依据先清人，断联时沿用原号和原收件人', async (t) => {
  const { mount, imports, studio } = visit(t, 'chat/clerk/sales')
  const sent: Record<string, unknown>[] = []
  const visits: string[] = []
  imports['modules/resources/knowledge/public'] = { useCitationSearch }
  imports['modules/workbench/agent/public'] = {
    availableAgents: () => [offered, { ...offered, basisId: 'other', fields: ['text'] }],
    choiceTag,
    fieldLabels,
    payerLabel,
  }
  imports['composables/useOperation'] = { useOperation }
  const permitted = ref(false)
  imports['utils/request/platform'] = {
    can: (action: string) => action !== 'jobs.deliver' || permitted.value,
    explain,
    PlatformError,
    requestId,
  }
  imports['modules/workbench/chat/composables/useConversation'] = { useConversation }
  imports['modules/workbench/tasks/public'] = {
    scheduleReason: () => false,
    toolLabel: (name: string) => name,
  }
  imports['router/navigation'] = { ...studio, go: (path: string) => visits.push(path) }
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/jobs')
    sent.push(JSON.parse(String(init.body)))
    if (sent.length === 1) throw new TypeError('offline')
    return Response.json({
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
      selection: offered,
    })
  })
  const page = await mount<[string, string]>(
    'modules/workbench/chat/components/SessionDetail/index',
    { agentId: 'clerk', basisId: 'sales' },
    (event, id) => {
      assert.equal(event, 'turn')
      visits.push(id)
    },
  )
  const [chosen, alternative] = page.assistantOptions.value
  assert.equal(chosen.value, offered.basisId)
  assert.match(chosen.label, /当前/)
  assert.match(alternative.label, /授权 other/)
  assert.equal(alternative.value, 'other')
  page.choose(chosen.value)
  assert.deepEqual(visits, [])
  assert.equal(page.canDeliver.value, false)
  permitted.value = true
  assert.equal(page.canDeliver.value, true)
  page.input.value = '本轮问题'
  page.recipient.value = '错误 编号'
  assert.match(page.reason.value, /收件人编号/)
  page.recipient.value = 'reader'
  page.documents.value = [{ fileId: 'confidential' }]
  assert.match(page.reason.value, /移除附件/)
  await page.send()
  assert.equal(sent.length, 0)
  page.documents.value = []
  permitted.value = false
  assert.equal(page.recipient.value, '')
  permitted.value = true
  page.recipient.value = 'reader'
  page.selected.value = 'other'
  assert.equal(page.recipient.value, '')
  assert.equal(page.canDeliver.value, false)
  page.selected.value = 'sales'
  page.recipient.value = 'reader'
  await page.send()
  assert.equal(page.uncertain.value, true)
  assert.equal(sent[0].recipient, 'reader')
  page.recipient.value = 'reviewer'
  await page.send(true)
  assert.deepEqual(sent[0], sent[1])
  assert.deepEqual(visits, ['turn'])
})
test('私人授权、后续轮次、带引用和无交付约定不能夹带收件人', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  const first = {
    submissionId: 'test',
    agentId: 'clerk',
    basisId: 'sales',
    selection: offered,
    recipient: 'reader',
    text: '本轮问题',
  }
  await assert.rejects(submitJob({ ...first, selection: { ...offered, targetKind: 'member' } }), /收件人/)
  await assert.rejects(submitJob({ ...first, selection: { ...offered, fields: ['text'] } }), /收件人/)
  await assert.rejects(submitJob({ ...first, citationIds: ['private'] }), /收件人/)
  await assert.rejects(submitJob({ ...first, sessionId: 'previous', expectedRound: 1 }), /收件人/)
  assert.equal(fetch.mock.calls.length, 0)
})

test('单独收件权允许进入收件箱，不开放任务列表和他人答复', async (t) => {
  const routes = platformRoutes(tasks)
  assert.equal(routes.resolve('tasks', (key) => key === 'jobs.receive', 'store')?.key, 'tasks')
  assert.equal(
    routes.resolve('tasks', (key) => key === 'jobs.deliver', 'store'),
    undefined,
  )
  const { receivedPage, receiveAnswer, deliveryStatus } =
    await import('../../../src/modules/workbench/tasks/recipients.ts')
  const ref = { deliveryId: 'hello', completedMs: 78 }
  let response: unknown = { items: [{ ...ref, jobId: 'private' }], more: false }
  t.mock.method(globalThis, 'fetch', async () => Response.json(response))
  assert.deepEqual(await receivedPage(), { items: [ref], more: false })
  response = { deliveryId: 'hello', text: '公开结果', jobId: 'private' }
  assert.equal(await receiveAnswer('hello'), '公开结果')
  await assert.rejects(receiveAnswer('other'), PlatformError)
  response = { items: [ref, ref], more: false }
  await assert.rejects(receivedPage(), PlatformError)
  response = { items: [ref], more: true }
  await assert.rejects(receivedPage(), PlatformError)
  response = { state: 'blocked', revision: 1, allowed: false, recipient: 'old' }
  await assert.rejects(deliveryStatus('task'), PlatformError)
})

test('收件失效后先清掉旧答复，失败时不能回显', async (t) => {
  const { mount, imports } = visit(t, 'tasks')
  const calls: string[] = []
  imports['composables/useOperation'] = { useOperation }
  imports[base + 'recipients'] = {
    receivedPage: () => ({ items: [{ deliveryId: 'hello', completedMs: 78 }], more: false }),
    receiveAnswer: (key: string) => {
      if (calls.length) throw new PlatformError(404, 'NOT_VISIBLE')
      calls.push(key)
      return '公开结果'
    },
  }
  const template = compileView(base + 'components/ReceivedAnswers/index.vue')
  assertGuardedButtons(template.source)
  const page = await mount(base + 'components/ReceivedAnswers/index')
  assert.deepEqual(page.items.value, [{ deliveryId: 'hello', completedMs: 78 }])
  await page.open('hello')
  assert.equal(page.answer.value?.text, '公开结果')
  const retry = page.open('hello')
  assert.equal(page.answer.value, undefined)
  await retry
  assert.equal(page.answer.value, undefined)
  assert.ok(page.error.value)
})

test('更换或撤回只按当前修订提交，未知回执按原命令查询', async (t) => {
  const { mount, imports, studio } = visit(t, 'tasks/mine')
  imports['composables/useOperation'] = { useOperation }
  const requests: Record<string, unknown>[] = []
  imports['utils/request/platform'] = { requestId: () => 'change', PlatformError }
  let revoked = false
  imports[base + 'recipients'] = {
    deliveryStatus: () =>
      revoked
        ? { revision: 2, state: 'revoked', allowed: true }
        : { revision: 1, state: 'available', allowed: true, recipient: 'reader' },
    changeDelivery: (input: Record<string, unknown>) => {
      requests.push({ ...input })
      if (requests.length === 1) throw Error('连接中断')
      revoked = true
      return { revision: 2 }
    },
  }
  const view = compileView(base + 'components/DeliveryEditor/index.vue')
  assertGuardedButtons(view.source)
  const page = await mount(base + 'components/DeliveryEditor/index', { jobId: 'mine' })
  assert.equal(page.data.value.recipient, 'reader')
  page.recipient.value = 'reviewer'
  assert.equal(studio.ui.dirty, true)
  page.recipient.value = ''
  assert.equal(studio.ui.dirty, false)
  await page.submit(null)
  assert.equal(studio.ui.dirty, true)
  assert.equal(page.pending.value?.recipient, null)
  await page.recheck()
  assert.deepEqual(requests, [
    { jobId: 'mine', requestId: 'change', expectedRevision: 1, recipient: null },
    requests[0],
  ])
  assert.equal(page.data.value.state, 'revoked')
  assert.equal(page.pending.value, undefined)
  assert.equal(studio.ui.dirty, false)
})
