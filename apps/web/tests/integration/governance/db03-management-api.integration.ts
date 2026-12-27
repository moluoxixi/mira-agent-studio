import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import { PlatformError } from '../../../src/utils/request/platform.ts'

const local = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
Object.defineProperty(globalThis, 'localStorage', { value: {}, configurable: true })
const { checked, useReceipt, useSubmission } =
  await import('../../../src/modules/management/governance/public.ts')
if (local) Object.defineProperty(globalThis, 'localStorage', local)
else Reflect.deleteProperty(globalThis, 'localStorage')

test('管理回执只接收声明字段，缺少必要字段或超出整数范围时拒绝', () => {
  const shape = { item: 'string', revision: 'number', source: 'string?' } as const
  assert.deepEqual(checked({ item: 'one', revision: 2, secret: 'hidden' }, shape), {
    item: 'one',
    revision: 2,
  })
  for (const invalid of [
    null,
    [],
    { item: 'one' },
    { item: 'one', revision: 1.5 },
    { item: 'one', revision: 2 ** 53 },
  ]) {
    assert.throws(() => checked(invalid, shape), PlatformError)
  }
})

test('目录补发号只允许当前推送代次与已生效的检查点序号', async (t) => {
  const { listSpaces } = await import('../../../src/modules/settings/team/client.ts')
  const valid = { items: [], mode: 'push', modeEpoch: 2, settingsRevision: 3, validUntil: 42 }
  let reply: object = { ...valid, repairFrom: 'SP1-2-5' }
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  assert.equal((await listSpaces()).repairFrom, 'SP1-2-5')
  for (const repairFrom of ['SP1-1-4', 'SP1-2-person', 'SP1-2-1\n']) {
    reply = { ...valid, repairFrom }
    await assert.rejects(listSpaces(), PlatformError)
  }
  reply = { ...valid, mode: 'manual', repairFrom: 'SP1-2-5' }
  await assert.rejects(listSpaces(), PlatformError)
})

test('治理明细只展示已授权的脱敏账单，拒绝串单和不完整费用', async (t) => {
  const { inspectIncident } = await import('../../../src/modules/management/governance/client.ts')
  const charge = {
    reference: 'a'.repeat(64),
    purpose: 'model.chat',
    priceRevision: 2,
    state: 'settled',
    maximumE8: 30,
    actualE8: 21,
  }
  const valid = {
    incidentId: 'incident',
    revision: 1,
    state: 'open',
    traceId: 'trace',
    category: 'log.gap',
    occurredMs: 1,
    jobId: 'job',
    submissionId: 'application',
    attemptId: 'original',
    callId: 'dispatch',
    stepId: 'ship',
    outboxId: 'private',
    independentReviewRequired: true,
    allowedDecisions: ['follow_up'],
    facts: [],
    charges: [{ ...charge, origin: 'private' }],
  }
  let reply: object = valid
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  const incident = await inspectIncident('incident')
  assert.deepEqual(incident.charges, [charge])
  assert.equal(incident.attemptId, 'original')
  assert.equal(incident.submissionId, 'application')
  assert.equal(incident.stepId, 'ship')
  assert.equal('outboxId' in incident, false)
  assert.deepEqual(incident.allowedDecisions, ['follow_up'])
  assert.equal(incident.independentReviewRequired, true)
  reply = { ...valid, attemptId: undefined, operationId: 'issued', category: 'budget.threshold' }
  const unpinned = await inspectIncident('incident')
  assert.equal(unpinned.operationId, 'issued')
  assert.equal(unpinned.attemptId, undefined)
  for (const invalid of [
    { incidentId: 'other' },
    { jobId: undefined },
    { stepId: 'invalid' },
    { stepId: 'ship', callId: undefined },
    { attemptId: undefined },
    { allowedDecisions: ['forced_close'] },
    { allowedDecisions: ['reviewed'] },
    { state: 'resolved', allowedDecisions: ['closed'] },
    { charges: [{ ...charge, maximumE8: -1 }] },
    { charges: [{ ...charge, actualE8: undefined }] },
    { charges: [{ ...charge, reference: 'unidentified' }] },
  ]) {
    reply = { ...valid, ...invalid }
    await assert.rejects(inspectIncident('incident'), PlatformError)
  }
})

