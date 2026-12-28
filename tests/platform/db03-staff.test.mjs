import { stockBinding } from './db03-tool-samples.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentId, allow, baseConfig, journey, readyRelease, route } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'
import { key } from './fixture.mjs'
import { setTimeout as wait } from 'node:timers/promises'

const api = '/api/v1/staff/'
async function team(t, inventory = false, collaboration = false) {
  let stack
  const { f, provider } = await journey(t, {
    capabilities: [
      'jobs',
      'staff',
      ...(inventory ? ['enterprise'] : []),
      ...(collaboration ? ['collaboration'] : []),
    ],
    async setup(f) {
      const tenant = f.config.tenants[0]
      tenant.staffPrincipals = [
        { staffId: 'counter', principal: 'pos01', spaceId: 'sales' },
        { staffId: 'other', principal: 'pos02', spaceId: 'sales' },
      ]
      tenant.staffEventSources = [{ source: 'W', actor: 'reviewer', spaceId: 'sales' }]
      allow(f, 'admin', 'staff', 'admin read supervise assign memory plan trigger')
      allow(f, 'reader', 'staff', 'read supervise assign memory plan trigger event')
      allow(f, 'reviewer', 'staff', 'read event')
      if (collaboration) allow(f, 'admin', 'agents.collab', 'read list')
      if (inventory) {
        allow(f, 'reader', 'agents', 'decide')
        tenant.staffInventory = [
          {
            id: 'count',
            spaceId: 'sales',
            staffId: 'counter',
            actor: 'pos01',
            mode: 'position',
            sku: 'MILK-01',
          },
          {
            id: 'assisted',
            spaceId: 'sales',
            staffId: 'counter',
            actor: 'admin',
            mode: 'delegated',
            sku: 'MILK-01',
          },
        ]
        stack = await prepareInventory(t, f, tenant.staffInventory, inventory.positions)
      }
    },
  })
  const target = await readyRelease(f, {
    purpose: 'staff',
    ...(inventory
      ? { config: { ...baseConfig, tools: ['stock_lookup'].map(stockBinding) }, fields: ['text', 'tools'] }
      : {}),
  })
  const command = (action, body, user = 'admin') => f.ok(api + action, body, user)
  const rejected = (status, code, action, body, user = 'admin') =>
    f.reject(status, code, api + action, body, user)
  const add = {
    staffId: 'counter',
    title: '库存核验员',
    supervisor: 'admin',
    requestId: 'create',
    expectedRevision: 0,
  }
  const options = await command('options', {})
  assert.deepEqual(options.staffIds, ['counter', 'other'])
  assert.deepEqual(options.supervisors, ['admin', 'reader'])
  assert.equal(options.releases.find((x) => x.basisId === target.basisId).version, target.version)
  assert.deepEqual((await command('options', {}, 'reader')).supervisors, [])
  const staff = await command('create', add)
  const bind = {
    staffId: 'counter',
    mode: 'position',
    agentId,
    version: target.version,
    basisId: target.basisId,
    expiresMs: Date.now() + 3600000,
    expectedRevision: staff.revision,
    requestId: 'bind',
  }
  const assignment = await command('assignments/bind', bind)
  const open = {
    staffId: 'counter',
    assignmentId: assignment.assignmentId,
    text: '复核门店库存',
    expectedRevision: 0,
    requestId: 'trial',
  }
  const trial = await command('cases/open', open)
  const proof = {
    staffId: 'counter',
    caseId: trial.caseId,
    jobId: trial.jobId,
    expectedRevision: trial.revision,
    evidence: '已与仓储交付清单逐项比对',
    requestId: 'verify',
  }
  const hire = {
    staffId: 'counter',
    caseId: trial.caseId,
    expectedRevision: assignment.revision,
    requestId: 'activate',
  }
  const activate = async () => {
    assert.equal((await runNode(f, 'node', trial.jobId)).state, 'done')
    assert.equal((await command('cases/verify', proof)).state, 'closed')
    return command('hire', hire)
  }
  return {
    f,
    provider,
    stack,
    command,
    rejected,
    add,
    bind,
    assignment,
    open,
    trial,
    proof,
    hire,
    activate,
    target,
  }
}

