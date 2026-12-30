import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { shallowRef } from 'vue'
import * as toolPolicy from '@mira/contracts/tool-policy'
import * as toolBindings from '@mira/contracts/tool-binding'
import { isJob } from '@mira/contracts/platform'
import { visit, type Row } from '../../helpers/studio.ts'
import { compileView } from '../../helpers/vue.ts'
import { platformRoutes } from '../../../src/router/routes.ts'
import { platform as staff } from '../../../src/modules/workbench/staff/route.ts'
import { platform as business } from '../../../src/modules/management/business/route.ts'
import { platform as policy } from '../../../src/modules/management/gateway/route.ts'
import { platform as catalog } from '../../../src/modules/resources/mcp/route.ts'
import { platform as connections } from '../../../src/modules/settings/connections/route.ts'
import { platform as models } from '../../../src/modules/settings/models/route.ts'
import { PlatformError, explain } from '../../../src/utils/request/platform.ts'

function workspace(t: TestContext, path: string, replies: Record<string, unknown>) {
  const context = visit(t, path)
  const { studio, imports, calls, read } = context
  imports['@mira/contracts/tool-policy'] = toolPolicy
  imports['@mira/contracts/tool-binding'] = toolBindings
  imports['@mira/contracts/platform'] = { isJob }
  const targets: string[] = []
  Object.assign(studio, { leave: () => true, go: (key: string) => targets.push(key) })
  imports['utils/request/platform'] = {
    can: () => true,
    principal: shallowRef({ actor: 'admin', space: 'sales' }),
    PlatformError,
    explain,
    requestId: () => crypto.randomUUID(),
    post: async (endpoint: string, input: Row = {}) => {
      const op = endpoint.replace('/api/v1/', '')
      calls.push({ op, ...input })
      const result = replies[op]
      if (result instanceof Error) throw result
      assert.ok(result, 'unexpected ' + op)
      return structuredClone(result)
    },
  }
  for (const key of [
    'composables/useOperation',
    'modules/management/business/enterprise',
    'modules/management/business/client',
    'modules/workbench/staff/plan',
    'modules/workbench/staff/client',
    'modules/settings/connections/grants',
    'modules/settings/connections/client',
    'modules/settings/models/readiness',
    'modules/settings/models/client',
    'modules/management/gateway/approval',
  ]) {
    imports[key] = read(key + '.ts')
  }
  imports['modules/settings/connections/public'] = imports['modules/settings/connections/client']
  return { ...context, targets }
}
test('DB03 业务、网关、岗位和配置的导航与深链逐项依权限和空间校验', () => {
  const routes = platformRoutes([...staff, ...business, ...policy, ...catalog, ...connections, ...models])
  const allowed =
    (...keys: string[]) =>
    (key: string) =>
      keys.includes(key)
  for (const user of ['enterprise.read', 'enterprise.write', 'enterprise.receipt', 'staff.read']) {
    assert.equal(routes.resolve('gateway-policy', allowed(user), 'sales'), undefined)
  }
  assert.equal(routes.resolve('gateway-policy', allowed('enterprise.review'), 'sales')?.key, 'gateway-policy')
  for (const right of ['tools.manage', 'tools.review', 'policy.manage', 'policy.review'])
    assert.equal(
      routes.resolve('gateway-policy', allowed('enterprise.' + right), 'sales')?.key,
      'gateway-policy',
    )
  assert.equal(routes.resolve('mcp', allowed('enterprise.read'), 'sales')?.key, 'mcp')
  assert.equal(routes.resolve('business/job', allowed('enterprise.read'), 'sales'), undefined)
  assert.equal(routes.resolve('business/job', allowed('enterprise.receipt'), 'sales')?.key, 'business')
  assert.equal(routes.resolve('staff/id', allowed('staff.read'), null), undefined)
  assert.deepEqual(
    routes
      .navigation(allowed('models.list', 'connections.list', 'staff.read'), null)
      .flatMap((g) => g.items.map((i) => i.key)),
    ['models', 'connections'],
  )
  for (const part of [
    'resources/mcp/pages/platform',
    'management/gateway/pages/platform',
    'management/gateway/components/PolicyEditor',
    'workbench/staff/components/PlatformCases',
    'workbench/staff/components/PlatformMemory',
    'workbench/staff/components/PlatformProfile',
  ]) {
    assert.doesNotMatch(compileView('modules/' + part + '/index.vue').source, /v-html|\sdisabled(?:=|\s)/)
  }
})
test('DB03 企业工具列表只展示通用名称和待发送状态，详情按原单读取可见绑定', async (t) => {
  const registration = {
    ...toolBindings.warehouseBinding('stock_lookup', 'sandbox', 'sales'),
    serviceId: 'branches',
    name: 'shop_inventory',
    parameters: [{ name: 'store', choices: ['HZ01'] }],
  }
  const job = {
    jobId: 'inventory',
    sessionId: 'dialog',
    attemptId: 'attempt',
    agentId: 'clerk',
    basisId: 'sales',
    tool: toolBindings.bindingKey(registration),
    state: 'ready',
    callId: 'check',
    round: 1,
    revision: 2,
    version: 1,
    updatedMs: 1,
    cancelReadyRead: true,
  }
  const replies: Row = {
    'jobs/list': { items: [job] },
    'jobs/read': { ...job, registration },
    'enterprise/receipt': {
      id: 'check',
      jobId: 'inventory',
      tool: job.tool,
      status: 'ready',
      revision: 1,
      args: { store: 'HZ01' },
    },
  }
  const { mount, calls, current } = workspace(t, 'business', replies)
  const page = 'modules/management/business/pages/platform/index'
  const list = await mount(page)
  assert.deepEqual(list.jobs.value, [job])
  assert.equal(list.jobStates[job.state], '待发送')
  assert.equal(list.businessSummaryLabel(job.tool), '企业工具')
  assert.deepEqual(
    calls.map((call) => call.op),
    ['jobs/list'],
  )
  current.value = 'business/inventory'
  const detail = await mount(page)
  assert.match(detail.title.value, /shop_inventory.*branches/)
  assert.equal(detail.state.value.label, '待发送')
  replies['jobs/read'] = job
  await detail.reload()
  assert.equal(detail.job.value, undefined)
  assert.equal(detail.receipt.value, undefined)
  assert.doesNotMatch(detail.title.value, /shop_inventory|branches/)
})
test('DB03 出库按同一原单确认，中断后只查单，回执办结和模型续办分开', async (t) => {
  const job = {
    jobId: 'order',
    tool: 'submit_outbound',
    state: 'confirm',
    agentId: 'a',
    revision: 4,
    callId: 'original',
  }
  const record = {
    id: 'original',
    jobId: 'order',
    tool: job.tool,
    revision: 2,
    status: 'confirmation',
    args: { sku: 'SKU1', quantity: 1 },
  }
  const replies: Row = {
    'jobs/read': job,
    'enterprise/receipt': record,
    'enterprise/confirm': new TypeError(),
    'jobs/resume': { ...job, state: 'succeeded' },
  }
  const { calls, targets, mount } = workspace(t, 'business/order', replies)
  const page = await mount('modules/management/business/pages/platform/index')
  assert.equal(page.state.value.next, 'confirm')
  await Promise.all([page.act('confirm'), page.act('confirm')])
  await page.act('dispatch')
  assert.equal(page.locked.value, true)
  assert.equal(calls.filter((c) => c.op === 'enterprise/confirm').length, 1)
  assert.equal(calls.at(-1)?.expectedRevision, 2)
  assert.equal(calls.at(-1)?.id, 'original')
  assert.equal(calls.at(-1)?.decision, 'confirm')
  replies['enterprise/receipt'] = { ...record, status: 'succeeded', revision: 3 }
  replies['jobs/read'] = { ...job, state: 'receipt', revision: 6 }
  await page.reload()
  assert.equal(page.state.value.next, 'end')
  await page.act('finish')
  assert.equal(calls.at(-1)?.receiptOnly, true)
  assert.equal(calls.at(-1)?.expectedRevision, 6)
  assert.deepEqual(targets, ['chat/job/order'])
  assert.ok(!calls.some((c) => c.op === 'enterprise/dispatch'))
  const another = await mount('modules/management/business/pages/platform/index')
  await another.act('resume')
  assert.equal(calls.at(-1)?.receiptOnly, false)
  replies['jobs/read'] = { ...job, state: 'receipt', revision: 7, reviewPending: true }
  const pendingReview = await mount('modules/management/business/pages/platform/index')
  const sent = calls.length
  await pendingReview.act('finish')
  assert.equal(calls.length, sent)
  assert.match(pendingReview.finishBlocked.value, /复核/)
  replies['jobs/read'] = { ...job, state: 'receipt', revision: 8, files: [{ fileId: 'bill' }] }
  const attached = await mount('modules/management/business/pages/platform/index')
  const beforeFinish = calls.length
  await attached.act('finish')
  assert.equal(calls.length, beforeFinish)
  assert.match(attached.finishBlocked.value, /附件/)
  await attached.act('resume')
  assert.equal(calls.at(-1)?.receiptOnly, false)
  await pendingReview.act('resume')
  assert.equal(calls.at(-1)?.receiptOnly, false)
  assert.equal(calls.at(-1)?.expectedRevision, 7)
})
test('DB03 按原号搜索拒绝串单，错误响应不产生跳转或重发', async (t) => {
  const { calls, targets, mount } = workspace(t, 'business', {
    'jobs/list': { items: [] },
    'enterprise/receipt': {
      id: 'a',
      jobId: 'b',
      operationId: 'other',
      revision: 1,
      status: 'succeeded',
      tool: 'stock_lookup',
      args: {},
    },
  })
  const page = await mount('modules/management/business/pages/platform/index')
  page.lookup.value = 'order'
  await page.search()
  assert.equal(calls.at(-1)?.operationId, 'order')
  assert.ok(page.error.value)
  assert.deepEqual(targets, [])
})
test('BA46 按回执号核对原单，复验离线后清除旧明细且不重发', async (t) => {
  const replies: Row = {
    'jobs/list': { items: [] },
    'enterprise/receipt': {
      id: 'call',
      jobId: 'job',
      tool: 'submit_outbound',
      revision: 3,
      status: 'succeeded',
      operationId: 'order',
      receiptId: 'warehouse-slip',
      args: { sku: 'MILK-01' },
    },
  }
  const { mount, calls, targets } = workspace(t, 'business', replies)
  const page = await mount('modules/management/business/pages/platform/index')
  page.lookupType.value = 'receiptId'
  page.lookup.value = 'warehouse-slip'
  await page.search()
  assert.equal(page.searched.value.operationId, 'order')
  replies['enterprise/receipt'] = new PlatformError(503, 'RECEIPT_AUTHORITY_UNAVAILABLE')
  await page.search()
  assert.equal(page.searched.value, undefined)
  assert.match(page.error.value, /回执已隐藏/)
  assert.deepEqual(calls.slice(-2), [
    { op: 'enterprise/receipt', receiptId: 'warehouse-slip' },
    { op: 'enterprise/receipt', receiptId: 'warehouse-slip' },
  ])
  assert.deepEqual(targets, [])
})
test('DB03 办理时失权会清除原任务与回执，核对前不得再次发件', async (t) => {
  const job = { jobId: 'order', tool: 'submit_outbound', state: 'waiting', revision: 2, callId: 'original' }
  const replies: Row = {
    'jobs/read': job,
    'enterprise/receipt': {
      id: job.callId,
      jobId: job.jobId,
      tool: job.tool,
      revision: 3,
      status: 'ready',
      args: { sku: 'SKU1' },
    },
    'enterprise/dispatch': new PlatformError(403, 'FORBIDDEN'),
  }
  const { calls, mount } = workspace(t, 'business/order', replies)
  const page = await mount('modules/management/business/pages/platform/index')
  assert.equal(page.receipt.value.args.sku, 'SKU1')
  await page.act('dispatch')
  assert.equal(page.locked.value, true)
  assert.equal(page.receipt.value, undefined)
  assert.equal(page.job.value, undefined)
  replies['jobs/read'] = new PlatformError(404, 'NOT_VISIBLE')
  await page.reload()
  await page.act('dispatch')
  assert.equal(calls.filter((c) => c.op === 'enterprise/dispatch').length, 1)
})
test('DB03 授权地址不完整时不得继续办理，核对后仅向原单提交', async (t) => {
  const job = {
    jobId: 'order',
    tool: 'submit_outbound',
    state: 'interaction_required',
    revision: 2,
    callId: 'original',
  }
  const record = {
    id: job.callId,
    jobId: job.jobId,
    tool: job.tool,
    revision: 3,
    status: job.state,
    args: { sku: 'SKU1' },
  }
  const replies: Row = { 'jobs/read': job, 'enterprise/receipt': record, 'enterprise/continue': record }
  const { calls, mount } = workspace(t, 'business/order', replies)
  const page = await mount('modules/management/business/pages/platform/index')
  await page.act('continue')
  assert.equal(calls.filter((c) => c.op === 'enterprise/continue').length, 0)
  replies['enterprise/receipt'] = { ...record, url: 'https://g.example/gateway/v1/interactions/abc/start' }
  await page.reload()
  await page.act('continue')
  assert.deepEqual(
    calls.filter((c) => c.op === 'enterprise/continue').map((c) => c.id),
    ['original'],
  )
})
test('DB03 交接或失去资格后，刷新或原命令被拒会立即清空工作台旧事项和派工', async (t) => {
  const employee = {
    staffId: 'desk',
    title: '交接员',
    supervisor: 'admin',
    state: 'active',
    revision: 1,
    assignments: [],
    cases: [{ caseId: 'prior', state: 'human' }],
    plans: [],
  }
  const replies: Row = {
    'staff/list': { items: [employee] },
    'staff/options': { staffIds: ['desk'], supervisors: ['admin'], releases: [], sources: [] },
    'staff/cases/close': new PlatformError(403, 'FORBIDDEN'),
  }
  const { mount } = workspace(t, 'staff/desk', replies)
  const board = await mount('modules/workbench/staff/pages/platform/index')
  assert.equal(board.alerts.value.cases, 1)
  await board.commit('cases/close', { caseId: 'prior', expectedRevision: 1, evidence: '核验' }, '已结案')
  assert.equal(board.employee.value, undefined)
  assert.deepEqual(board.options.value.supervisors, [])
  board.refresh()
  await setImmediate()
  assert.equal(board.employee.value.staffId, 'desk')
  replies['staff/list'] = new PlatformError(403, 'FORBIDDEN')
  board.refresh()
  await setImmediate()
  assert.equal(board.employee.value, undefined)
  assert.equal(board.alerts.value.cases, 0)
})
test('DB03 本人仍有委托资格时可接管自己的事项，无需主管身份', async (t) => {
  const item = {
    staffId: 'desk',
    caseId: 'mine',
    state: 'human',
    revision: 3,
    jobId: 'j1',
    rounds: [{ jobId: 'j1', round: 1 }],
    actions: [],
  }
  const { mount } = workspace(t, 'staff/desk', { 'staff/cases/read': item })
  const submitted: Row[] = []
  const form = await mount('modules/workbench/staff/components/PlatformCases/index', {
    employee: { staffId: 'desk', assignments: [{ mode: 'delegated', assignmentId: 'own' }], cases: [item] },
    wait: '',
    manager: false,
    commit: async (op: string, body: Row) => {
      submitted.push({ op, ...body })
    },
  })
  form.view('mine')
  await setImmediate()
  assert.equal(form.canClose.value, true)
  form.start('close')
  form.text.value = '原单已按人工流程核对'
  await form.save()
  assert.deepEqual(submitted, [
    { op: 'cases/close', caseId: 'mine', expectedRevision: 3, evidence: '原单已按人工流程核对' },
  ])
})
test('DB03 岗位事件不沿用时间参数，计划未到期不丢草稿或锁死', async (t) => {
  const employee = {
    staffId: 'desk',
    supervisor: 'admin',
    state: 'active',
    title: '值守',
    revision: 1,
    plans: [],
    cases: [],
    assignments: [{ assignmentId: 'role', mode: 'position', expiresMs: Date.now() + 86400000 }],
  }
  const options = { staffIds: [], supervisors: [], releases: [], sources: ['orders'] }
  const replies: Row = {
    'staff/list': { items: [employee] },
    'staff/options': options,
    'staff/plans/save': { revision: 1 },
    'staff/plans/triggerOnce': new PlatformError(409, 'NOT_DUE'),
  }
  const { calls, mount, studio } = workspace(t, 'staff/desk', replies)
  const board = await mount('modules/workbench/staff/pages/platform/index')
  assert.equal(board.manager.value, true)
  const form = await mount('modules/workbench/staff/components/PlatformPlans/index', {
    employee,
    manager: true,
    options,
    wait: '',
    commit: board.commit,
  })
  form.edit()
  form.resetInventory()
  assert.equal(studio.ui.dirty, true)
  Object.assign(form.draft.value, {
    planId: 'night',
    text: '整理当日出库回执',
    kind: 'event',
    source: 'orders',
    catchup: true,
  })
  await form.save()
  const save = calls.find((c) => c.op === 'staff/plans/save')!
  assert.equal(studio.ui.dirty, false)
  assert.equal(save.source, 'orders')
  assert.equal(save.assignmentId, 'role')
  for (const key of ['catchup', 'weekday', 'time']) assert.equal(Object.hasOwn(save, key), false)
  await form.trigger({ planId: 'morning' })
  assert.match(board.error.value, /尚未到/)
  assert.equal(board.pending.value, false)
  form.edit({ planId: 'duty', revision: 2, enabled: false, kind: 'event', lastDecision: 'review_required' })
  assert.equal(form.draft.value.text, '')
  assert.equal(form.draft.value.assignmentId, '')
  Object.assign(form.draft.value, { source: 'orders', text: '接任者重新交办' })
  await form.save()
  assert.equal(calls.filter((c) => c.op === 'staff/plans/save').length, 1)
  form.draft.value.assignmentId = 'role'
  await form.save()
  assert.equal(calls.filter((c) => c.op === 'staff/plans/save').length, 2)
  assert.equal(calls.filter((c) => c.op === 'staff/plans/save').at(-1)?.expectedRevision, 2)
})
test('从外部协作进入连接时只列同类连接和目标，新增编号仍校验所有连接', async (t) => {
  const { mount } = workspace(t, 'connections/a2a', {
    'connections/list': {
      items: [
        { id: 'kb', kind: 'ragflow', version: 1, revision: 1 },
        { id: 'bridge', kind: 'a2a', version: 1, revision: 1 },
      ],
      grants: [],
      targets: [
        { ref: 'data', kind: 'ragflow' },
        { ref: 'external', kind: 'a2a' },
      ],
    },
  })
  const page = await mount('modules/settings/connections/pages/platform/index')
  assert.equal(page.selected.value.id, 'bridge')
  assert.equal(page.rows.value.length, 1)
  page.begin('grant')
  assert.equal(page.purpose.value, 'a2a')
  page.purpose.value = 'probe'
  assert.match(page.invalid.value, /用途与连接类型不符/)
  assert.ok(!Object.hasOwn(page.otherPurposes, 'a2a'))
  assert.deepEqual(
    page.targets.value.map((t: Row) => t.ref),
    ['external'],
  )
  page.begin('register')
  page.id.value = 'kb'
  assert.match(page.invalid.value, /未占用/)
})
test('DB03 连接授权固定当前空间和原版本，撤回时按助手、用途取原授权修订', async (t) => {
  const item = { id: 'bridge', kind: 'a2a', version: 2, revision: 3, state: 'active' }
  const grant = {
    id: item.id,
    version: 2,
    revision: 7,
    target: 'sales',
    agentId: 'assistant',
    purpose: 'a2a',
    state: 'active',
  }
  const { calls, mount } = workspace(t, 'connections', {
    'connections/list': {
      items: [item],
      grants: [{ ...grant, revision: 8, target: 'other' }, grant],
      targets: [],
    },
    'connections/revoke': { id: 'bridge', revision: 8 },
  })
  const page = await mount('modules/settings/connections/pages/platform/index')
  page.begin('revoke', grant)
  page.apply()
  await setImmediate()
  const revoke = calls.find((c) => c.op === 'connections/revoke')!
  assert.equal(revoke.target, 'sales')
  assert.equal(revoke.purpose, 'a2a')
  assert.equal(revoke.expectedRevision, 7)
  assert.equal(revoke.version, 2)
  assert.equal(revoke.agentId, 'assistant')
  assert.ok(!('ref' in revoke))
})
test('DB03 试连证明与模型版本绑定，静态检查不触发收费试连', async (t) => {
  const item = { id: 'agent', model: 'sample', version: 2, connectionRevision: 1, state: 'draft' }
  const { calls, mount } = workspace(t, 'models', {
    'connections/list': { items: [], grants: [], targets: [] },
    'models/list': {
      items: [item],
      runs: [{ ...item, version: 1, state: 'verified', runId: 'old' }],
      defaultModel: null,
      settingsRevision: 1,
    },
    'models/check': item,
  })
  const page = await mount('modules/settings/models/pages/platform/index')
  page.begin('publish')
  page.execute()
  assert.equal(page.proof.value, undefined)
  page.check()
  await setImmediate()
  assert.equal(calls.at(-1)?.op, 'models/check')
  assert.match(page.success.value, /agent 第 2 版静态检查通过/)
  page.start(item)
  assert.equal(page.success.value, '')
  assert.ok(!calls.some((c) => ['models/publish', 'models/probe'].includes(c.op)))
})