test('任务追溯仅接收本单摘要，费用、正文与跨单导出按角色裁剪', async (t) => {
  const { taskTrace, exportTrace, searchTrace, summaryText } =
    await import('../../../src/modules/management/runs/trace.ts')
  const valid = {
    jobId: 'task',
    attemptId: 'round',
    state: 'receipt',
    agentId: 'clerk',
    version: 2,
    grantId: 'grant',
    grantRevision: 3,
    basisId: 'basis',
    submissionId: 'accepted',
    text: '不得导出原文',
    segments: [
      'attempt',
      'runtime',
      'model',
      'delivery',
      'knowledge',
      'mcp',
      'collaboration',
      'billing',
      'incident',
      'notice',
    ].map((kind) =>
      kind === 'attempt'
        ? { kind, status: 'included', items: [{ id: 'round', state: 'receipt', token: 'credential' }] }
        : { kind, status: 'restricted', items: [] },
    ),
  }
  let body: object = valid
  t.mock.method(globalThis, 'fetch', async () => Response.json(body))
  const detail = await taskTrace('task')
  assert.doesNotMatch(JSON.stringify(detail), /不得导出原文|credential/)
  for (const bad of [
    { jobId: 'other' },
    { segments: valid.segments.slice(1) },
    { segments: [...valid.segments, valid.segments[0]] },
    {
      segments: valid.segments.map((part) =>
        part.kind === 'billing' ? { ...part, items: [{ state: 'sent', id: 'other' }] } : part,
      ),
    },
  ]) {
    body = { ...valid, ...bad }
    await assert.rejects(taskTrace('task'), PlatformError)
  }
  body = { exportId: 'download', summary: valid }
  const download = await exportTrace({ jobId: 'task' })
  assert.deepEqual(download.summary, detail)
  const summary = summaryText(download)
  assert.match(summary, /导出编号 download/)
  assert.match(summary, /授权 grant · 第 3 版/)
  assert.match(summary, /费用 · 当前无查看权限/)
  assert.doesNotMatch(summary, /不得导出原文|credential/)
  await assert.rejects(exportTrace({ jobId: 'other' }), PlatformError)
  body = {
    items: [{ jobId: 'wrong', agentId: 'a', version: 2, state: 'receipt', updatedMs: 1 }],
    more: false,
  }
  await assert.rejects(searchTrace('job', 'task'), PlatformError)
})

test('企业提醒回执只接收原投递编号和合法状态，待核不显示已送达', async (t) => {
  const { externalReceipt } = await import('../../../src/modules/workbench/inbox/client.ts')
  let reply: object = { deliveryId: 'first', state: 'unknown' }
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  assert.equal((await externalReceipt('n')).state, 'unknown')
  for (const bad of [{ state: 'delivered' }, { state: 'invented' }, { state: 'missing', deliveredMs: 1 }]) {
    reply = { deliveryId: 'first', ...bad }
    await assert.rejects(externalReceipt('n'), PlatformError)
  }
})