test('T14/T31 岗位人工基准独立追加，按原事项合并补件实际费用，未完结不推算节省', async (t) => {
  const { f, command, rejected, activate, trial, open, proof } = await team(t)
  await activate()
  const role = { staffId: 'counter' }
  const history = () => command('costs/history', role)
  const now = Date.now()
  const basis = {
    ...role,
    expectedRevision: 0,
    requestId: 'bench-v1',
    sampleFrom: now - 86400000,
    sampleTo: now - 1000,
    samples: 45,
    durationMs: 900000,
    proof: '工时抽样报告内审 01',
  }
  assert.deepEqual((await history()).items, [])
  await rejected(403, 'FORBIDDEN', 'costs/record', basis, 'reader')
  await rejected(400, 'INVALID_REQUEST', 'costs/record', { ...basis, sampleFrom: basis.sampleTo })
  await rejected(400, 'INVALID_REQUEST', 'costs/record', { ...basis, samples: 0 })
  await rejected(400, 'INVALID_REQUEST', 'costs/record', { ...basis, sampleTo: now + 3600000 })
  const first = await command('costs/record', basis)
  assert.equal(first.version, 1)
  assert.deepEqual(await command('costs/record', basis), first)
  await rejected(409, 'REVISION_CONFLICT', 'costs/record', { ...basis, requestId: 'other-window' })
  const cost = (caseId) => command('costs/report', { caseId })
  const trialCost = await cost(trial.caseId)
  assert.equal(trialCost.stage, 'trial')
  assert.ok(!('estimatedSavingMs' in trialCost))
  const spent = () =>
    f.sql((db) => db.prepare("SELECT spent_e8 FROM m_budget_ledger WHERE tenant_id='north'").get().spent_e8)
  const before = spent()
  const item = await command('cases/open', { ...open, requestId: 'normal' })
  const started = await cost(item.caseId)
  assert.equal(started.stage, 'open')
  assert.ok(!('estimatedSavingMs' in started))
  await rejected(403, 'FORBIDDEN', 'costs/report', { caseId: item.caseId }, 'reader')
  assert.equal((await runNode(f, 'node', item.jobId)).state, 'done')
  const retry = await command('cases/supply', {
    caseId: item.caseId,
    text: '再核第二张盘点单',
    expectedRevision: item.revision,
    requestId: 'extra',
  })
  assert.equal((await runNode(f, 'node', retry.jobId)).state, 'done')
  await command('costs/record', {
    ...basis,
    requestId: 'bench-v2',
    expectedRevision: 1,
    durationMs: 800000,
    proof: '复核报告 02',
  })
  const verify = {
    ...proof,
    caseId: item.caseId,
    jobId: retry.jobId,
    expectedRevision: retry.revision,
    requestId: 'verified',
    reviewMs: 180000,
  }
  await rejected(400, 'INVALID_REQUEST', 'cases/verify', { ...verify, reviewMs: -1 })
  await command('cases/verify', verify)
  const report = await cost(item.caseId)
  assert.equal(report.rounds, 2)
  assert.ok(report.amountE8 > 0)
  assert.equal(report.amountE8, spent() - before)
  assert.equal(report.mainE8, report.amountE8)
  assert.equal(report.baselineVersion, 1)
  assert.equal(report.estimatedSavingMs, 720000)
  assert.equal(report.stage, 'measured')
  assert.doesNotMatch(JSON.stringify(report), /工时抽样报告|库存已核对|盘点单|已与仓储/)
  await f.start()
  assert.deepEqual(
    (await history()).items.map((x) => [x.version, x.proof]),
    [
      [2, '复核报告 02'],
      [1, basis.proof],
    ],
  )
  assert.deepEqual(await command('costs/record', basis), first)
  assert.deepEqual(await cost(item.caseId), report)
  const call = f.sql((db) =>
    db
      .prepare(
        `SELECT m.origin_key AS origin,r.revision AS expectedRevision,r.amount_e8+1 AS actualE8
    FROM m_job_attempt a JOIN m_metered_call m ON m.tenant_id=a.tenant_id AND m.origin_key='job-'||a.attempt_id
    JOIN m_usage_report r USING(tenant_id,origin_key) WHERE a.tenant_id='north' AND a.job_id=?`,
      )
      .get(item.jobId),
  )
  await f.ok('/api/v1/budget/correct', { requestId: 'fix', items: [{ ...call, receipt: 'statement-01' }] })
  assert.equal((await cost(item.caseId)).amountE8, report.amountE8 + 1)
  const unmeasured = await command('cases/open', { ...open, requestId: 'no-duration' })
  assert.equal((await runNode(f, 'node', unmeasured.jobId)).state, 'done')
  await command('cases/verify', {
    ...proof,
    caseId: unmeasured.caseId,
    jobId: unmeasured.jobId,
    expectedRevision: unmeasured.revision,
    requestId: 'missing',
  })
  const missing = await cost(unmeasured.caseId)
  assert.equal(missing.stage, 'missing_duration')
  assert.ok(!('estimatedSavingMs' in missing))
  const admin = f.config.tenants[0].members.find((m) => m.actor === 'admin')
  admin.permissions = admin.permissions.filter((p) => p !== 'staff.supervise')
  await f.start()
  await rejected(403, 'FORBIDDEN', 'costs/report', { caseId: item.caseId })
  await rejected(403, 'FORBIDDEN', 'costs/history', role)
  await rejected(403, 'FORBIDDEN', 'costs/record', basis)
})

test('T14/T31 岗位跨助手协作逐笔核算，关单后新建的人工基准不追溯旧事项', async (t) => {
  const { f, command, activate, open, bind, provider, proof } = await team(t, false, true)
  const active = await activate()
  const fields = ['text', 'delegate']
  const child = await readyRelease(f, {
    agentId: 'verify',
    purpose: 'delegate',
    draftId: 'child',
    key: 'child',
    fields,
  })
  const parent = await readyRelease(f, {
    purpose: 'staff',
    fields,
    draftId: 'pair',
    key: 'pair',
    config: {
      ...baseConfig,
      collaborators: [{ agentId: 'verify', version: child.version, basisId: child.basisId, required: true }],
    },
  })
  const role = await command('assignments/bind', {
    ...bind,
    version: parent.version,
    basisId: parent.basisId,
    expectedRevision: active.revision,
    requestId: 'pair',
  })
  const spent = async () => (await f.ok('/api/v1/budget/balance')).spentE8
  const before = await spent()
  const matter = await command('cases/open', { ...open, assignmentId: role.assignmentId, requestId: 'pair' })
  provider.state.response = '通过'
  assert.equal((await runNode(f, 'node', matter.jobId)).state, 'done')
  await command('cases/verify', {
    ...proof,
    caseId: matter.caseId,
    jobId: matter.jobId,
    expectedRevision: matter.revision,
    reviewMs: 60000,
    requestId: 'reviewed',
  })
  await command('costs/record', {
    staffId: open.staffId,
    expectedRevision: 0,
    requestId: 'after-close',
    sampleFrom: 1,
    sampleTo: Date.now() - 1000,
    samples: 5,
    durationMs: 180000,
    proof: '补录核算',
  })
  const report = await command('costs/report', { caseId: matter.caseId })
  assert.ok(report.mainE8 > 0 && report.collaborationE8 > 0)
  assert.equal(report.amountE8, (await spent()) - before)
  const calls = f.sql((db) =>
    db
      .prepare(
        `SELECT scoped_agent,scoped_root,scoped_staff,amount_e8
          FROM m_metered_call c JOIN m_settlement s USING(tenant_id,origin_key)
          JOIN m_usage_report r ON r.tenant_id=c.tenant_id AND r.origin_key=c.origin_key AND r.revision=s.report_rev
          WHERE c.tenant_id='north' AND scoped_job=?`,
      )
      .all(matter.jobId),
  )
  assert.deepEqual(new Set(calls.map((row) => row.scoped_agent)), new Set([agentId, 'verify']))
  assert.deepEqual(new Set(calls.map((row) => row.scoped_staff)), new Set([open.staffId]))
  assert.equal(
    calls.reduce((n, row) => n + row.amount_e8, 0),
    report.amountE8,
  )
  assert.deepEqual(new Set(calls.map((row) => row.scoped_root)), new Set([agentId]))
  assert.equal(report.stage, 'no_baseline')
  assert.ok(!('estimatedSavingMs' in report))
})

