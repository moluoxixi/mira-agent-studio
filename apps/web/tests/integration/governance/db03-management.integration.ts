import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { nextTick, ref } from 'vue'
import { compileView, assertGuardedButtons } from '../../helpers/vue.ts'
import { deferred, visit } from '../../helpers/studio.ts'
import { explain, PlatformError, requestId } from '../../../src/utils/request/platform.ts'
import { platformRoutes } from '../../../src/router/routes.ts'
import { platform as team } from '../../../src/modules/settings/team/route.ts'
import { platform as governance } from '../../../src/modules/management/governance/route.ts'
import { platform as audit } from '../../../src/modules/management/logs/route.ts'
import { platform as runs } from '../../../src/modules/management/runs/route.ts'
import { platform as quality } from '../../../src/modules/management/quality/route.ts'
import { platform as verification } from '../../../src/modules/management/verification/route.ts'
import { platform as recovery } from '../../../src/modules/management/recovery/route.ts'
import { platform as budget } from '../../../src/modules/management/usage/route.ts'
import { platform as notices } from '../../../src/modules/workbench/inbox/route.ts'

test('EA17 · 菜单和深链分开判定本人用量、企业统计、配额、审计、系统日志与运行记录', () => {
  const routes = platformRoutes([...budget, ...audit, ...runs])
  const examples = [
    ['budget.mine', 'my-usage', '个人'],
    ['budget.balance', 'usage', '运营分析'],
    ['budget.quota', 'quota', '资源配置'],
    ['audit.list', 'audit', '平台治理'],
    ['log.read', 'logs', '平台治理'],
    ['jobs.list', 'runs', '运营分析'],
  ]
  for (const [permission, target, group] of examples) {
    const can = (name: string) => permission === name
    assert.deepEqual(
      routes.navigation(can, 'sales').map((g) => [g.title, ...g.items.map((item) => item.key)]),
      [[group, target]],
    )
    for (const [, key] of examples) {
      assert.equal(routes.resolve(key, can, 'sales')?.key, target === key ? target : undefined)
      assert.equal(routes.resolve(key + '/old', can, 'sales'), undefined)
    }
    assert.equal(routes.resolve('changes', can, null), undefined)
  }
  assert.deepEqual(
    routes.navigation((p) => p === 'log.export', 'sales'),
    [],
  )
  assert.equal(routes.resolve('quota/item', (p) => p === 'budget.requests', null)?.key, 'quota')
  assert.equal(
    routes.resolve('quota/item/other', () => true, null),
    undefined,
  )
})

test('EA17 · 切换主体后不接收迟到的个人用量，失权立即清空并停止加载', async (t) => {
  const { mount, imports, read } = visit(t, 'my-usage')
  const principal = ref({ actor: 'a' })
  let allowed = true
  let count = 0
  const later = deferred<object>()
  imports['utils/request/platform'] = {
    principal,
    can: (action: string) => allowed && action === 'budget.mine',
  }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  const data = { totals: { calls: 1 }, items: [{ reference: 'original' }] }
  imports['modules/management/usage/client'] = {
    myUsage: () => (++count === 1 ? data : later.promise),
    balance: () => assert.fail('不应请求企业账单'),
  }
  const page = await mount('modules/management/usage/pages/mine/index')
  assert.deepEqual(page.usage.value, data)
  const refresh = page.load()
  assert.equal(page.usage.value, undefined)
  principal.value = { actor: 'b' }
  later.resolve(data)
  await refresh
  assert.equal(page.usage.value, undefined)
  allowed = false
  await page.load()
  assert.equal(count, 2)
})