test('首页待办按当事人职责合并并去重，缺少权限不读取岗位和业务详情', async (t) => {
  const { collectPending } = await import('../../../src/modules/workbench/inbox/pending.ts')
  const { principal } = await import('../../../src/utils/request/platform.ts')
  const before = principal.value
  t.after(() => {
    principal.value = before
  })
  principal.value = {
    tenant: 't',
    actor: 'member',
    space: 'store',
    identityEpoch: 1,
    node: false,
    permissions: [
      'staff.read',
      'enterprise.receipt',
      'jobs.read',
      'notices.tasks',
      'notices.list',
      'governance.inspect',
      'budget.requests',
      'budget.decide',
    ],
  }
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url)
    if (url.endsWith('/budget/requests')) {
      const pending = {
        ruleRevision: 3,
        currentRule: 1,
        state: 'pending',
        applicant: 'other',
        requestedMs: Date.now() - 100,
        revision: 1,
        purpose: 'run',
        amountE8: 5,
        expiresMs: Date.now() + 10000,
      }
      return Response.json({
        items: [
          { ...pending, exceptionId: 'allowed' },
          { ...pending, exceptionId: 'mine', applicant: 'member' },
          { ...pending, exceptionId: 'expired', expiresMs: 1 },
          { ...pending, exceptionId: 'settled', state: 'approved' },
          { ...pending, exceptionId: 'stale', currentRule: 0 },
        ],
      })
    }
    if (url.endsWith('/enterprise/todo'))
      return Response.json({ items: [{ jobId: 'j', tool: 'submit_outbound', state: 'confirm' }] })
    if (url.endsWith('/staff/todo'))
      return Response.json({ items: [{ staffId: 's', caseId: 'c', state: 'human' }] })
    if (url.endsWith('/notices/tasks'))
      return Response.json({
        more: false,
        items: ['j', 'k'].map((jobId) => ({
          jobId,
          agentId: 'test',
          version: 1,
          state: 'needs_input',
          updatedMs: 1,
        })),
      })
    if (url.endsWith('/notices/list'))
      return Response.json({
        items: [
          {
            noticeId: 'n',
            incidentId: 'i',
            latest: 'reviewed',
            revision: 1,
            createdMs: 1,
            expiresMs: Date.now() + 1000,
            seen: 0,
          },
        ],
      })
    assert.fail(url)
  })
  const rows = await collectPending()
  assert.match(rows.items.find((item) => item.path === 'governance/i')?.state ?? '', /已复核.*待决定/)
  assert.deepEqual(rows.items.map((item) => item.path).sort(), [
    'business/j',
    'chat/job/k',
    'governance/i',
    'quota/allowed',
    'staff/s/c',
  ])
  principal.value = { ...principal.value, space: null, permissions: ['jobs.read', 'notices.tasks'] }
  assert.deepEqual((await collectPending()).items.map((item) => item.path).sort(), [
    'chat/job/j',
    'chat/job/k',
  ])
  principal.value = { ...principal.value, permissions: [] }
  requests.length = 0
  assert.deepEqual((await collectPending()).items, [])
  assert.deepEqual(requests, [])
})

test('通知同毫秒按编号续查，乱序、重复和撤权时不组合旧页', async (t) => {
  const { listNotices } = await import('../../../src/modules/workbench/inbox/client.ts')
  const item = (noticeId: string, createdMs = 100) => ({
    noticeId,
    incidentId: 'i' + noticeId,
    revision: 1,
    createdMs,
    expiresMs: 500,
    seen: 0,
  })
  const hundred = Array.from({ length: 100 }, (_, index) => item('n' + (100 + index)))
  let next: unknown[] = [item('n200'), item('n1000', 99)]
  let revoked = false
  const calls: object[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const cursor = JSON.parse(String(init.body))
    calls.push(cursor)
    if (!cursor.after) return Response.json({ items: hundred })
    if (revoked) return Response.json({ code: 'FORBIDDEN' }, { status: 403 })
    return Response.json({ items: next })
  })
  assert.equal((await listNotices()).length, 102)
  assert.deepEqual(calls, [{}, { before: 100, after: 'n199' }])
  next = []
  assert.equal((await listNotices()).length, 100)
  for (const wrong of [
    [item('n198')],
    [item('n199')],
    [item('n300', 101)],
    [item('n201'), item('n200')],
    [item('n199', 80)],
  ]) {
    next = wrong
    await assert.rejects(listNotices(), { code: 'BAD_RESPONSE' })
  }
  revoked = true
  await assert.rejects(listNotices(), { code: 'FORBIDDEN' })
})