test('DB03 旧版策略不按 C 展示，复核员只能退回并请申请人重新核对', async (t) => {
  const { mount } = workspace(t, 'gateway-policy', {})
  const current = {
    mode: 'user',
    action: 'stock.read',
    adapter: 'oauth',
    digest: 'bundle',
    reuseMode: 'A',
    enabled: true,
    writeReuse: false,
    readReuseSeconds: 0,
    writeReuseSeconds: 0,
    evidenceReuseSeconds: 0,
    coalesceReads: false,
  }
  const invalid = { ...current, reuseMode: 'B', readGroup: 'legacy' }
  const status: Row = {
    rules: [current],
    version: 2,
    tools: [],
    packages: [{ name: 'oauth', digest: 'bundle', installed: true }],
    management: ['policy.review'],
    pending: { version: 3, digest: 'old', author: 'admin', rules: [invalid] },
  }
  const calls: Row[] = []
  const page = await mount('modules/management/gateway/components/PolicyEditor/index', {
    rights: ['policy.review'],
    actor: 'reviewer',
    load: async (body: Row) => {
      calls.push(body)
      if (body.op === 'reject') status.pending = null
      return status
    },
  })
  assert.match(page.approvalBlocked.value, /重新/)
  assert.doesNotMatch(page.summary(invalid), /同系统相容范围|按工具隔离/)
  await page.request('approve')
  assert.ok(!calls.some((c) => c.op === 'approve'))
  await page.request('reject')
  assert.deepEqual(calls.at(-1), { op: 'reject', version: 3, digest: 'old' })
  assert.equal(page.draft.value[0].reuseMode, 'A')
})