test('T14/T31 岗位供应商失联保留原笔待核，不计未结算费用也不估算人工节省', async (t) => {
  const { f, command, open, activate, provider } = await team(t)
  await activate()
  await command('costs/record', {
    staffId: open.staffId,
    expectedRevision: 0,
    requestId: 'bench',
    sampleFrom: 1,
    sampleTo: Date.now() - 1000,
    samples: 10,
    durationMs: 600000,
    proof: '工时核验凭据',
  })
  const balance = () => f.ok('/api/v1/budget/balance')
  const previous = await balance()
  const task = await command('cases/open', { ...open, requestId: 'unverified' })
  provider.state.response = null
  await assert.rejects(runNode(f, 'node', task.jobId), /运行操作未确认 generate \(HTTP [45]\d\d\)/)
  const report = await command('costs/report', { caseId: task.caseId })
  const current = await balance()
  assert.ok(current.heldE8 > previous.heldE8)
  assert.equal(report.pending, 1)
  assert.equal(report.amountE8, current.spentE8 - previous.spentE8)
  assert.ok(!('estimatedSavingMs' in report))
  await f.start()
  assert.deepEqual(await command('costs/report', { caseId: task.caseId }), report)
})

test(
  'T30 岗位依北京时间到期，服务重开和两次人工唤醒只受理一次，届满委托不发件',
  { timeout: 210_000 },
  async (t) => {
    const { f, command, rejected, activate, assignment, bind } = await team(t)
    const active = await activate()
    const slot = Math.ceil((Date.now() + 12_000) / 60_000) * 60_000
    const time = new Date(slot + 8 * 3_600_000).toISOString().slice(11, 16)
    const plan = {
      staffId: 'counter',
      assignmentId: assignment.assignmentId,
      planId: 'opening',
      kind: 'daily',
      time,
      hours: 2,
      catchup: true,
      text: '开店前核对',
      expectedRevision: 0,
      requestId: 'morning',
    }
    const clock = await command('plans/save', plan)
    assert.equal(clock.nextDue, slot)
    const noCatchup = { ...plan, planId: 'skip', catchup: false, requestId: 'no-catchup' }
    const skipped = await command('plans/save', noCatchup)
    assert.equal(skipped.nextDue, slot)
    await rejected(409, 'NOT_DUE', 'plans/triggerOnce', { planId: plan.planId, requestId: 'early' })
    const personal = await command(
      'assignments/bind',
      {
        ...bind,
        mode: 'delegated',
        expiresMs: slot - 500,
        expectedRevision: active.revision,
        requestId: 'temporary',
      },
      'reader',
    )
    await command(
      'plans/save',
      {
        ...plan,
        assignmentId: personal.assignmentId,
        planId: 'private',
        requestId: 'reader',
      },
      'reader',
    )
    const original = f.env.TEST_NORTH_ADMIN
    await f.stop()
    f.env.TEST_NORTH_ADMIN = key()
    await wait(Math.max(0, slot + 60_100 - Date.now()))
    await f.start()
    assert.equal((await f.call(api + 'list', {}, original)).status, 401)
    const receipts = () =>
      f.sql((db) =>
        db.prepare('SELECT plan_id,due_ms,case_id,job_id FROM m_trigger_receipt ORDER BY plan_id').all(),
      )
    // Both backends check the durable cursor every 30 s. Observe the actual receipt
    // before sending either manual request, so they cannot create a false pass.
    const end = Date.now() + 45_000
    const skippedAt = () =>
      f.sql(
        (db) =>
          db
            .prepare(
              "SELECT last_slot FROM m_staff_trigger WHERE plan_id=? AND last_decision='skipped' AND superseded_ms IS NULL",
            )
            .get(noCatchup.planId)?.last_slot,
      )
    while ((receipts().length === 0 || skippedAt() !== slot) && Date.now() < end) await wait(500)
    assert.equal(skippedAt(), slot)
    const rows = receipts()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].plan_id, plan.planId)
    assert.equal(rows[0].due_ms, slot)
    const controlled = (await command('list', {})).items[0].plans
    assert.equal(controlled.find((p) => p.planId === plan.planId).lastDecision, 'caught_up')
    const omit = (requestId) => command('plans/triggerOnce', { planId: noCatchup.planId, requestId })
    const originalSkip = await omit('missed')
    assert.equal(originalSkip.state, 'skipped')
    assert.equal(originalSkip.slot, slot)
    await command('plans/save', {
      ...noCatchup,
      requestId: 'changed',
      expectedRevision: skipped.revision,
      catchup: true,
    })
    assert.deepEqual(await omit('replay-skipped'), originalSkip)
    const trigger = (requestId) => command('plans/triggerOnce', { planId: plan.planId, requestId })
    const duplicates = await Promise.all([trigger('replay1'), trigger('replay2')])
    assert.ok(
      duplicates.every((x) => x.duplicate && x.caseId === rows[0].case_id && x.jobId === rows[0].job_id),
    )
    assert.equal((await runNode(f, 'node', rows[0].job_id)).state, 'done')
    assert.equal((await command('list', {}, 'reader')).items[0].plans[0].enabled, false)
    await f.start()
    assert.deepEqual(receipts(), rows)
    assert.deepEqual(await omit('skipped-restarted'), originalSkip)
    const history = (await command('list', {})).items[0].plans.find((p) => p.planId === noCatchup.planId)
    assert.equal(history.skippedCount, 1)
    assert.equal(history.lastSkippedMs, slot)
    const missed = f.sql((db) => db.prepare('SELECT * FROM m_staff_skipped_slot').all())
    assert.equal(missed.length, 1)
    assert.equal(missed[0].reason, 'catchup_disabled')
    assert.equal(missed[0].plan_revision, skipped.revision)
  },
)