test('审计和账单翻页时传最后一项的时间和公开编号，不传原调用号', async (t) => {
  const { listAudit } = await import('../../../src/modules/management/logs/client.ts')
  const { listAlerts, listCharges, listBaselines, listRequests } =
    await import('../../../src/modules/management/usage/client.ts')
  const pages: object[] = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, input: RequestInit) => {
    pages.push(JSON.parse(String(input.body)))
    return Response.json({ items: [] })
  })
  await listAudit({ occurredMs: 1, traceId: 'trace' })
  await listAlerts({ createdAt: 2, alertId: 'alert' })
  const last = { reservedMs: 3, reference: 'charge', origin: 'private' }
  await listCharges(last)
  await listBaselines({ recordedMs: 4, baselineId: 'base' })
  await listRequests({ pendingOnly: true, before: 5, after: 'exception' })
  assert.deepEqual(pages, [
    { before: 1, after: 'trace' },
    { before: 2, after: 'alert' },
    { before: 3, after: 'charge' },
    { before: 4, after: 'base' },
    { pendingOnly: true, before: 5, after: 'exception' },
  ])
})

test('保全按登记时间和编号连续翻页，拒绝重复、倒退和空续页标记', async (t) => {
  const { recoveryStatus } = await import('../../../src/modules/management/recovery/client.ts')
  const pages: object[] = []
  const item = {
    holdId: 'b',
    category: 'attachments',
    objectId: 'same',
    reason: 'legal',
    revision: 1,
    createdMs: 5,
  }
  const first = { ...item, holdId: 'a', reason: 'dispute' }
  const valid = {
    policies: [],
    holds: [item],
    more: false,
    writerEpoch: 2,
    recoveryPoint: 7,
    ready: true,
    journal: true,
  }
  let reply: object = valid
  t.mock.method(globalThis, 'fetch', async (_url: unknown, input: RequestInit) => {
    pages.push(JSON.parse(String(input.body)))
    return Response.json(reply)
  })
  assert.deepEqual((await recoveryStatus(first)).holds, [item])
  assert.deepEqual(pages, [{ afterCreatedMs: 5, afterHoldId: 'a' }])
  for (const invalid of [{ holds: [item, item] }, { holds: [first] }, { holds: [], more: true }]) {
    reply = { ...valid, ...invalid }
    await assert.rejects(recoveryStatus(first), PlatformError)
  }
})

test('未知结果仅在用户主动重试同一内容时复用原请求号，明示拒绝后允许新提交', async () => {
  const scope = effectScope()
  try {
    const submit = scope.run(useSubmission)!
    const requests: string[] = []
    const write = async (body: object) => {
      requests.push((body as { requestId: string }).requestId)
      if (requests.length === 1) throw new TypeError('connection lost')
      if (requests.length === 2) throw new PlatformError(200, 'BAD_RESPONSE')
      if (requests.length === 3) throw new PlatformError(409, 'REVISION_CONFLICT')
      return { ok: true }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      await assert.rejects(submit(write, { item: 'first' }))
      assert.equal(requests.length, attempt + 1)
    }
    assert.equal(requests[0], requests[1])
    assert.equal(requests[0], requests[2])
    assert.deepEqual(await submit(write, { item: 'first' }), { ok: true })
    assert.notEqual(requests[2], requests[3])
  } finally {
    scope.stop()
  }
})