test('AC92 按服务端核准的职责显示工具与接入设置，异类改动、复核和探测均不发出', async (t) => {
  const { mount } = workspace(t, 'gateway-policy', {})
  const requested: string[] = []
  const page = await mount('modules/management/gateway/components/PolicyEditor/index', {
    rights: ['tools.manage', 'tools.review', 'policy.manage', 'policy.review'],
    actor: 'admin',
    load: async ({ op }: Row) => {
      requested.push(op)
      return {
        management: ['tools.manage'],
        toolVersion: 1,
        tools: [],
        rules: [],
        packages: [],
        eligible: [],
      }
    },
  })
  assert.ok(page.canTools.value)
  assert.equal(page.canPolicy.value, false)
  page.editPolicy()
  assert.equal(page.editing.value, false)
  for (const op of ['propose', 'probe', 'reject', 'approveTools']) await page.request(op)
  assert.deepEqual(requested, ['status'])
  page.editTools()
  assert.equal(page.editingTools.value, true)
})

test('DB03 待复核工具保留生效版本，撤回引用待审摘要，普通复核员不能发起编辑', async (t) => {
  const { mount, studio } = workspace(t, 'gateway-policy', {})
  const live = {
    mode: 'user',
    tool: 'stock_availability',
    enabled: false,
    version: 1,
    clients: [],
    fields: ['sku', 'available', 'unit'],
  }
  const status: Row = {
    version: 4,
    management: ['tools.manage', 'tools.review'],
    toolVersion: 7,
    tools: [live],
    rules: [],
    packages: [],
    eligible: [{ ...live, clients: ['workbench'] }],
    pendingTools: null,
  }
  const requests: Row[] = []
  async function load(body: Row) {
    requests.push(body)
    if (body.op === 'proposeTools')
      status.pendingTools = { author: 'admin', version: 8, digest: 'proposed', tools: body.tools }
    if (body.op === 'withdrawTools') status.pendingTools = null
    return status
  }
  const props = { rights: ['tools.manage'], actor: 'admin', load }
  const page = await mount('modules/management/gateway/components/PolicyEditor/index', props)
  page.mode.value = 'machine'
  assert.equal(page.visibleTools.value.length, 0)
  page.mode.value = live.mode
  page.action.value = 'stock.read'
  assert.equal(page.visibleTools.value.length, 1)
  page.action.value = 'stock.submit'
  assert.equal(page.visibleTools.value.length, 0)
  page.editTools()
  assert.equal(page.visibleTools.value.length, 1)
  assert.ok(studio.ui.dirty)
  page.opening.value[0].enabled = true
  assert.match(page.invalidTools.value, /应用/)
  page.opening.value[0].clients = ['workbench']
  assert.equal(page.invalidTools.value, '')
  await page.request('proposeTools')
  assert.equal(requests.at(-1)?.version, 7)
  assert.equal(page.liveTool(live).enabled, false)
  assert.equal(page.opening.value[0].enabled, true)
  assert.equal(studio.ui.dirty, false)
  await page.request('withdrawTools')
  assert.deepEqual(requests.at(-1), { op: 'withdrawTools', version: 8, digest: 'proposed' })
  assert.equal(page.opening.value[0].enabled, false)
  const review = await mount('modules/management/gateway/components/PolicyEditor/index', {
    ...props,
    rights: ['tools.review'],
    actor: 'reviewer',
  })
  review.editTools()
  assert.equal(review.editingTools.value, false)
})

