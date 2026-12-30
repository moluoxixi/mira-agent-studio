import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { reactive } from 'vue'
import { bindingKey, isToolBinding, warehouseBinding } from '@mira/contracts/tool-binding'
import { actionPolicy } from '@mira/contracts/tool-policy'
import { deferred, visit } from '../../helpers/studio.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import { explain, principal, requestId } from '../../../src/utils/request/platform.ts'
import * as client from '../../../src/modules/workbench/tasks/client.ts'
import { availableAgentTitles } from '../../../src/modules/workbench/agent/public.ts'
import { taskListReturn } from '../../../src/modules/workbench/tasks/presentation.ts'
import * as status from '../../../src/modules/workbench/tasks/status.ts'
import * as business from '../../../src/modules/management/business/client.ts'
import * as labels from '../../../src/modules/management/business/enterprise.ts'
import { pendingBusiness } from '../../../src/modules/management/business/public.ts'

const registration = {
  ...warehouseBinding('stock_lookup', 'sandbox', 'sales'),
  serviceId: 'branches',
  name: 'shop_inventory',
  parameters: [{ name: 'store', choices: ['HZ01'] }],
}
const tool = bindingKey(registration)
const ready = {
  jobId: 'turn',
  sessionId: 'dialog',
  agentId: 'clerk',
  basisId: 'sales',
  attemptId: 'run',
  state: 'ready',
  version: 1,
  round: 1,
  revision: 3,
  updatedMs: 1,
  tool,
  cancelReadyRead: true as const,
}
const root = 'modules/workbench/tasks/'
function setup(t: TestContext, permissions: string[]) {
  const page = visit(t, 'tasks')
  const { imports, browser } = page
  Object.assign(browser, { confirm: () => true })
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = {
    can: (p: string) => permissions.includes(p),
    requestId,
    explain,
    principal,
  }
  imports['modules/workbench/agent/public'] = { availableAgentTitles }
  imports[root + 'presentation'] = { taskListReturn }
  imports[root + 'client'] = client
  imports[root + 'status'] = status
  principal.value = {
    tenant: 'north',
    actor: 'author',
    identityEpoch: 1,
    space: 'sales',
    node: false,
    permissions,
  }
  t.after(() => {
    principal.value = null
  })
  return page
}

test('首页只请求首页任务，进入任务中心仍请求完整的最近任务窗口', async (t) => {
  const { mount, imports, current } = setup(t, ['jobs.list'])
  current.value = 'home'
  imports[root + 'public'] = { platformJobs: client.platformJobs }
  imports['modules/workbench/inbox/public'] = { collectPending: async () => ({ items: [], unavailable: [] }) }
  const queries: object[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/v1/jobs/list')
    queries.push(JSON.parse(String(init.body)))
    return Response.json({ items: [ready] })
  })
  const home = await mount('modules/workbench/home/pages/db03/index')
  assert.deepEqual(home.visible.value, [ready])
  home.unmount()
  current.value = 'tasks'
  const tasks = await mount(root + 'pages/db03/index')
  assert.deepEqual(tasks.matches.value, [ready])
  assert.deepEqual(queries, [{ view: 'home' }, {}])
})

test('助手名称仅请求当前任务的不同绑定，空列表和撤权后均不保留标题', async (t) => {
  setup(t, ['jobs.list', 'agents.available'])
  const calls: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/v1/agents/available')
    calls.push(JSON.parse(String(init.body)))
    return Response.json({ items: calls.length === 1 ? [{ basisId: 'sales', title: '门店助手' }] : [] })
  })
  assert.equal((await availableAgentTitles([])).size, 0)
  assert.equal((await availableAgentTitles([ready, ready])).get('sales'), '门店助手')
  assert.equal((await availableAgentTitles([ready])).size, 0)
  assert.deepEqual(calls, [{ basisIds: ['sales'] }, { basisIds: ['sales'] }])
})