test('EA17 · 本人用量只传公开游标，代付调用不接收账单，实收为零和未结算分开', async (t) => {
  const { myUsage } = await import('../../../src/modules/management/usage/client.ts')
  const totals = { spentE8: 0, heldE8: 0, calls: 3, covered: 1 }
  const own = {
    reference: 'a'.repeat(64),
    purpose: 'model.chat',
    state: 'settled',
    reservedMs: 100,
    covered: false,
    ruleRevision: 2,
    priceRevision: 1,
    maximumE8: 2,
    actualE8: 0,
    revision: 1,
  }
  const covered = {
    reference: 'b'.repeat(64),
    purpose: 'model.chat',
    state: 'sent',
    reservedMs: 90,
    covered: true,
  }
  let reply: object = {
    totals: { ...totals, actor: 'hidden' },
    items: [{ ...own, origin: 'raw', payer: 'private' }, covered],
  }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/v1/budget/mine')
    assert.deepEqual(JSON.parse(String(init.body)), { before: 100, after: 'd'.repeat(64) })
    return Response.json(reply)
  })
  const cursor = { reservedMs: 100, reference: 'd'.repeat(64), actor: 'another' }
  assert.deepEqual(await myUsage(cursor), { totals, items: [own, covered] })
  for (const bad of [
    { ...covered, maximumE8: 98 },
    { ...covered, actualE8: 0 },
    { ...own, reservedMs: 101 },
    { ...own, actualE8: undefined },
    { ...own, reference: 'd'.repeat(64) },
    { ...own, revision: 0 },
  ]) {
    reply = { totals, items: [bad] }
    await assert.rejects(myUsage(cursor), { code: 'BAD_RESPONSE' })
  }
  reply = { totals: { ...totals, covered: 4 }, items: [] }
  await assert.rejects(myUsage(cursor), { code: 'BAD_RESPONSE' })
})

test('EA17 · 未知改额只按原号读回执，拒绝换文重发、串单和错误版本', async (t) => {
  const { quotaInfo, changeQuota, exceptionRule } =
    await import('../../../src/modules/management/usage/client.ts')
  const writes: string[] = []
  const fields = { expectedRevision: 4, limitE8: 12 }
  let step = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/exceptionRule')) return Response.json({ ruleRevision: 2, limitE8: 56 })
    if (url.endsWith('/quotaInfo'))
      return Response.json({ revision: 4, ruleRevision: 2, limitE8: 30, heldE8: 15 })
    writes.push(String(init.body))
    if (step++ === 0) {
      assert.equal(url, '/api/v1/budget/quota')
      throw new TypeError('dropped')
    }
    assert.equal(url, '/api/v1/budget/quotaReceipt')
    return Response.json({ revision: step === 2 ? 4 : 5, ruleRevision: 3, limitE8: step === 3 ? 1 : 12 })
  })
  assert.deepEqual(await quotaInfo(), { revision: 4, ruleRevision: 2, limitE8: 30 })
  assert.equal(await exceptionRule(), 2)
  const scope = effectScope()
  t.after(() => scope.stop())
  const handle = scope.run(() => useReceipt(changeQuota))
  assert.ok(handle)
  await assert.rejects(handle.execute(fields), TypeError)
  assert.ok(handle.pending.value?.requestId)
  await assert.rejects(handle.execute({ ...fields, limitE8: 22 }), /原操作号/)
  assert.equal(writes.length, 1)
  for (let i = 0; i < 2; i++) await assert.rejects(handle.execute(), { code: 'BAD_RESPONSE' })
  assert.deepEqual(await handle.execute(), { revision: 5, ruleRevision: 3, limitE8: 12 })
  assert.equal(handle.pending.value, undefined)
  assert.equal(new Set(writes).size, 1)
})