test('DB03 授权整个空间时省略可选助手编号，避免向服务发送空编号', async (t) => {
  const target = { id: 'provider', kind: 'local', version: 1, revision: 1, state: 'active' }
  const { mount, calls } = workspace(t, 'connections', {
    'connections/list': { items: [target], grants: [], targets: [] },
    'connections/grant': { id: target.id, revision: 1 },
  })
  const page = await mount('modules/settings/connections/pages/platform/index')
  page.begin('grant')
  page.expiry.value = new Date(Date.now() + 3600000).toISOString()
  page.apply()
  await setImmediate()
  const payload = calls.find((c) => c.op === 'connections/grant')!
  assert.equal(payload.purpose, 'probe')
  assert.equal(payload.target, 'sales')
  assert.ok(!Object.hasOwn(payload, 'agentId'))
})

test('W24 岗位采购只操作指定事项，重试后按原单复核且不能绕过领取手工发件', async (t) => {
  const purchase = {
    jobId: 'buy',
    tool: 'purchase_fulfillment',
    purchaseStep: 'ship',
    agentId: 'buyer',
    state: 'failed',
    retryable: true,
    revision: 14,
    callId: 'ship',
    operationId: 'W24',
  }
  const entry = { caseId: 'case', staffId: 'counter', jobId: 'buy', purchase }
  const args = { reference: 'P1', sku: 'MILK-01', quantity: 1, destination: 'shop' }
  const receipt = {
    id: 'ship',
    jobId: 'buy',
    tool: purchase.tool,
    step: 'ship',
    revision: 5,
    status: 'failed',
    args,
    operationId: 'W24',
    businessStatus: 'not_delivered',
  }
  const replies: Row = {
    'staff/cases/read': entry,
    'enterprise/receipt': receipt,
    'staff/cases/retry': purchase,
    'enterprise/confirm': { ...receipt, status: 'ready', revision: 7 },
  }
  const { calls, mount } = workspace(t, 'business/staff/case', replies)
  const page = await mount('modules/management/business/pages/platform/index')
  assert.equal(page.canRetry.value, true)
  replies['staff/cases/read'] = { ...entry, purchase: { ...purchase, state: 'waiting', revision: 15 } }
  replies['enterprise/receipt'] = { ...receipt, status: 'confirmation', revision: 6 }
  await page.act('retry')
  assert.equal(
    calls.filter(
      (x) =>
        x.op === 'staff/cases/retry' && x.caseId === 'case' && x.jobId === 'buy' && x.expectedRevision === 14,
    ).length,
    1,
  )
  assert.equal(page.state.value.next, 'confirm')
  assert.equal(page.receipt.value.operationId, 'W24')
  replies['staff/cases/read'] = { ...entry, purchase: { ...purchase, state: 'queued', revision: 16 } }
  replies['enterprise/receipt'] = replies['enterprise/confirm']
  await page.act('confirm')
  assert.equal(
    calls.filter((x) => x.op === 'enterprise/confirm' && x.id === 'ship' && x.expectedRevision === 6).length,
    1,
  )
  assert.equal(page.state.value.next, 'check')
  await page.act('dispatch')
  assert.ok(!calls.some((x) => x.op === 'enterprise/dispatch' || x.op === 'jobs/read'))
})