test('EA17 · 单独改额只查规则版本，确认前不写，过期申请无法批准', async (t) => {
  const { mount, imports, read, browser } = visit(t, 'quota')
  const base = 'modules/management/'
  const rights = new Set(['budget.quota'])
  imports['utils/request/platform'] = { can: (p: string) => rights.has(p), requestId: () => 'change' }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports[base + 'governance/public'] = read(base + 'governance/composables/useRecords.ts')
  imports[base + 'usage/composables/useCurrency'] = read(base + 'usage/composables/useCurrency.ts')
  let accept = false
  Object.assign(browser, { confirm: () => accept })
  let state = { revision: 3, ruleRevision: 2, limitE8: 350 }
  let writes = 0
  imports[base + 'usage/client'] = {
    balance: () => assert.fail('改额不授予统计权'),
    exceptionRule: () => 4,
    quotaInfo: () => state,
    changeQuota: (fields: object, id: string, lookup: boolean) => {
      assert.deepEqual(fields, { expectedRevision: 3, limitE8: 1 })
      assert.equal(id, 'change')
      assert.equal(lookup, false)
      writes++
      return (state = { revision: 4, ruleRevision: 3, limitE8: 1 })
    },
  }
  const page = await mount(base + 'usage/pages/quota/index')
  assert.deepEqual(page.totals.value, state)
  page.newLimit.value = '0.123456789'
  await page.adjust()
  assert.match(page.limitIssue.value, /八位小数/)
  assert.equal(page.error.value, '')
  assert.equal(page.touched.value.limit, true)
  assert.equal(writes, 0)
  page.newLimit.value = '100.00'
  assert.equal(page.limitIssue.value, '')
  page.amount.value = '0'
  page.baseline.value.amount = '0'
  assert.match(page.requestIssue.value, /大于零/)
  assert.equal(page.baselineIssue.value, '')
  page.amount.value = '0.00000001'
  assert.equal(page.requestIssue.value, '')
  page.newLimit.value = '0.00000001'
  await page.adjust()
  assert.equal(writes, 0)
  accept = true
  await page.adjust()
  assert.equal(writes, 1)
  assert.deepEqual(page.totals.value, state)
  assert.equal(page.newLimit.value, '')
  rights.clear()
  rights.add('budget.decide')
  page.newLimit.value = '9'
  await page.adjust()
  assert.equal(writes, 1)
  Object.assign(browser, { confirm: () => assert.fail('旧规则不能审批') })
  page.decide({ state: 'pending', expiresMs: Date.now() + 10000, currentRule: 0 }, 'approved')
  rights.clear()
  rights.add('budget.exception')
  await page.load()
  assert.equal(page.rule.value, 4)
  assert.equal(page.totals.value, undefined)
})

test('操作审计按中文动作、原始代码和完整编号筛选，未识别的动作仍可查询', async (t) => {
  const { mount, imports, read } = visit(t, 'audit')
  const id = '1234567890'.repeat(5)
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports['modules/management/logs/client'] = {
    listAudit: () => [
      { action: 'knowledge.search', actor: 'admin', traceId: id },
      { action: 'future.action', actor: 'member', traceId: 'second' },
    ],
  }
  const page = await mount('modules/management/logs/pages/platform/index')
  for (const query of ['知识检索', ' Knowledge.SEARCH ', id, 'admin']) {
    page.filter.value = query
    assert.deepEqual(
      page.visible.value.map((item: { traceId: string }) => item.traceId),
      [id],
    )
  }
  page.filter.value = 'future.action'
  assert.equal(page.visible.value[0].traceId, 'second')
})

test('EA17 · 日志导出只含所筛选的摘要，独立撤销导出权或离开页面后不下载', async (t) => {
  const { mount, imports, read, current } = visit(t, 'logs')
  const base = 'modules/management/'
  const rights = new Set(['log.read'])
  imports['utils/request/platform'] = {
    can: (p: string) => rights.has(p),
    principal: ref({ actor: 'a' }),
    requestId: () => 'q',
  }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports['composables/useLatest'] = read('composables/useLatest.ts')
  imports[base + 'governance/public'] = read(base + 'governance/composables/useRecords.ts')
  const events = [
    { traceId: 'first', category: 'budget.limit', state: 'open', occurredMs: 80, body: 'private' },
    { traceId: 'second', category: 'log.gap', state: 'open', occurredMs: 60 },
  ]
  const report = { exportId: 'ticket', items: events.slice(0, 1) }
  const later = deferred<typeof report>()
  const downloads: string[] = []
  let calls = 0
  imports['utils/files/download'] = {
    csv: (_file: string, rows: string[][]) => downloads.push(rows.flat().join(',')),
  }
  imports[base + 'logs/client'] = {
    systemLogs: () => events,
    exportLogs: (body: object) => {
      assert.deepEqual(body, { traceIds: ['first'] })
      return ++calls === 1 ? report : later.promise
    },
  }
  const page = await mount(base + 'logs/pages/system/index')
  page.filter.value = '预算'
  await page.download()
  assert.equal(calls, 0)
  rights.add('log.export')
  await page.download()
  assert.match(downloads[0], /预算超限.*first/)
  assert.doesNotMatch(downloads[0], /second|private/)
  const delayed = page.download()
  rights.delete('log.export')
  later.resolve(report)
  await delayed
  rights.add('log.export')
  const leaving = page.download()
  current.value = 'home'
  await leaving
  assert.equal(downloads.length, 1)
})