test('T14 撤回派工后原岗位事项转交人工，原始材料不可读，原主管能按号核对结案', async (t) => {
  const { command, rejected, activate, assignment, open } = await team(t)
  const active = await activate()
  const task = await command('cases/open', { ...open, requestId: 'daily' })
  await command('assignments/revoke', {
    assignmentId: assignment.assignmentId,
    expectedRevision: active.revision,
    requestId: 'withdraw',
  })
  const read = { caseId: task.caseId }
  const manual = await command('cases/read', read)
  assert.equal(manual.state, 'human')
  assert.equal(manual.answer, undefined)
  assert.equal(manual.jobId, task.jobId)
  const close = {
    ...read,
    expectedRevision: manual.revision,
    evidence: '原申请未经发件，人工核对完毕',
    requestId: 'manual',
  }
  await rejected(403, 'FORBIDDEN', 'cases/close', close, 'reader')
  assert.equal((await command('cases/close', close)).state, 'closed')
})

test('T14 已发布的协作助手仍不能作为试岗派工，拒绝时不新建任务', async (t) => {
  const { f } = await journey(t, {
    capabilities: ['jobs', 'staff', 'collaboration'],
    setup(f) {
      f.config.tenants[0].staffPrincipals = [{ staffId: 'counter', principal: 'pos01', spaceId: 'sales' }]
      allow(f, 'admin', 'staff', 'admin read supervise assign')
      allow(f, 'admin', 'agents.collab', 'read list')
    },
  })
  const fields = ['text', 'delegate']
  const child = await readyRelease(f, {
    agentId: 'verify',
    purpose: 'delegate',
    draftId: 'child',
    key: 'child',
    fields,
  })
  const config = {
    ...baseConfig,
    collaborators: [{ agentId: 'verify', version: child.version, basisId: child.basisId, required: true }],
  }
  const parent = await readyRelease(f, { purpose: 'staff', fields, config })
  const added = await f.ok(api + 'create', {
    staffId: 'counter',
    title: '库存核验员',
    supervisor: 'admin',
    requestId: 'add',
    expectedRevision: 0,
  })
  await f.reject(403, 'FORBIDDEN', api + 'assignments/bind', {
    staffId: 'counter',
    mode: 'position',
    agentId,
    version: parent.version,
    basisId: parent.basisId,
    expiresMs: Date.now() + 3600_000,
    expectedRevision: added.revision,
    requestId: 'bind',
  })
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) n FROM m_staff_assignment').get().n),
    0,
  )
  assert.equal(
    f.sql((db) => db.prepare("SELECT count(*) n FROM m_job WHERE channel='staff'").get().n),
    0,
  )
})

test('T14 试岗需本岗主管核验真实交付，补件另起任务且沿原事项追踪', async (t) => {
  const { f, command, rejected, add, bind, assignment, open, trial, proof, hire, activate } = await team(t)
  assert.equal(trial.state, 'working')
  assert.deepEqual(await command('cases/open', open), trial)
  await rejected(409, 'SUBMISSION_CONFLICT', 'cases/open', { ...open, text: '另一个问题' })
  await rejected(403, 'FORBIDDEN', 'create', { ...add, staffId: 'unregistered', requestId: 'bad' })
  await rejected(409, 'REVISION_CONFLICT', 'hire', hire)
  await rejected(409, 'REVISION_CONFLICT', 'cases/verify', proof)
  await rejected(403, 'FORBIDDEN', 'cases/verify', proof, 'reader')
  await rejected(403, 'FORBIDDEN', 'assignments/bind', {
    ...bind,
    mode: 'delegated',
    requestId: 'early',
    expectedRevision: assignment.revision,
  })
  await rejected(403, 'FORBIDDEN', 'plans/save', {
    staffId: 'counter',
    planId: 'daily',
    assignmentId: assignment.assignmentId,
    kind: 'daily',
    time: '09:00',
    hours: 8,
    text: '盘点',
    expectedRevision: 0,
    requestId: 'early',
  })
  await f.reject(404, 'NOT_VISIBLE', '/api/v1/jobs/read', { jobId: trial.jobId })
  assert.equal((await activate()).state, 'active')
  const task = await command('cases/open', { ...open, requestId: 'normal' })
  assert.equal((await runNode(f, 'node2', task.jobId)).state, 'done')
  assert.equal(
    (await command('list', {})).items[0].cases.find((c) => c.caseId === task.caseId).state,
    'review',
  )
  const pending = (await command('todo', {})).items
  assert.equal(pending.length, 1)
  assert.equal(pending[0].caseId, task.caseId)
  assert.equal(pending[0].state, 'review')
  assert.ok(!('answer' in pending[0] || 'jobId' in pending[0]))
  assert.deepEqual((await command('todo', {}, 'reader')).items, [])
  await f.start()
  assert.deepEqual((await command('todo', {})).items, pending)
  await rejected(409, 'REVISION_CONFLICT', 'cases/verify', {
    ...proof,
    requestId: 'wrong',
    caseId: task.caseId,
  })
  const supplement = await command('cases/supply', {
    caseId: task.caseId,
    text: '仅核对今日盘点',
    expectedRevision: task.revision,
    requestId: 'supplement',
  })
  assert.notEqual(supplement.jobId, task.jobId)
  assert.equal((await runNode(f, 'node', supplement.jobId)).state, 'done')
  const item = await command('cases/read', { caseId: task.caseId })
  assert.deepEqual(
    item.rounds.map((r) => r.jobId),
    [task.jobId, supplement.jobId],
  )
  assert.equal(item.state, 'review')
  assert.ok(item.answerDigest)
  assert.equal(item.answer, '库存已核对')
  assert.deepEqual(
    (await command('todo', {})).items.map((c) => c.caseId),
    [task.caseId],
  )
  await f.start()
  assert.equal(
    (
      await command('cases/verify', {
        ...proof,
        jobId: supplement.jobId,
        caseId: task.caseId,
        expectedRevision: supplement.revision,
        requestId: 'normal-verified',
      })
    ).state,
    'closed',
  )
  assert.equal(
    (await command('cases/read', { caseId: task.caseId })).actions.find((a) => a.action === 'verify')
      .evidence,
    proof.evidence,
  )
  assert.equal(
    f.sql((db) => db.prepare("SELECT count(*) n FROM m_job WHERE actor='pos01' AND channel='staff'").get().n),
    3,
  )
  const supervisor = f.config.tenants[0].members.find((member) => member.actor === 'admin')
  assert.deepEqual((await command('todo', {})).items, [])
  supervisor.permissions = supervisor.permissions.filter((p) => p !== 'staff.supervise')
  await f.start()
  await rejected(403, 'FORBIDDEN', 'cases/read', { caseId: task.caseId })
  assert.deepEqual((await command('list', {})).items[0].cases, [])
})