test('W24 仅首步录入采购单号、商品、目标和数量，预留只复用已确认内容', async (t) => {
  const job = {
    jobId: 'buy',
    tool: 'purchase_fulfillment',
    purchaseStep: 'purchase',
    agentId: 'buyer',
    state: 'waiting',
    revision: 2,
  }
  const record = {
    id: 'first',
    jobId: 'buy',
    tool: job.tool,
    step: 'purchase',
    status: 'confirmation',
    revision: 1,
  }
  const replies: Row = { 'jobs/read': job, 'enterprise/prepare': record }
  const { mount, calls } = workspace(t, 'business/buy', replies)
  const page = await mount('modules/management/business/pages/platform/index')
  assert.equal(page.args.value, null)
  page.sku.value = 'milk-01'
  page.reference.value = 'PO'
  page.destination.value = 'shop'
  page.quantity.value = 2
  await page.act('prepare')
  const first = calls.find((row) => row.op === 'enterprise/prepare')!
  assert.equal(first.step, 'purchase')
  assert.deepEqual(first.args, { sku: 'MILK-01', quantity: 2, reference: 'PO', destination: 'shop' })
  replies['jobs/read'] = { ...job, purchaseStep: 'reserve', revision: 6 }
  replies['enterprise/prepare'] = { ...record, step: 'reserve' }
  await page.reload()
  await page.act('prepare')
  const reserve = calls.filter((x) => x.op === 'enterprise/prepare').at(-1)!
  assert.equal(reserve.step, 'reserve')
  assert.deepEqual(reserve.args, {})
})