test('从待办打开指定额度申请，撤权或失效不回退到另一笔', async (t) => {
  const { mount, imports, read } = visit(t, 'quota/mine')
  const base = 'modules/management/'
  imports['utils/request/platform'] = { can: (key: string) => key === 'budget.requests' }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports[base + 'governance/public'] = read(base + 'governance/composables/useRecords.ts')
  let rows = [{ exceptionId: 'mine' }, { exceptionId: 'another' }]
  imports[base + 'usage/client'] = { listRequests: () => rows }
  const page = await mount(base + 'usage/pages/quota/index')
  assert.deepEqual(page.visible.value, [{ exceptionId: 'mine' }])
  rows = [rows[1]]
  await page.load()
  assert.deepEqual(page.visible.value, [])
})

test('工作首页按职责呈现待办与空态，任务追溯逐项解释无权与未参与', async (t) => {
  const base = 'modules/workbench/'
  compileView(base + 'home/pages/db03/index.vue')
  const panel = compileView('modules/management/runs/components/TaskTrace/index.vue')
  assertGuardedButtons(panel.source)
  const { mount, imports, read } = visit(t, 'home')
  imports['utils/request/platform'] = { can: () => false }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  let response = {
    items: [{ id: 'mine', state: '待处理', label: '出库', path: 'business/mine' }],
    unavailable: ['岗位待办'],
  }
  imports[base + 'inbox/public'] = { collectPending: () => response }
  const page = await mount(base + 'home/pages/db03/index')
  assert.equal(page.queue.value[0].path, 'business/mine')
  assert.deepEqual(page.unavailable.value, ['岗位待办'])
  response = { items: [], unavailable: [] }
  const loading = page.load()
  assert.deepEqual(page.queue.value, [])
  await loading
  assert.deepEqual(page.unavailable.value, [])
})

test('企业提醒与站内权限分别确认，待核只查原号，撤销同意后清空结果', async (t) => {
  const base = 'modules/workbench/inbox/'
  const { mount, imports, read } = visit(t, 'notices')
  imports['utils/request/platform'] = { can: () => true, explain: (error: Error) => error.message }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports['modules/management/governance/public'] = {
    useSubmission: () => (operation: (body: object) => unknown, input: object) => operation(input),
  }
  let consent = false
  const calls: string[] = []
  imports[base + 'pending'] = { collectPending: () => ({ items: [], unavailable: [] }) }
  imports[base + 'client'] = {
    settings: () => ({ enabled: 1, consent: 1, revision: 1, consentRevision: 3 }),
    externalSettings: () => ({
      available: true,
      enabled: true,
      consent,
      revision: 7,
      consentRevision: consent ? 2 : 1,
    }),
    listNotices: () => [{ noticeId: 'n' }],
    changeConsent: (input: object) => {
      assert.deepEqual(input, { channel: 'enterprise', enabled: !consent, expectedRevision: consent ? 2 : 1 })
      consent = !consent
    },
    externalSend: (input: object) => {
      assert.deepEqual(input, { noticeId: 'n' })
      calls.push('send')
      return { deliveryId: 'p', state: 'unknown' }
    },
    externalReceipt: (id: string) => {
      assert.equal(id, 'n')
      calls.push('receipt')
      return { deliveryId: 'p', state: 'delivered', deliveredMs: 1 }
    },
  }
  const page = await mount(base + 'pages/platform/index')
  assert.match(page.externalReason.value, /请先同意/)
  await page.checkExternal('n', true)
  assert.deepEqual(calls, [])
  await page.configure(false, true)
  await page.checkExternal('n', true)
  assert.equal(page.reports.value.n.state, 'unknown')
  await page.checkExternal('n', false)
  assert.equal(page.reports.value.n.deliveryId, 'p')
  assert.equal(page.reports.value.n.state, 'delivered')
  await page.configure(false, true)
  assert.deepEqual(page.reports.value, {})
  assert.equal(page.preferences.value.consent, 1)
  await page.checkExternal('n', true)
  assert.deepEqual(calls, ['send', 'receipt'])
})