test('T14 修改或删除人工记忆，仅将实际使用旧版的未结事项转人工，旧轮不再发件', async (t) => {
  const { f, command, rejected, activate, open, provider } = await team(t)
  await activate()
  const note = {
    staffId: 'counter',
    memoryId: 'shelf',
    scope: 'staff',
    text: '先查左侧货架',
    pinned: true,
    evidence: '主管核对',
    expectedRevision: 0,
    requestId: 'remember',
  }
  await command('memories/save', note)
  const earlier = await command('cases/open', { ...open, useMemory: true, requestId: 'earlier' })
  assert.equal((await runNode(f, 'node', earlier.jobId)).state, 'done')
  assert.match(provider.calls.at(-1).request.messages[0].content, /先查左侧货架/)
  const unrelated = await command('cases/open', { ...open, useMemory: false, requestId: 'separate' })
  await command('memories/save', { ...note, text: '先查右侧货架', expectedRevision: 1, requestId: 'amend' })
  const review = await command('cases/read', { caseId: earlier.caseId })
  assert.equal(review.state, 'human')
  assert.equal(review.answer, undefined)
  assert.equal((await command('cases/read', { caseId: unrelated.caseId })).state, 'working')
  await rejected(409, 'REVISION_CONFLICT', 'cases/close', {
    caseId: earlier.caseId,
    expectedRevision: earlier.revision,
    requestId: 'stale',
    evidence: '旧版',
  })
  const queued = await command('cases/open', { ...open, useMemory: true, requestId: 'queued' })
  const baseline = provider.calls.length
  await command('memories/delete', {
    staffId: note.staffId,
    memoryId: note.memoryId,
    evidence: '货架已撤',
    expectedRevision: 2,
    requestId: 'remove',
  })
  assert.equal((await command('cases/read', { caseId: queued.caseId })).state, 'human')
  await assert.rejects(runNode(f, 'node', queued.jobId), /executor failed/)
  assert.equal(provider.calls.length, baseline)
  assert.equal((await runNode(f, 'node', unrelated.jobId)).state, 'done')
  assert.doesNotMatch(provider.calls.at(-1).request.messages[0].content, /货架/)
})

test('T14 只转岗位责任，接任者无私人记忆与旧派工，停用不重发', async (t) => {
  const { f, command, rejected, activate, open, provider, bind } = await team(t)
  const hired = await activate()
  const staff = await command('assignments/bind', {
    ...bind,
    mode: 'delegated',
    requestId: 'private',
    expectedRevision: hired.revision,
  })
  const save = {
    staffId: 'counter',
    memoryId: 'history',
    scope: 'personal',
    text: '不进入岗位历史',
    pinned: true,
    evidence: '本人复核',
    requestId: 'personal',
    expectedRevision: 0,
  }
  await command('memories/save', save)
  await command('memories/save', {
    ...save,
    memoryId: 'shared',
    scope: 'staff',
    text: '优先复核冷藏货架',
    requestId: 'role',
  })
  const event = {
    staffId: 'counter',
    planId: 'duty',
    assignmentId: open.assignmentId,
    kind: 'event',
    source: 'W',
    text: '原派工核对货架',
    hours: 8,
    requestId: 'duty-plan',
    expectedRevision: 0,
  }
  await command('plans/save', event)
  await command('plans/save', {
    ...event,
    planId: 'private',
    assignmentId: staff.assignmentId,
    requestId: 'personal-plan',
  })
  const read = { staffId: 'counter', scope: 'personal' }
  await rejected(403, 'FORBIDDEN', 'memories/list', read, 'reader')
  const task = await command('cases/open', { ...open, useMemory: true, requestId: 'daily' })
  assert.equal((await runNode(f, 'node', task.jobId)).state, 'done')
  const prompt = provider.calls.at(-1).request.messages[0].content
  assert.match(prompt, /优先复核冷藏货架/)
  assert.doesNotMatch(prompt, /不进入岗位历史/)
  const to = { staffId: 'counter', supervisor: 'reader' }
  const preview = await command('handoverPreview', to)
  assert.equal(preview.cases, 1)
  assert.equal(preview.plans, 1)
  assert.doesNotMatch(JSON.stringify(preview), /不进入岗位历史/)
  const transfer = { ...to, expectedRevision: staff.revision, requestId: 'transfer', digest: preview.digest }
  await rejected(409, 'REVISION_CONFLICT', 'handover', { ...transfer, digest: 'wrong' })
  const changed = await command('handover', transfer)
  assert.ok(changed.handoverId)
  assert.equal(changed.state, 'paused')
  const mine = (await command('list', {})).items[0]
  assert.ok(!mine.plans.some((p) => p.planId === event.planId))
  const transferred = (await command('list', {}, 'reader')).items[0].plans
  assert.deepEqual(
    transferred.map((p) => p.planId),
    ['duty'],
  )
  assert.equal(transferred[0].enabled, false)
  assert.equal(transferred[0].lastDecision, 'review_required')
  assert.equal(transferred[0].text, undefined)
  assert.equal(transferred[0].assignmentId, undefined)
  await rejected(403, 'FORBIDDEN', 'cases/read', { caseId: task.caseId })
  await rejected(403, 'FORBIDDEN', 'cases/open', { ...open, useMemory: true, requestId: 'daily' })
  await rejected(403, 'FORBIDDEN', 'memories/save', save)
  await rejected(403, 'FORBIDDEN', 'memories/save', {
    ...save,
    memoryId: 'shared',
    scope: 'staff',
    text: '优先复核冷藏货架',
    requestId: 'role',
  })
  const inherited = await command('cases/read', { caseId: task.caseId }, 'reader')
  assert.equal(inherited.state, 'human')
  assert.deepEqual((await command('todo', {})).items, [])
  assert.deepEqual((await command('todo', {}, 'reader')).items, [
    { staffId: 'counter', caseId: task.caseId, state: 'human' },
  ])
  assert.ok(!('answer' in inherited))
  await rejected(403, 'FORBIDDEN', 'memories/list', read, 'reader')
  await rejected(403, 'FORBIDDEN', 'cases/open', { ...open, requestId: 'no-renew' }, 'reader')
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) n FROM m_handover').get().n),
    1,
  )
  const active = await command('resume', {
    staffId: 'counter',
    expectedRevision: changed.revision,
    requestId: 'resume',
  })
  const delegated = await command(
    'assignments/bind',
    { ...bind, mode: 'delegated', requestId: 'reader-private', expectedRevision: active.revision },
    'reader',
  )
  assert.equal((await command('memories/list', read, 'reader')).items.length, 0)
  await rejected(403, 'FORBIDDEN', 'cases/open', { ...open, requestId: 'no-revival' }, 'reader')
  const replacement = await command(
    'assignments/bind',
    { ...bind, requestId: 'replace-position', expectedRevision: delegated.revision },
    'reader',
  )
  const renewed = {
    ...event,
    text: '接任者重新交办',
    requestId: 'new-duty',
    expectedRevision: transferred[0].revision,
    assignmentId: replacement.assignmentId,
  }
  await rejected(403, 'FORBIDDEN', 'plans/save', renewed)
  await command('plans/save', renewed, 'reader')
  const plans = (await command('list', {}, 'reader')).items[0].plans
  assert.deepEqual(
    plans.map((p) => [p.planId, p.enabled, p.text]),
    [['duty', true, renewed.text]],
  )
})