test('EA17 · 系统日志只收脱敏字段，拒绝跨单导出、异常类别和倒退游标', async (t) => {
  const { exportLogs, systemLogs } = await import('../../../src/modules/management/logs/client.ts')
  const entry = { traceId: 'c'.repeat(64), category: 'log.gap', state: 'open', occurredMs: 66 }
  const cursor = { ...entry, traceId: 'b'.repeat(64) }
  let items: object[] = [{ ...entry, source: 'raw', actor: 'hidden' }]
  const command = { requestId: 'first', traceIds: [entry.traceId] }
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    paths.push(url)
    assert.deepEqual(
      JSON.parse(String(init.body)),
      url.endsWith('/read') ? { before: 66, after: cursor.traceId } : command,
    )
    return Response.json({ items, exportId: 'export-1', content: 'private' })
  })
  assert.deepEqual(await systemLogs(cursor), [entry])
  for (const lookup of [false, true])
    assert.deepEqual(await exportLogs(command, command.requestId, lookup), {
      exportId: 'export-1',
      items: [entry],
    })
  assert.deepEqual(paths, ['/api/v1/log/read', '/api/v1/log/export', '/api/v1/log/exportReceipt'])
  for (const bad of [
    [cursor],
    [entry, entry],
    [{ ...entry, category: 'raw' }],
    [{ ...entry, state: 'other' }],
  ]) {
    items = bad
    await assert.rejects(systemLogs(cursor), { code: 'BAD_RESPONSE' })
    await assert.rejects(exportLogs(command, command.requestId, false), { code: 'BAD_RESPONSE' })
  }
})

test('预览阻断错计跳过原因、重复对象和不合法的清理范围', async (t) => {
  const { previewCleanup } = await import('../../../src/modules/management/recovery/client.ts')
  const valid = {
    previewId: 'pre',
    digest: 'f'.repeat(64),
    eligible: 1,
    skipped: 1,
    expiresAt: 1,
    reasons: { evidence: 1 },
    candidates: [{ objectId: 'unused' }],
  }
  let reply: object = valid
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  assert.deepEqual(await previewCleanup({}), valid)
  for (const invalid of [
    { eligible: -1 },
    { skipped: 0 },
    { digest: '' },
    { candidates: [{}, {}] },
    { eligible: 2, candidates: [...valid.candidates, ...valid.candidates] },
    { eligible: 0 },
  ]) {
    reply = { ...valid, ...invalid }
    await assert.rejects(previewCleanup({}), PlatformError)
  }
})

test('版本复测保持未核实和偏差状态，单条试题不得推荐推广', async (t) => {
  const { feedbackHistory, retestTargets } = await import('../../../src/modules/management/quality/client.ts')
  const run = {
    version: 1,
    state: 'pending',
    modelId: 'basic',
    modelVersion: 1,
    environmentId: 'stock',
    environmentRevision: 2,
    createdMs: 19,
  }
  const valid = {
    caseId: 'issue',
    state: 'sample_created',
    originalVersion: 1,
    score: 19,
    decision: 'confirmed',
    promotable: false,
    revision: 5,
    attemptId: 'attempt',
    basisId: 'basis',
    rule: 'receipt-v1',
    question: '题目',
    expected: '判定',
    runs: [
      { ...run, targetJobId: 'original' },
      { ...run, version: 2, state: 'deviation' },
    ],
  }
  let reply: object = valid
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  const history = await feedbackHistory('issue')
  assert.deepEqual(history, valid)
  assert.deepEqual(
    retestTargets(
      [
        { jobId: 'later', version: 1 },
        { jobId: 'other', version: 2 },
        { jobId: 'fresh', version: 3 },
      ],
      history.runs,
    ),
    [
      { jobId: 'original', version: 1, pending: true },
      { jobId: 'fresh', version: 3, pending: false },
    ],
  )
  assert.deepEqual(retestTargets([], history.runs), [{ jobId: 'original', version: 1, pending: true }])
  for (const invalid of [
    { caseId: 'other' },
    { promotable: true },
    { score: 101 },
    { runs: [run] },
    { runs: [{ ...run, targetJobId: 'wrong/job' }] },
    { runs: [{ ...run, targetJobId: 'no-longer-pending', state: 'matched' }] },
    { runs: [valid.runs[0], valid.runs[0]] },
    { runs: [{ ...run, state: 'verified' }] },
    { expected: undefined },
  ]) {
    reply = { ...valid, ...invalid }
    await assert.rejects(feedbackHistory('issue'), PlatformError)
  }
})