test('按原单追溯只显示本次所选任务，切换条件后撤下原结果并丢弃晚到的明细', async (t) => {
  const { mount, imports, read, current } = visit(t, 'runs')
  const base = 'modules/management/'
  const auth = new Set(['jobs.read', 'governance.search', 'governance.trace', 'enterprise.receipt'])
  imports['utils/request/platform'] = { can: (key: string) => auth.has(key) }
  imports['composables/useLatest'] = read('composables/useLatest.ts')
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports[base + 'governance/public'] = { useSubmission: () => () => assert.fail('不应触发导出') }
  const record = {
    jobId: 'first',
    agentId: 'stock',
    basisId: 'b',
    attemptId: 'a',
    version: 1,
    state: 'receipt',
  }
  const delayed = deferred<typeof record>()
  let reads = 0
  imports[base + 'runs/client'] = {
    listJobs: () => assert.fail('未获任务列表权限，不应请求'),
    readJob: () => (++reads === 1 ? record : delayed.promise),
  }
  imports[base + 'runs/trace'] = {
    searchTrace: (kind: string, value: string) => {
      assert.equal(kind, 'operation')
      assert.equal(value, 'order1')
      return { items: [record], more: false }
    },
    taskTrace: () => record,
  }
  const page = await mount(base + 'runs/pages/platform/index')
  assert.equal(page.pageTitle.value, '运行记录')
  page.kind.value = 'operation'
  page.query.value = 'order1'
  await page.search()
  assert.equal(page.matches.value.items[0].jobId, 'first')
  await page.inspect('first')
  assert.equal(page.trace.value.jobId, 'first')
  assert.equal(page.duration.value, undefined)
  page.job.value.state = 'succeeded'
  page.history.value = {
    terminal: true,
    lastSeq: 2,
    items: [
      { seq: 1, occurredMs: 20 },
      { seq: 2, occurredMs: 1220, type: 'succeeded', attemptId: 'a' },
    ],
  }
  assert.equal(page.duration.value, '1.2 秒')
  page.history.value.reset = true
  assert.equal(page.duration.value, undefined)
  const loading = page.inspect('first')
  page.query.value = 'order2'
  assert.equal(page.matches.value, undefined)
  assert.equal(page.trace.value, undefined)
  delayed.resolve(record)
  await loading
  assert.equal(page.job.value, undefined)
  assert.equal(page.trace.value, undefined)
  auth.delete('enterprise.receipt')
  await page.search()
  assert.equal(page.matches.value, undefined)
  current.value = 'job-trace'
  assert.equal(page.pageTitle.value, '任务追溯')
})

test('回答质量须主动选择反馈类型，备注可选，提交成功后清空类型', async (t) => {
  const { mount, imports, read } = visit(t, 'quality')
  const base = 'modules/management/'
  const submitted: object[] = []
  const job = { jobId: 'job1', attemptId: 'attempt1', state: 'succeeded', answer: {} }
  imports['utils/request/platform'] = { can: () => true, principal: ref({ actor: 'a' }) }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports['modules/workbench/agent/public'] = { availableAgentTitles: () => new Map() }
  imports[base + 'runs/client'] = { listJobs: () => [job], readJob: () => job }
  imports[base + 'runs/public'] = read(base + 'runs/composables/useCompletedJob.ts')
  imports[base + 'governance/public'] = {
    protectChanges() {},
    useSubmission: () => (_action: unknown, data: object) => submitted.push(data),
  }
  imports[base + 'quality/client'] = { listFeedback: () => [] }
  const page = await mount(base + 'quality/pages/platform/index')
  assert.equal(page.category.value, '')
  page.feedback()
  assert.equal(submitted.length, 0)
  page.category.value = 'helpful'
  page.feedback()
  await nextTick()
  assert.deepEqual(submitted, [
    { jobId: 'job1', attemptId: 'attempt1', category: 'helpful', comment: undefined },
  ])
  assert.equal(page.category.value, '')
})