test('T14/30 个人委托不得借普通会话绕过授权，撤回立即停止，过期不能触发', async (t) => {
  const { f, command, rejected, activate, open, bind } = await team(t)
  const active = await activate()
  const personal = await command(
    'assignments/bind',
    { ...bind, requestId: 'personal', expectedRevision: active.revision, mode: 'delegated' },
    'reader',
  )
  const personalNote = {
    staffId: 'counter',
    memoryId: 'my-note',
    scope: 'personal',
    text: '本人复核流程',
    evidence: '已核对',
    pinned: true,
    requestId: 'my-note',
    expectedRevision: 0,
  }
  await command('memories/save', personalNote, 'reader')
  const delegated = { ...open, assignmentId: personal.assignmentId, useMemory: true, requestId: 'delegated' }
  const task = await command('cases/open', delegated, 'reader')
  assert.equal((await runNode(f, 'node', task.jobId)).state, 'done')
  await f.reject(404, 'NOT_VISIBLE', '/api/v1/jobs/read', { jobId: task.jobId }, 'reader')
  await rejected(404, 'NOT_VISIBLE', 'cases/read', { caseId: task.caseId })
  assert.equal((await command('cases/read', { caseId: task.caseId }, 'reader')).state, 'review')
  await command(
    'memories/delete',
    {
      staffId: 'counter',
      memoryId: personalNote.memoryId,
      evidence: '流程已变',
      requestId: 'remove',
      expectedRevision: 1,
    },
    'reader',
  )
  const manual = await command('cases/read', { caseId: task.caseId }, 'reader')
  assert.equal(manual.state, 'human')
  const finish = {
    caseId: task.caseId,
    expectedRevision: manual.revision,
    evidence: '已自行核对',
    requestId: 'personal-finish',
  }
  await rejected(404, 'NOT_VISIBLE', 'cases/close', finish)
  assert.equal((await command('cases/close', finish, 'reader')).state, 'closed')
  const revoked = await command(
    'assignments/revoke',
    { requestId: 'revoke', assignmentId: personal.assignmentId, expectedRevision: personal.revision },
    'reader',
  )
  await rejected(403, 'FORBIDDEN', 'cases/read', { caseId: task.caseId }, 'reader')
  await rejected(403, 'FORBIDDEN', 'cases/open', delegated, 'reader')
  await rejected(403, 'FORBIDDEN', 'cases/open', { ...delegated, requestId: 'new' }, 'reader')
  const other = await command(
    'assignments/bind',
    {
      ...bind,
      requestId: 'temporary',
      mode: 'delegated',
      expiresMs: Date.now() + 1200,
      expectedRevision: revoked.revision,
    },
    'reader',
  )
  await command(
    'plans/save',
    {
      staffId: 'counter',
      planId: 'private',
      assignmentId: other.assignmentId,
      kind: 'event',
      source: 'W',
      text: '个人核对',
      hours: 1,
      expectedRevision: 0,
      requestId: 'private-event',
    },
    'reader',
  )
  await new Promise((resolve) => setTimeout(resolve, 1300))
  await rejected(
    403,
    'FORBIDDEN',
    'plans/triggerOnce',
    { planId: 'private', eventId: 'E9', businessId: 'X', source: 'W', requestId: 'late' },
    'reviewer',
  )
  const expired = (await command('list', {}, 'reader')).items[0].plans[0]
  assert.equal(expired.enabled, false)
  assert.equal(expired.text, undefined)
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) n FROM m_trigger_receipt').get().n),
    0,
  )
  assert.equal(
    f.sql((db) => db.prepare("SELECT count(*) n FROM m_job WHERE actor='reader'").get().n),
    1,
  )
})