test('按当前授权显示和检索助手名，同空间返回恢复筛选与位置，换空间清空', async (t) => {
  const permissions = ['jobs.list', 'jobs.read', 'agents.available']
  const { mount, current, studio } = setup(t, permissions)
  Object.assign(studio, { go: (path: string) => (current.value = path) })
  const returning = deferred<void>()
  let lookups = 0
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path === '/api/v1/jobs/list')
      return Response.json({ items: [ready, { ...ready, jobId: 'another', basisId: 'previous' }] })
    assert.equal(path, '/api/v1/agents/available')
    if (++lookups > 2) throw new TypeError('目录暂不可用')
    if (lookups === 2) await returning.promise
    return Response.json({
      items: [
        {
          agentId: 'clerk',
          basisId: 'sales',
          title: '仓储复核员',
          version: 1,
          revision: 4,
          state: 'active',
          targetKind: 'space',
          target: 'sales',
          fields: ['text'],
          payer: 'consumer',
          purpose: 'chat',
          expiresMs: Date.now() + 86400000,
        },
      ],
    })
  })
  const path = root + 'pages/db03/index'
  const list = await mount(path)
  list.query.value = 'CLERK'
  assert.equal(list.matches.value.length, 2)
  list.query.value = 'turn'
  assert.deepEqual(list.matches.value, [ready])
  list.query.value = '仓储复核员'
  list.filter.value = '待跟进'
  assert.deepEqual(list.matches.value, [ready])
  list.page.value = { closest: () => ({ scrollTop: 420 }) }
  list.openTask('turn')
  assert.equal(current.value, 'tasks/turn')
  list.unmount()
  current.value = 'tasks'
  const restored = await mount(path)
  const scrollTo = t.mock.fn()
  restored.page.value = { closest: () => ({ scrollTo }) }
  returning.resolve()
  await setImmediate()
  assert.deepEqual(scrollTo.mock.calls[0].arguments, [0, 420])
  assert.equal(restored.filter.value, '待跟进')
  assert.equal(restored.query.value, '仓储复核员')
  assert.deepEqual(restored.matches.value, [ready])
  await restored.load()
  assert.equal(restored.error.value, '')
  assert.equal(restored.matches.value.length, 0)
  restored.query.value = 'clerk'
  assert.equal(restored.matches.value.length, 2)
  restored.openTask('turn')
  restored.unmount()
  permissions.pop()
  principal.value = { ...principal.value!, space: 'store' }
  current.value = 'tasks'
  const switched = await mount(path)
  assert.equal(switched.filter.value, '全部')
  assert.equal(switched.query.value, '')
  switched.query.value = '仓储复核员'
  assert.equal(switched.matches.value.length, 0)
  assert.equal(lookups, 3)
})

test('企业摘要在任务、业务列表和待办都显示通用标签；进入详情必须核对完整绑定与原摘要', async (t) => {
  setup(t, ['jobs.read', 'jobs.list', 'enterprise.receipt'])
  assert.ok(isToolBinding(registration))
  assert.equal(tool.length, 87)
  let item: object = ready
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path === '/api/v1/jobs/read') return Response.json({ ...item, text: '核对', callId: 'check' })
    assert.ok(['/api/v1/jobs/list', '/api/v1/enterprise/todo'].includes(path))
    return Response.json({ items: [item] })
  })
  assert.equal(status.toolLabel(tool), '企业工具')
  assert.equal(status.toolLabel('stock_lookup'), '查询库存')
  assert.deepEqual(await client.platformJobs(), [ready])
  assert.deepEqual(await business.businessJobs(), [ready])
  assert.deepEqual(await pendingBusiness(), [
    { kind: 'business', id: 'turn', label: '企业工具', state: '待发送', path: 'business/turn' },
  ])
  for (const invalid of [
    undefined,
    null,
    {},
    { ...registration, definitionDigest: 'z'.repeat(43) },
    { ...registration, policy: actionPolicy('stock.submit') },
    warehouseBinding('stock_lookup', 'sandbox', 'sales'),
  ]) {
    item = { ...ready, registration: invalid }
    await assert.rejects(client.readJob(ready.jobId))
    await assert.rejects(business.businessJob(ready.jobId))
  }
  item = { ...ready, registration }
  await assert.rejects(client.platformJobs())
  await assert.rejects(business.businessJobs())
  await assert.rejects(pendingBusiness())
  const detail = await business.businessJob(ready.jobId)
  assert.match(labels.businessLabel(detail.tool, detail.registration), /shop_inventory.*branches/)
  assert.equal((await client.readJob(ready.jobId)).jobId, ready.jobId)
  item = { ...ready, tool: 'stock_lookup' }
  assert.equal((await client.readJob(ready.jobId)).jobId, ready.jobId)
  assert.equal((await business.businessJob(ready.jobId)).tool, 'stock_lookup')
  item = { ...ready, tool: tool.slice(1), cancelReadyRead: undefined }
  await assert.rejects(client.platformJobs())
  await assert.rejects(business.businessJobs())
  await assert.rejects(pendingBusiness())
  assert.equal(labels.receiptState('ready').label, '待发送')
})