test('核验与反馈选中任务即开始切换，未接受或正忙时保留原选项', async (t) => {
  const { mount, imports } = visit(t, 'verification')
  imports['modules/management/governance/public'] = { moment: () => '07:05' }
  const props = {
    items: [{ jobId: 'v2' }, { jobId: 'v1' }],
    selected: 'v2',
    why: '',
    titles: new Map([['basis', '库存助手']]),
    question: '查询上月库存',
  }
  const selected: string[] = []
  const choice = await mount<[string, string]>(
    'modules/management/runs/components/JobChoice/index',
    props,
    (_, id) => selected.push(id),
  )
  assert.match(choice.jobLabel({ jobId: 'v2', basisId: 'basis' }), /库存助手 · 查询上月库存/)
  assert.doesNotMatch(choice.jobLabel({ jobId: 'v1', basisId: 'basis' }), /查询上月库存/)
  choice.choose('v1')
  assert.deepEqual(selected, ['v1'])
  assert.equal(props.selected, 'v2')
  props.why = '正在处理，完成后可切换任务'
  choice.choose('v1')
  assert.equal(props.selected, 'v2')
  assert.deepEqual(selected, ['v1'])
})

test('核验切任务立即撤下旧附件、工作表和校正，等待期间不能按旧依据发起新批次', async (t) => {
  const { mount, imports, read } = visit(t, 'verification')
  const pending = deferred<{ jobId: string; attemptId: string; answer: object }>()
  const oldSheet = deferred<{ table: string; totalRows: number }>()
  let lastSignal: AbortSignal | undefined
  let requests = 0
  const base = 'modules/management/'
  imports['utils/request/platform'] = { can: () => true, principal: ref({ actor: 'a' }) }
  imports['modules/workbench/agent/public'] = { availableAgentTitles: () => new Map() }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports[base + 'runs/client'] = {
    listJobs: () => [{ jobId: 'v2', state: 'succeeded' }],
    readJob: (jobId: string) => (jobId === 'v1' ? pending.promise : { jobId, attemptId: 'a2', answer: {} }),
  }
  imports[base + 'runs/public'] = read(base + 'runs/composables/useCompletedJob.ts')
  imports[base + 'governance/public'] = {
    protectChanges() {},
    useSubmission: () => () => requests++,
  }
  imports[base + 'verification/client'] = {
    listBatches: (jobId: string) =>
      jobId === 'v2'
        ? {
            files: [{ fileId: 'xlsx', name: '双店.xlsx', tables: ['北店', '南店'] }],
            tables: [],
            items: [{ batchId: 'north' }],
          }
        : { files: [], tables: ['Sheet1'], items: [] },
    batchProgress: () => ({ batchId: 'north', table: '北店' }),
    previewSource: async ({ table }: { table: string }, signal: AbortSignal) => {
      if (table === '南店') {
        lastSignal = signal
        return oldSheet.promise
      }
      return { table, totalRows: 3 }
    },
  }
  const page = await mount(base + 'verification/pages/platform/index')
  assert.equal(page.file.value, 'xlsx')
  assert.equal(page.progress.value.table, '北店')
  page.busy.value = true
  page.chooseBatch('south')
  assert.equal(page.progress.value.batchId, 'north')
  assert.equal(page.progress.value.table, '北店')
  page.busy.value = false
  page.corrected.value = { dataRow: 12 }
  page.table.value = '南店'
  await nextTick()
  assert.equal(lastSignal?.aborted, false)
  assert.equal(page.sourcePreview.value, undefined)
  assert.equal(page.progress.value.table, '北店')
  page.from.value = 5
  const loading = page.load('v1')
  assert.equal(page.job.value, undefined)
  assert.equal(page.progress.value, undefined)
  assert.equal(page.corrected.value, undefined)
  assert.equal(page.batches.value, undefined)
  assert.deepEqual([page.file.value, page.table.value, page.from.value], ['', '', ''])
  page.begin()
  assert.equal(requests, 0)
  pending.resolve({ jobId: 'v1', attemptId: 'a1', answer: {} })
  await loading
  assert.equal(lastSignal?.aborted, true)
  oldSheet.resolve({ table: '南店', totalRows: 1 })
  await nextTick()
  await nextTick()
  assert.equal(page.job.value.jobId, 'v1')
  assert.equal(page.sourcePreview.value.table, 'Sheet1')
  assert.deepEqual(page.tables.value, ['Sheet1'])
  assert.equal(page.progress.value, undefined)
  page.batches.value = { files: [{ tables: [] }], tables: [], items: [] }
  await nextTick()
  assert.equal(page.hasSource.value, false)
  assert.match(page.startReason.value, /更换任务/)
  page.begin()
  assert.equal(requests, 0)
  await page.load('')
  assert.equal(page.job.value, undefined)
  assert.equal(page.items.value.length, 1)
})