test('T30 事件按企业、来源和规则去重，异文冲突，跨修订、重启均不重发', async (t) => {
  const { f, command, rejected, activate, assignment, bind, target } = await team(t)
  const hired = await activate()
  const plan = {
    staffId: 'counter',
    planId: 'replenish',
    assignmentId: assignment.assignmentId,
    kind: 'event',
    source: 'W',
    text: '验证补货通知',
    hours: 24,
    expectedRevision: 0,
    requestId: 'event',
  }
  const saved = await command('plans/save', plan)
  const message = { planId: plan.planId, eventId: 'E7', businessId: 'X', source: 'W' }
  const send = (requestId) => command('plans/triggerOnce', { ...message, requestId }, 'reviewer')
  await rejected(403, 'FORBIDDEN', 'plans/triggerOnce', { ...message, requestId: 'other' }, 'reader')
  const [a, b] = await Promise.all([send('one'), send('two')])
  assert.equal(a.caseId, b.caseId)
  assert.notEqual(a.duplicate, b.duplicate)
  await rejected(
    409,
    'SUBMISSION_CONFLICT',
    'plans/triggerOnce',
    { ...message, requestId: 'changed', businessId: 'Y' },
    'reviewer',
  )
  await f.start()
  assert.equal((await send('recovered')).jobId, a.jobId)
  const basis = await route(f, target.version, { key: 'replacement', purpose: 'staff' })
  const newAssignment = await command('assignments/bind', {
    ...bind,
    basisId: basis.basisId,
    requestId: 'replace',
    expectedRevision: hired.revision,
  })
  await command('plans/save', {
    ...plan,
    assignmentId: newAssignment.assignmentId,
    expectedRevision: saved.revision,
    requestId: 'replace',
  })
  assert.equal((await send('replay')).jobId, a.jobId)
  await command('plans/save', {
    ...plan,
    assignmentId: newAssignment.assignmentId,
    planId: 'second',
    requestId: 'other',
  })
  const other = await command(
    'plans/triggerOnce',
    { ...message, planId: 'second', requestId: 'other-rule' },
    'reviewer',
  )
  assert.notEqual(a.caseId, other.caseId)
  assert.equal(a.operationKey, other.operationKey)
  await command('pause', {
    staffId: 'counter',
    expectedRevision: newAssignment.revision,
    requestId: 'suspend',
  })
  await rejected(403, 'FORBIDDEN', 'plans/triggerOnce', { ...message, requestId: 'one' }, 'reviewer')
  await rejected(
    403,
    'FORBIDDEN',
    'plans/triggerOnce',
    { ...message, eventId: 'E8', requestId: 'late' },
    'reviewer',
  )
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) n FROM m_trigger_receipt').get().n),
    2,
  )
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) n FROM m_staff_case').get().n),
    3,
  )
})

async function prepareInventory(t, f, grants, positions = ['pos01']) {
  const { startEnterprise } = await import('./db03-enterprise-fixture.mjs')
  const { sha, browser, random } = await import('../authorization/support.mjs')
  const s = await startEnterprise(t, f, {
    oidc: true,
    positions,
    accounts: [
      {
        id: 'pos01',
        name: '盘点岗',
        password: random(),
        clients: ['gateway', 'workbench'],
        actions: ['stock.read'],
      },
    ],
    subjects: ['pos01', 'reviewer', 'reader'].map((id) => ({ sub: id, actor: id })),
    identity(cfg, { resource }) {
      cfg.custody = grants.map((r) => ({
        id: r.id,
        mode: r.mode,
        subject: r.actor,
        client: 'gateway',
        application: 'workbench',
        adapter: 'enterprise',
        scope: 'stock.read',
        resource,
        chain: sha(JSON.stringify([r.spaceId, r.id])),
        duty: {
          team: r.spaceId,
          position: 'pos01',
          sku: r.sku,
          until: Math.floor(Date.now() / 1000) + 3600,
          ...(r.mode === 'delegated' ? { parent: 'count' } : {}),
        },
      }))
    },
    configure(cfg) {
      cfg.installations[0].modes = ['user', 'position', 'delegated']
      cfg.enterprise = { url: cfg.issuer + '/iam/v1/delegations', client: cfg.downstream }
    },
  })
  const b = browser()
  const consent = async (assignment, account, decision = 'allow') => {
    const url = s.issuer + '/delegations/' + assignment
    const page = await b.go(url)
    const csrf = page.body.match(/name="csrf" value="([^"]+)"/)[1]
    const response = await b.go(url, {
      account,
      password: account === 'owner' ? s.iamAdmin : s.pw,
      decision,
      csrf,
    })
    assert.equal(response.status, 200)
  }
  await consent('count', 'owner')
  await consent('assisted', 'admin')
  return { ...s, consent }
}

async function inventoryPlans(t, options = {}) {
  const context = await team(t, options)
  const { command, rejected, activate, assignment, bind } = context
  const hired = await activate()
  const personal = await command('assignments/bind', {
    ...bind,
    mode: 'delegated',
    expectedRevision: hired.revision,
    requestId: 'personal',
  })
  const plan = {
    staffId: 'counter',
    planId: 'check',
    assignmentId: assignment.assignmentId,
    kind: 'event',
    source: 'W',
    text: '检查登记商品可用库存',
    hours: 24,
    expectedRevision: 0,
    requestId: 'check',
    inventoryId: 'count',
  }
  await rejected(403, 'FORBIDDEN', 'plans/save', { ...plan, inventoryId: 'assisted', requestId: 'wrong' })
  await rejected(400, 'INVALID_REQUEST', 'plans/save', { ...plan, sku: 'OTHER', requestId: 'unbound' })
  await command('plans/save', plan)
  await command('plans/save', {
    ...plan,
    planId: 'assisted',
    inventoryId: 'assisted',
    assignmentId: personal.assignmentId,
    requestId: 'delegated',
  })
  const trigger = (planId, eventId, requestId) =>
    command(
      'plans/triggerOnce',
      { planId, source: 'W', eventId, businessId: 'incoming', requestId },
      'reviewer',
    )
  return { ...context, trigger }
}