test('原工具撤权后列表不读详情，只有标记的只读原单可取消，断线重试沿用原号与修订', async (t) => {
  const permissions = ['jobs.list', 'jobs.cancel']
  const { mount, browser } = setup(t, permissions)
  let approved = false
  Object.assign(browser, { confirm: () => approved })
  const requests: { jobId: string; requestId: string; expectedRevision: number }[] = []
  const blocked = { ...ready, jobId: 'approval', tool: 'submit_outbound', cancelReadyRead: undefined }
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/v1/jobs/list') return Response.json({ items: [ready, blocked] })
    assert.equal(path, '/api/v1/jobs/cancel')
    requests.push(JSON.parse(String(init.body)))
    if (requests.length === 1) throw new TypeError('断线')
    return Response.json({ ...ready, state: 'cancelled', revision: 4, cancelReadyRead: undefined })
  })
  const list = await mount(root + 'pages/db03/index')
  const [row, approval] = list.tasks.value
  list.query.value = '企业工具'
  assert.deepEqual(
    list.matches.value.map((job: { jobId: string }) => job.jobId),
    ['turn'],
  )
  assert.equal(list.canCancelRead(approval), false)
  assert.equal(list.canCancelRead(row), true)
  await list.cancelRead(row)
  approved = true
  await list.cancelRead(approval)
  await list.cancelRead({ ...row, revision: 2 })
  assert.equal(requests.length, 0)
  await list.cancelRead(row)
  assert.ok(list.error.value)
  assert.equal(list.tasks.value[0].state, 'ready')
  await list.load()
  await Promise.all([list.cancelRead(row), list.cancelRead(row)])
  assert.equal(requests.length, 2)
  assert.ok(requests[0].requestId)
  assert.deepEqual(requests[0], { jobId: 'turn', requestId: requests[0].requestId, expectedRevision: 3 })
  assert.deepEqual(requests[1], requests[0])
  assert.equal(list.tasks.value[0].state, 'cancelled')
  assert.equal(list.canCancelRead(list.tasks.value[0]), false)
  await list.cancelRead(row)
  assert.equal(requests.length, 2)
  permissions.pop()
  assert.equal(list.canCancelRead(ready), false)
})

test('任务详情只对可撤回的查询展示取消按钮，普通待发送审批和已派发步骤不显示', async (t) => {
  const allowed = ['jobs.cancel']
  const { mount } = setup(t, allowed)
  const props = reactive<{ job: Record<string, unknown> }>({
    job: { ...ready, registration, callId: 'check' },
  })
  const panel = await mount(root + 'components/JobActions/index', props)
  assert.equal(panel.canCancel.value, true)
  for (const patch of [
    { tool: 'stock_lookup' },
    { tool: 'stock_availability' },
    { state: 'scheduled', cancelReadyRead: undefined },
    { state: 'running', cancelReadyRead: undefined },
  ]) {
    props.job = { ...ready, ...patch }
    assert.equal(panel.canCancel.value, true)
  }
  for (const patch of [
    { cancelReadyRead: undefined },
    { tool: 'get_outbound' },
    { tool: 'submit_outbound' },
    { tool: 'purchase_fulfillment' },
    { state: 'enterprise_pending' },
    { state: 'cancelled' },
  ]) {
    props.job = { ...ready, ...patch }
    assert.equal(panel.canCancel.value, false)
  }
  allowed.pop()
  props.job = { ...ready }
  assert.equal(panel.canCancel.value, false)
})