test('同一对象追加保全时须重选原因，翻页后仍识别已生效的原因', async (t) => {
  const { mount, imports, read } = visit(t, 'recovery')
  const base = 'modules/management/'
  const dispute = { category: 'attachments', objectId: 'file1', holdId: 'first', reason: 'dispute' }
  const legal = { ...dispute, holdId: 'second', reason: 'legal' }
  const sent: object[] = []
  imports['utils/request/platform'] = { can: () => true }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports[base + 'governance/public'] = {
    protectChanges() {},
    useSubmission: () => (_action: unknown, body: object) => sent.push(body),
  }
  imports[base + 'recovery/client'] = {
    recoveryStatus: (last?: { holdId: string }) => {
      if (!last) return { ready: true, more: true, holds: [dispute] }
      assert.equal(last.holdId, 'first')
      return { ready: true, more: false, holds: [legal] }
    },
  }
  const page = await mount(base + 'recovery/pages/platform/index')
  page.addReason(dispute)
  assert.equal(page.objectId.value, 'file1')
  assert.equal(page.reason.value, '')
  assert.match(page.holdReason.value, /选择/)
  page.reason.value = 'dispute'
  page.hold()
  assert.equal(sent.length, 0)
  page.reason.value = 'legal'
  assert.ok(!page.holdReason.value)
  await page.loadMore()
  assert.equal(page.data.value.holds.length, 2)
  assert.equal(page.data.value.more, false)
  assert.match(page.holdReason.value, /已生效/)
  page.reason.value = 'investigation'
  page.hold()
  assert.deepEqual(sent, [{ category: 'attachments', objectId: 'file1', reason: 'investigation' }])
})

test('治理时间线按显示精度合并重复的发现记录，保留后续交接和延迟检测', async (t) => {
  const { mount, imports, read } = visit(t, 'governance')
  imports['utils/request/platform'] = { can: () => false }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports['modules/management/governance/composables/useRecords'] = {
    protectChanges() {},
    useSubmission() {},
    moment: (ms: number) => String(Math.floor(ms / 60000)),
  }
  const page = await mount('modules/management/governance/pages/platform/index')
  page.detail.value = {
    occurredMs: 50,
    facts: [
      { decision: 'detected', occurredMs: 1000, revision: 1 },
      { decision: 'assigned', occurredMs: 1200, revision: 2 },
    ],
  }
  const timeline = () => page.timeline.value.map((item: { label: string }) => item.label)
  assert.deepEqual(timeline(), ['发现异常', '已交接'])
  page.detail.value.facts[0].occurredMs = 61000
  page.detail.value.facts[1].occurredMs = 62000
  assert.deepEqual(timeline(), ['异常发生', '发现异常', '已交接'])
  page.detail.value.state = 'open'
  page.detail.value.allowedDecisions = ['follow_up', 'restored', 'closed']
  page.detail.value.facts.push({ decision: 'reviewed', occurredMs: 120000, revision: 3 })
  assert.match(page.currentStatus.value, /已复核/)
  assert.match(page.currentStatus.value, /待决定/)
  assert.equal(page.closing.value, false)
  page.decision.value = 'follow_up'
  assert.equal(page.closing.value, false)
  page.decision.value = 'closed'
  assert.equal(page.closing.value, true)
  page.detail.value.allowedDecisions = ['follow_up']
  page.detail.value.independentReviewRequired = true
  assert.ok(page.decisionReason.value)
  assert.match(page.status('open', 'remediated'), /独立复核/)
  assert.match(page.status('open', 'restored'), /待结案/)
  assert.match(page.status('resolved', 'reviewed'), /已办结/)
})