test('明细核验为每份附件分别列出工作表，拒绝重名和无法显示的工作表', async (t) => {
  const { listBatches } = await import('../../../src/modules/management/verification/client.ts')
  const file = { fileId: 'file', name: '两店.xlsx', tables: ['北店', '南店'] }
  const valid = { tables: ['Sheet1'], files: [file], items: [] }
  let reply: object = valid
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  assert.deepEqual(await listBatches('job'), valid)
  for (const tables of [['南店', '南店'], [''], [null], ['北\n店'], [' 南店'], undefined]) {
    reply = { ...valid, files: [{ ...file, tables }] }
    await assert.rejects(listBatches('job'), PlatformError)
  }
})

test('原表预览限定本次任务、附件、工作表与前三行，不接受其他范围的数据', async (t) => {
  const { previewSource } = await import('../../../src/modules/management/verification/client.ts')
  const selected = { jobId: 'job', attemptId: 'first', fileId: 'xlsx', table: '南店' }
  const sample = { sourceRow: 3, cells: ['A', '待核'] }
  const valid = { ...selected, totalRows: 1, skippedColumns: 0, columns: ['编号', '状态'], samples: [sample] }
  let reply: object = valid
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  assert.deepEqual(await previewSource(selected), valid)
  for (const invalid of [
    { jobId: 'other' },
    { attemptId: 'second' },
    { fileId: 'csv' },
    { table: '北店' },
    { skippedColumns: -1 },
    { totalRows: 0 },
    { columns: ['编号', '编号'] },
    { samples: [{ ...sample, sourceRow: 1 }] },
    { samples: [{ ...sample, cells: ['A', '待核', '越界字段'] }] },
    { samples: [{ ...sample, cells: ['A', '字'.repeat(81)] }] },
    { totalRows: 4, samples: [sample, sample, sample, sample] },
  ]) {
    reply = { ...valid, ...invalid }
    await assert.rejects(previewSource(selected), PlatformError)
  }
})

test('明细核验拒绝跨批次结果、错计进度和未完整覆盖的通过标志', async (t) => {
  const { batchProgress } = await import('../../../src/modules/management/verification/client.ts')
  const valid = {
    batchId: 'batch',
    revision: 1,
    table: '南店',
    firstRow: 1,
    lastRow: 1,
    processed: 1,
    totalRows: 1,
    complete: true,
    remaining: 0,
    passed: true,
    extraAnswerRows: 0,
    counts: { confirmed: 1 },
    items: [{ dataRow: 1, sourceRow: 2, revision: 1, state: 'confirmed', reason: 'matched' }],
  }
  let reply: object = valid
  t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  assert.equal((await batchProgress('batch')).passed, true)
  reply = { ...valid, extraAnswerRows: 1, passed: false }
  assert.equal((await batchProgress('batch')).extraAnswerRows, 1)
  reply = { ...valid, extraAnswerRows: undefined, totalRows: 2, passed: false }
  assert.equal((await batchProgress('batch')).passed, false)
  for (const invalid of [
    { batchId: 'other' },
    { extraAnswerRows: 1 },
    { extraAnswerRows: -1 },
    { extraAnswerRows: undefined },
    { totalRows: 2 },
    { remaining: 1 },
    { counts: { confirmed: 1, deviation: 1 } },
    { counts: { confirmed: -1 } },
    { processed: 0 },
    { items: [{ ...valid.items[0], state: 'deviation' }] },
    { firstRow: 0 },
    { lastRow: 2 },
    { table: undefined },
    { firstRow: 2, lastRow: 2, totalRows: 2, passed: false },
    {
      firstRow: 1,
      lastRow: 2,
      totalRows: 2,
      passed: false,
      complete: false,
      remaining: 1,
      pending: { first: 1, last: 1 },
    },
  ]) {
    reply = { ...valid, ...invalid }
    await assert.rejects(batchProgress('batch'), PlatformError)
  }
})