test(
  'T30 DB03 岗位与本人只用各自登记的库存派工，事件复送及撤权不重复发件',
  { timeout: 120000 },
  async (t) => {
    const { f, provider, command, rejected, stack, trigger } = await inventoryPlans(t)
    const before = provider.calls.length
    const assignments = (await command('list', {})).items[0].assignments
    assert.deepEqual(assignments.find((r) => r.mode === 'position').inventory, [
      { id: 'count', sku: 'MILK-01' },
    ])
    assert.deepEqual(assignments.find((r) => r.mode === 'delegated').inventory, [
      { id: 'assisted', sku: 'MILK-01' },
    ])
    assert.doesNotMatch(JSON.stringify(await command('list', {})), /inventoryBasis|inventoryDigest/)
    const position = await trigger('check', 'E1', 'start')
    const detail = await command('cases/read', { caseId: position.caseId })
    assert.equal(detail.state, 'review')
    assert.match(detail.answer, /MILK-01.*120/)
    const cost = await command('costs/report', { caseId: position.caseId })
    assert.ok(cost.toolE8 > 0)
    assert.equal(cost.amountE8, cost.toolE8)
    assert.ok(!('estimatedSavingMs' in cost))
    assert.equal((await trigger('check', 'E1', 'repeat')).jobId, position.jobId)
    assert.equal(stack.count('dispatch'), 1)
    await f.start()
    const delegated = await trigger('assisted', 'E2', 'person')
    const answer = await command('cases/read', { caseId: delegated.caseId })
    assert.match(answer.answer, /MILK-01.*120/)
    await rejected(404, 'NOT_VISIBLE', 'costs/report', { caseId: delegated.caseId })
    await rejected(404, 'NOT_VISIBLE', 'cases/read', { caseId: delegated.caseId }, 'reader')
    assert.deepEqual(
      stack.wdb
        .prepare('SELECT actor,duty FROM dispatch ORDER BY rowid')
        .all()
        .map((r) => [r.actor, JSON.parse(r.duty).position]),
      [
        ['pos01', 'pos01'],
        ['admin', 'pos01'],
      ],
    )
    assert.equal(provider.calls.length, before)
    await stack.consent('assisted', 'admin', 'deny')
    const revoked = await trigger('assisted', 'E3', 'revoked')
    assert.equal((await command('cases/read', { caseId: revoked.caseId })).state, 'human')
    assert.equal(
      (await command('list', {})).items[0].plans.find((p) => p.planId === 'assisted').enabled,
      false,
    )
    await stack.consent('assisted', 'admin')
    await rejected(
      403,
      'FORBIDDEN',
      'plans/triggerOnce',
      { planId: 'assisted', source: 'W', eventId: 'E4', businessId: 'incoming', requestId: 'replay' },
      'reviewer',
    )
    assert.equal(stack.count('dispatch'), 2)
    assert.equal(provider.calls.length, before)
    assert.equal(
      f.sql((db) => db.prepare('SELECT count(*) n FROM m_outbox WHERE consumed_ms IS NOT NULL').get().n),
      2,
    )
  },
)

test('AC17/65 同一发布版本核对本人、岗位、外部代办、应用与岗位委托的实际发件域', async (t) => {
  const { portalClient, continueCall, lookup } = await import('../authorization/stack.mjs')
  const { f, target, trigger, stack } = await inventoryPlans(t)
  const chat = await route(f, target.version, { key: 'chat', fields: ['text', 'tools'] })
  const tool = 'stock_lookup'
  const { jobId } = await f.ok('/api/jobs', {
    text: '查本店库存',
    agentId,
    tool: stockBinding(tool),
    basisId: chat.basisId,
    submissionId: 'query',
  })
  const post = (op, input) => f.ok('/api/v1/enterprise/' + op, { requestId: op, ...input })
  const ready = await post('prepare', { jobId, tool, args: lookup, step: 'stock', ordinal: 1 })
  const waiting = await post('dispatch', { id: ready.id, expectedRevision: ready.revision })
  assert.equal(waiting.status, 'interaction_required')
  await stack.authorize(waiting.url)
  const own = await post('continue', { id: ready.id, expectedRevision: waiting.revision })
  assert.equal(own.result.available, 120)
  await trigger('check', 'E1', 'assigned')
  const portal = await portalClient(stack)
  assert.equal(
    (await continueCall(stack, portal, tool, lookup)).result.result.structuredContent.available,
    120,
  )
  const screen = await portalClient(stack, true)
  assert.equal((await screen.call(tool, lookup)).result.structuredContent.available, 120)
  for (const [name, args] of [
    [tool, { ...lookup, actor: 'admin' }],
    ['submit_outbound', { ...lookup, quantity: 1 }],
  ]) {
    const denied = await screen.call(name, args)
    assert.ok(denied.result?.isError || denied.error)
  }
  await trigger('assisted', 'E2', 'delegated')
  const rows = stack.wdb.prepare('SELECT actor,client,duty,credential FROM dispatch ORDER BY rowid').all()
  assert.deepEqual(
    rows.map((r) => [r.actor, r.client, r.duty ? JSON.parse(r.duty).position : null]),
    [
      ['admin', 'workbench', null],
      ['pos01', 'workbench', 'pos01'],
      ['admin', 'portal', null],
      ['screenW', 'screenW', null],
      ['admin', 'workbench', 'pos01'],
    ],
  )
  assert.equal(new Set(rows.map((r) => r.credential)).size, 5)
  const calls = stack.gdb
    .prepare("SELECT source,policy,domain FROM calls WHERE state='finished' ORDER BY rowid")
    .all()
  assert.deepEqual(
    calls.map((x) => x.source),
    ['first', 'enterprise', 'first', 'machine', 'enterprise'],
  )
  assert.equal(new Set(calls.map((r) => r.domain)).size, 5)
  assert.equal(new Set(calls.map((r) => r.policy)).size, 1)
  assert.equal(stack.count('applications'), 0)
})

test('AC17 原人有仓库权限也不能绕过岗位的仓库限制', async (t) => {
  const { f, stack, trigger, command } = await inventoryPlans(t, { positions: ['unrelated'] })
  for (const plan of ['check', 'assisted']) {
    const item = await trigger(plan, 'evt-' + plan, 'wrong-' + plan)
    const result = await command('cases/read', { caseId: item.caseId })
    const call = f.sql((db) =>
      db.prepare('SELECT state,receipt_ref FROM m_enterprise_call WHERE job_id=?').get(item.jobId),
    )
    assert.equal(call.state, 'unknown')
    assert.equal(call.receipt_ref, null)
    assert.ok(!result.answer)
  }
  assert.equal(stack.count('dispatch'), 0)
})