test('添加成员时空表单不拦截离开，选择成员后保护输入，恢复后取消保护', async (t) => {
  const { mount, imports, read, studio } = visit(t, 'spaces')
  imports['utils/request/platform'] = {
    can: () => false,
    principal: ref({ actor: 'admin' }),
    explain,
    PlatformError,
    requestId,
  }
  imports['composables/useOperation'] = read('composables/useOperation.ts')
  imports['modules/management/governance/public'] = read(
    'modules/management/governance/composables/useRecords.ts',
  )
  let code = 'REVISION_CONFLICT'
  imports['modules/settings/team/client'] = {
    listSpaces: async () => ({ items: [], mode: 'manual' }),
    changeSpace: {
      add: async () => {
        throw new PlatformError(409, code)
      },
    },
  }
  const page = await mount('modules/settings/team/pages/platform/index')
  page.edit('add')
  await nextTick()
  assert.equal(page.action.value, 'add')
  assert.equal(studio.ui.dirty, false)
  page.member.value = 'alice'
  await nextTick()
  assert.equal(studio.ui.dirty, true)
  await page.save()
  page.member.value = ''
  await nextTick()
  assert.equal(studio.ui.dirty, false)
  page.member.value = 'alice'
  code = 'DELIVERY_UNKNOWN'
  await page.save()
  page.member.value = ''
  await nextTick()
  assert.equal(studio.ui.dirty, true)
})

const pages = [
  ['settings/team', 'spaces', 'platform'],
  ['settings/team', 'integration', 'integration'],
  ['management/quality', 'quality'],
  ['management/verification', 'verification'],
  ['management/governance', 'governance'],
  ['management/logs', 'audit'],
  ['management/logs', 'logs', 'system'],
  ['management/usage', 'my-usage', 'mine'],
  ['management/usage', 'usage'],
  ['management/usage', 'quota', 'quota'],
  ['management/runs', 'runs'],
  ['management/recovery', 'recovery'],
  ['workbench/inbox', 'notices'],
]

for (const [module, key, page = 'platform'] of pages) {
  test('DB03 · ' + key + ' 页面按权限延迟加载，生产模板可编译', () => {
    const base = 'modules/' + module
    const paths = readFileSync(new URL('../../../src/' + base + '/route.ts', import.meta.url), 'utf8')
    assert.match(paths, new RegExp("key:\\s*'" + key + "'"))
    assert.match(paths, /satisfies PlatformRoute\[\]/)
    const { source, content } = compileView(base + '/pages/' + page + '/index.vue')
    assert.match(source, /<h1>/)
    assert.doesNotMatch(source, /v-html|\sdisabled(?:=|\s)|JSON.stringify|\blocalStorage\b/)
    assert.match(content, /why:/)
    assertGuardedButtons(source)
  })
}

test('DB03 · 路由与导航同时按空间和授权过滤，审计、预算复核及通知权限独立', () => {
  const routes = platformRoutes([
    ...team,
    ...governance,
    ...audit,
    ...runs,
    ...quality,
    ...verification,
    ...recovery,
    ...budget,
    ...notices,
  ])
  const canAudit = (key: string) => key === 'audit.list'
  const approve = (key: string) => key === 'budget.requests' || key === 'budget.decide'
  const read = (key: string) => key === 'jobs.list'
  for (const [, key] of pages)
    assert.equal(
      routes.resolve(key, () => false, 'sales'),
      undefined,
    )
  assert.deepEqual(
    routes.navigation(canAudit, null).flatMap((group) => group.items.map((item) => item.key)),
    ['audit'],
  )
  assert.equal(routes.resolve('quality/example', canAudit, 'sales'), undefined)
  assert.equal(
    routes.resolve('governance/example', (key) => key === 'notices.list', 'sales'),
    undefined,
  )
  assert.equal(routes.resolve('usage', approve, 'sales'), undefined)
  assert.equal(routes.resolve('quota', approve, null)?.key, 'quota')
  assert.equal(routes.resolve('runs', read, null), undefined)
  assert.equal(routes.resolve('runs', read, 'sales')?.key, 'runs')
  const trace = (key: string) => ['jobs.read', 'governance.trace', 'governance.search'].includes(key)
  assert.equal(routes.resolve('runs/legacy', trace, 'sales'), undefined)
  assert.equal(routes.resolve('job-trace/myJob', trace, null)?.key, 'job-trace')
  assert.equal(routes.resolve('job-trace', trace, null)?.key, 'job-trace')
  assert.equal(routes.resolve('job-trace', read, null), undefined)
  assert.equal(routes.resolve('job-trace/myJob', read, 'sales'), undefined)
  assert.equal(routes.resolve('job-trace/myJob', trace, 'sales')?.key, 'job-trace')
  assert.equal(
    routes
      .navigation(trace, 'sales')
      .flatMap((group) => group.items)
      .some((item) => item.key === 'job-trace'),
    false,
  )
  assert.equal(routes.resolve('integration', (key) => key === 'spaces.mode.review', null)?.key, 'integration')
})
