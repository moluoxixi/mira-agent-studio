import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { bindingKey } from '@mira/contracts/tool-binding'
import { key, root } from './fixture.mjs'
import {
  onboard,
  onboarding,
  proposal,
  form,
  publishInput,
  materials,
  importRequest,
  reviewRequest,
} from '../authorization/onboarding.mjs'
import {
  agents,
  allow,
  baseConfig,
  candidate,
  prepareEnvironment,
  publish,
  releasePermissions,
  route,
  saveDraft,
  workflow,
} from './db03-journey.mjs'
import { modelServer, prepareModel } from './db03-model-helper.mjs'
import { begin, creation, authoring } from './db03-creation.mjs'
import { request, resume } from './db03-dependencies.mjs'
import { input, requirements, url } from './db03-matching.mjs'
import { trialCheck, expectedRows, intent } from './db03-trial-check.mjs'
import { upgradePath } from './db03-upgrades.mjs'

const { agentId } = authoring
const catalog = '/api/v1/capabilities/'
const jobs = '/api/v1/jobs/'
const enterprise = '/api/v1/enterprise/'
const query = { requestId: 'inventory', query: '门店现货', kind: 'tool', purpose: 'author' }
const select = (f) => f.ok(agents + 'resolveRoute', { agentId })
const balance = (f) => f.ok('/api/v1/budget/balance')
const ledger = (f) => f.ok('/api/v1/budget/ledger')
async function accounts(f) {
  return { balance: await balance(f), ledger: await ledger(f) }
}
const warehouse = { ...proposal, operation: 'fresh', name: 'warehouse_total', path: '/fresh' }

// Change one real gateway reply in transit, after the gateway has committed the requested operation.
async function interrupt(t, s, operation, send, change) {
  const upstream = globalThis.fetch
  let count = 0
  const intercept = t.mock.method(globalThis, 'fetch', async (address, init) => {
    const response = await upstream(address, init)
    if (!response.ok || !String(address).startsWith(s.g + '/gateway/v1/')) return response
    const op = JSON.parse(init.body).op ?? new URL(address).pathname.split('/').at(-1)
    if (op !== operation) return response
    const body = await response.json()
    const result = await change?.(body)
    count++
    if (result === undefined) throw Error('lost receipt')
    return Response.json(result)
  })
  try {
    const result = await send()
    assert.equal(count, 1)
    return result
  } finally {
    intercept.mock.restore()
  }
}

async function fillGaps({ f, s, ok, calls }, t) {
  const maintain = (op, body) => ok(op, body, 'reviewer')
  const verified = await maintain('verifyTools', { ...form(warehouse), serviceId: 'warehouse' })
  assert.equal(verified.state, 'verified')
  await maintain('publishService', publishInput(verified))
  const goal = '华东两店手动核对每日报表，按上海时区最近30个完整自然日的成交减退货计算净销量。'
  await f.ok('/api/action', {
    ...saveDraft,
    title: '门店补货助手',
    config: { ...baseConfig, prompt: goal + '只报建议，禁止下单。' },
  })
  await f.ok(creation + 'start', {
    ...begin,
    draft: { ...authoring, revision: 1 },
    goal,
    forbidden: '禁止下单',
  })
  const missing = await f.ok(url, {
    ...input,
    needs: [{ requirementId: 'stock', expectedKind: 'skill', title: '补货建议' }],
  })
  assert.equal(missing.state, 'missing')
  assert.deepEqual(
    missing.excluded.map((item) => [item.ref.id, item.reason]),
    [[warehouse.name, 'grain']],
  )
  assert.deepEqual(missing.gaps.map((item) => item.expectedKind).sort(), ['skill', 'tool'])
  const assign = (kind, assignee) =>
    f.ok(request, {
      step: 'assign',
      requestId: 'assign-' + kind,
      kind,
      assignee,
      creationId: input.creationId,
      planId: missing.planId,
      expectedRevision: missing.revision,
      requirementId: 'stock',
      requirementRevision: missing.requirementRevision,
    })
  const toolTicket = await assign('tool', 'reviewer')
  const skillTicket = await assign('skill', 'admin')
  const work = await f.ok(resume, { dependencyId: toolTicket.dependencyId }, 'reviewer')
  assert.deepEqual(work.scope.outputs, requirements.items[0].outputs)
  assert.doesNotMatch(JSON.stringify(work), /华东|净销量|clerk|HZ01|NB02|admin/)
  const skill = {
    id: 'reorder',
    title: '补货建议',
    requirements,
    files: [],
    deleted: [],
    manifest:
      '---\nname: reorder\ndescription: 门店补货建议\n---\n建议件数为目标量减可用量减已确认在途量，最低为零。未知量待核，禁止下单。\n',
  }
  await f.ok('/api/v1/skills/save', { ...skill, requestId: 'rule', expectedRevision: 0 })
  const approved = await f.ok('/api/v1/skills/publish', {
    id: skill.id,
    requestId: 'approve-rule',
    expectedRevision: 1,
  })
  const sources = materials()
  const evidence = await maintain(
    'importTools',
    importRequest([...sources, sources[0]], { serviceId: 'branches' }),
  )
  assert.deepEqual(
    evidence.items.map((row) => row.state),
    ['ready'],
  )
  assert.deepEqual(
    evidence.items[0].evidence.map((e) => e.kind),
    sources.map((s) => s.kind),
  )
  assert.equal(calls.length, 1)
  const selected = reviewRequest(evidence)
  const valid = await maintain('verifyTools', selected)
  assert.equal(valid.state, 'verified')
  const delivery = publishInput(valid)
  const lost = await interrupt(t, s, 'publishService', () =>
    f.call(onboarding + 'publishService', delivery, 'reviewer'),
  )
  assert.equal(lost.status, 503)
  f.config.tenants[0].catalogIndex = { approved: false }
  await f.start()
  const service = await maintain('readResult', { requestId: delivery.requestId })
  assert.equal(service.state, 'published')
  assert.equal(service.version, 1)
  assert.equal(service.address, s.g + '/api/mcp/t/north/svc-branches/v1')
  assert.equal(service.tools.length, 1)
  const item = service.tools[0]
  const ref = {
    kind: 'tool',
    id: item.name,
    version: item.toolVersion,
    serviceId: service.serviceId,
    serviceVersion: service.version,
  }
  assert.equal((await f.ok(catalog + 'describe', ref, 'reviewer')).access.bind, false)
  const duplicate = await maintain(
    'importTools',
    importRequest(materials(service), { serviceId: service.serviceId, expectedRevision: 1 }),
  )
  assert.equal(duplicate.items.length, 1)
  const retry = await maintain('verifyTools', reviewRequest(duplicate))
  assert.equal((await f.call(onboarding + 'publishService', publishInput(retry), 'reviewer')).status, 409)
  const available = await f.ok(catalog + 'search', query)
  assert.equal(available.coverage, 'partial')
  const detail = await f.ok(catalog + 'describe', ref)
  assert.equal(detail.definition.digest, item.definitionDigest)
  assert.equal(detail.access.bind, true)
  for (const [ticket, actor, result, revision] of [
    [toolTicket, 'reviewer', ref, 2],
    [skillTicket, 'admin', { kind: 'skill', id: skill.id, version: approved.version }, 3],
  ]) {
    const { dependencyId } = ticket
    const reply = await f.ok(
      request,
      {
        step: 'submit',
        requestId: 'return-' + revision,
        dependencyId,
        expectedRevision: ticket.revision,
        ref: result,
      },
      actor,
    )
    const preview = await f.ok(resume, { dependencyId })
    assert.equal(preview.check, 'confirmed')
    assert.deepEqual(preview.result.ref, result)
    assert.equal((await f.ok(agents + 'draft', authoring)).revision, revision - 1)
    const adopt = {
      step: 'accept',
      requestId: 'accept-' + revision,
      dependencyId,
      expectedRevision: reply.revision,
      previewDigest: preview.result.previewDigest,
    }
    const saved = await f.ok(request, adopt)
    assert.equal(saved.draftRevision, revision)
    assert.deepEqual(await f.ok(request, adopt), saved)
  }
  const original = await f.ok(agents + 'draft', authoring)
  assert.deepEqual(original.config.skills, [{ id: skill.id, version: 1 }])
  assert.equal(original.config.tools.length, 1)
  const [tool] = original.config.tools
  assert.deepEqual(tool.forbidden, ['stock.submit'])
  assert.equal(tool.serviceDigest, service.digest)
  assert.equal(tool.definitionDigest, item.definitionDigest)
  assert.equal(tool.version, service.version)
  f.config.tenants[0].catalogIndex = { approved: true }
  await f.start()
  const found = await f.ok(catalog + 'search', { ...query, requestId: 'resumed' })
  assert.equal(found.coverage, 'complete')
  assert.deepEqual(found.items.find((r) => r.capabilityId === detail.capabilityId).ref, ref)
  const confirmed = await f.ok(url, {
    ...input,
    requestId: 'match-version',
    expectedRevision: 3,
    needs: missing.needs,
    candidates: [ref],
  })
  assert.equal(confirmed.state, 'ready')
  assert.deepEqual(confirmed.gaps, [])
  assert.deepEqual(
    confirmed.selections.map((s) => s.ref),
    [ref, { kind: 'skill', id: skill.id, version: approved.version }],
  )
  assert.equal(confirmed.selections[0].digest, tool.definitionDigest)
  assert.equal(confirmed.calls, 2)
  assert.equal(confirmed.costE8, 2)
  return { original, tool, service, approvedTool: selected.tools[0] }
}

async function publishAgent(fixture, draft, tool, version) {
  const { f, calls, provider } = fixture
  const selection = { agentId, draftId: draft.draftId, expectedRevision: draft.revision }
  const sample = {
    id: 'stores',
    question: '按目标量、可用量、已确认在途量核算两店建议和净销量，禁止下单。',
    contains: '独立判据，复核每一条原始记录。',
    required: true,
    holdout: true,
    check: trialCheck(tool),
  }
  const saved = await f.ok(
    agents + 'setSamples',
    { agentId, requestId: 'curate-' + version, expectedRevision: version - 1, samples: [sample] },
    'reader',
  )
  assert.equal(saved.revision, version)
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', {
    ...selection,
    reserve: false,
    requestId: 'unverified-' + version,
  })
  const count = calls.length
  const before = await balance(f)
  const first = provider.calls.length
  provider.state.pause = async () => {
    const prompt = provider.calls.at(-1).request.messages.at(-1).content
    provider.state.response = JSON.stringify(
      prompt.includes('MIRA_TRIAL_PLAN') ? intent(tool) : { rows: expectedRows },
    )
  }
  const payload = {
    ...selection,
    requestId: 'run-' + version,
    sampleId: sample.id,
    expectedSampleRevision: version,
  }
  const proof = await f.ok('/api/run', payload)
  assert.equal(proof.state, 'verified')
  assert.deepEqual(proof.report, {
    policyRevision: 1,
    traceId: proof.runId,
    sampleId: sample.id,
    requests: 3,
    pages: 3,
    rows: 3,
    deliveries: 1,
    writes: 0,
    issues: [],
  })
  assert.deepEqual(JSON.parse(proof.answer).rows, expectedRows)
  assert.deepEqual(await f.ok('/api/run', payload), proof)
  const sent = provider.calls.slice(first)
  assert.equal(sent.length, 2)
  assert.equal(new Set(sent.map((c) => c.origin)).size, 2)
  const prompts = sent.map((c) => c.request.messages.at(-1).content)
  assert.match(prompts[0], /MIRA_TRIAL_PLAN/)
  assert.match(prompts[1], /MIRA_TRIAL_ROWS/)
  const [plan, rows] = prompts.map((message) => JSON.parse(message.split('\n').at(-1)))
  assert.deepEqual(plan, { definitionDigest: tool.definitionDigest, stores: ['HZ01', 'NB02'] })
  const records = plan.stores.flatMap((store) =>
    sample.check.pages
      .filter((page) => page.store === store)
      .flatMap((page) => page.rows.map((row) => ({ ...row, store }))),
  )
  assert.deepEqual(rows, {
    fromMs: Date.parse('2026-05-31T16:00:00Z'),
    toMs: Date.parse('2026-06-30T16:00:00Z'),
    facts: sample.check.facts,
    records,
  })
  assert.doesNotMatch(prompts.join(''), /独立判据|"(netSales|suggest)"\s*:\s*(11|17|7)\b|https?:|secret/)
  const after = await balance(f)
  assert.equal(after.spentE8 - before.spentE8, 80)
  assert.equal(after.heldE8, 0)
  const entries = (await ledger(f)).items
  const charged = entries.filter((row) => sent.some((c) => c.origin === row.origin))
  assert.deepEqual(
    charged.map((row) => [row.purpose, row.state, row.actualE8]),
    Array(2).fill(['model.trial', 'settled', 10]),
  )
  assert.deepEqual(
    entries.filter((row) => row.purpose === 'runtime.trial').map((row) => row.actualE8),
    Array(version).fill(60),
  )
  assert.equal((await f.ok(agents + 'readiness', selection)).verified, true)
  const info = await candidate(f, { ...selection, existing: true, skip: true })
  await f.reject(
    409,
    'REVISION_CONFLICT',
    agents + 'decide',
    {
      requestId: 'wrong-' + version,
      reviewId: info.reviewId,
      digest: info.digest,
      decision: 'approved',
      expectedRevision: info.revision + 1,
    },
    'reader',
  )
  const result = await publish(f, info, { reviewer: 'reader' })
  assert.equal(result.version, version)
  assert.equal(calls.length, count)
  return route(f, version, { fields: ['text', 'tools'] })
}

async function prepareRead(f, selection, tool, store, submissionId = 'job-' + store) {
  const input = { agentId, submissionId, basisId: selection.basisId, selection, tool, text: '核验门店可用量' }
  const job = await f.ok('/api/jobs', input)
  const { jobId } = job
  assert.equal(job.state, 'waiting')
  assert.equal(job.selection.version, selection.version)
  const item = await f.ok(enterprise + 'prepare', {
    jobId,
    requestId: 'prepare-' + submissionId,
    step: 'read',
    ordinal: 1,
    tool: bindingKey(tool),
    args: { store },
  })
  const dispatch = { id: item.id, requestId: 'dispatch-' + submissionId, expectedRevision: item.revision }
  return { jobId, dispatch, input, job }
}

async function completeRead(f, { jobId, dispatch }, binding, quantity) {
  const result = await f.ok(enterprise + 'dispatch', dispatch)
  assert.equal(result.status, 'succeeded')
  assert.deepEqual(result.result.rows, [{ sku: 'MILK-01', available: quantity }])
  assert.deepEqual(await f.ok(enterprise + 'dispatch', dispatch), result)
  const receipt = await f.ok(jobs + 'read', { jobId })
  assert.deepEqual(receipt.registration, binding)
  assert.equal(receipt.state, 'receipt')
  const confirm = {
    jobId,
    requestId: 'resume-' + jobId,
    expectedRevision: receipt.revision,
    receiptOnly: true,
  }
  assert.equal((await f.ok(jobs + 'resume', confirm)).state, 'succeeded')
  const done = await f.ok(jobs + 'read', { jobId })
  assert.match(done.answer.text, /MILK-01/)
  return done
}

async function sealInstallation(f) {
  await f.stop()
  const dest = join(f.dir, 'restore')
  const witness = f.database + '.witness'
  const env = {
    TMPDIR: f.dir,
    MIRA_DB03_BACKUP_KEY: key(),
    MIRA_DB03_JOURNAL_KEY: f.env.MIRA_DB03_JOURNAL_KEY,
    MIRA_DB03_CONTROL_KEY: f.env.MIRA_TEST_DATA_KEY,
    MIRA_DB03_APPROVAL_KEY: key(),
    MIRA_DB03_INSTALLATION: f.config.installationId,
    MIRA_DB03_BACKEND: f.backend,
  }
  const backup = (action, operator) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          join(root, 'tools/database/db03-backup.mjs'),
          action,
          f.database,
          witness,
          join(f.dir, 'before.mira'),
          dest,
        ],
        {
          env: {
            ...env,
            MIRA_DB03_OPERATOR: operator,
            MIRA_DB03_CONFIRM_REHEARSAL: action === 'release' ? 'isolated-rehearsal' : undefined,
          },
          encoding: 'utf8',
        },
      ),
    )
  const baseline = backup('seal')
  assert.equal(baseline.backend, f.backend)
  await f.start()
  return async () => {
    await f.stop()
    const preview = backup('preview')
    assert.ok(preview.recoveryPoint > baseline.recoveryPoint)
    assert.equal(preview.pending, 0)
    backup('request', 'operator')
    backup('approve', 'approver')
    assert.equal(backup('restore', 'approver').state, 'frozen')
    assert.equal(backup('release', 'approver').state, 'released')
    await f.refuseStart()
    f.env.MIRA_PLATFORM_DB = join(dest, 'control.sqlite')
    f.env.MIRA_DB03_WITNESS_DB = witness
    await f.start()
  }
}

async function upgradeAgent(fixture, original, approvedTool, tool, current) {
  const { f } = fixture
  const suggest = () => f.ok(upgradePath, { step: 'list' })
  assert.deepEqual((await suggest()).items, [])
  const verify = await fixture.ok(
    'verifyTools',
    { ...form(), tools: [approvedTool, warehouse], expectedRevision: 1 },
    'reviewer',
  )
  assert.equal(verify.state, 'verified')
  const next = await fixture.ok('publishService', publishInput(verify), 'reviewer')
  assert.equal(next.version, 2)
  assert.equal(next.tools.length, 2)
  const options = await suggest()
  assert.equal(options.items.length, 1)
  const [option] = options.items
  assert.equal(option.difference, 'compatible')
  assert.deepEqual([option.service.from, option.service.to], [1, 2])
  assert.deepEqual(await select(f), current)
  const { batchId } = await f.ok(upgradePath, {
    step: 'start',
    items: [option.key],
    requestId: 'accept-upgrade',
  })
  const upgrade = await f.ok(upgradePath, { step: 'advance', batchId, slot: 0, requestId: 'new-draft' })
  assert.equal(upgrade.phase, 'created')
  const draftId = upgrade.draftId
  const draft = await f.ok(agents + 'draft', { agentId, draftId })
  const replacement = { ...tool, version: 2, serviceDigest: next.digest }
  assert.deepEqual(draft.config, { ...original.config, tools: [replacement] })
  assert.deepEqual(await f.ok(agents + 'draft', authoring), original)
  const b = await publishAgent(fixture, { draftId, ...draft }, replacement, 2)
  assert.deepEqual(await select(f), current)
  return { b, replacement }
}

// Lists retain the original task and its opaque tool key. Neither one needs a gateway call.
async function taskLists(f, observed) {
  const before = observed.length
  const jobsPage = await f.ok(jobs + 'list')
  const todo = await f.ok(enterprise + 'todo')
  assert.equal(observed.length, before)
  const fields = new Set(
    'jobId sessionId attemptId state agentId version basisId round revision updatedMs tool cancelReadyRead'.split(
      ' ',
    ),
  )
  for (const item of jobsPage.items) {
    assert.deepEqual(
      Object.keys(item).filter((field) => !fields.has(field)),
      [],
    )
    if (Object.hasOwn(item, 'cancelReadyRead')) {
      assert.equal(item.cancelReadyRead, true)
      assert.equal(item.state, 'ready')
    }
  }
  for (const item of todo.items) assert.deepEqual(Object.keys(item).sort(), ['jobId', 'state', 'tool'])
  return ({ jobId, input }, state, cancelReadyRead) => {
    const tool = bindingKey(input.tool)
    const rows = jobsPage.items.filter((item) => item.jobId === jobId)
    assert.equal(rows.length, 1)
    const [row] = rows
    assert.equal(row.state, state)
    assert.equal(row.tool, tool)
    assert.equal(row.version, input.selection.version)
    assert.equal(row.cancelReadyRead, cancelReadyRead)
    assert.deepEqual(
      todo.items.filter((item) => item.jobId === jobId),
      ['ready', 'unknown'].includes(state) ? [{ jobId, tool, state }] : [],
    )
    return row
  }
}

async function verifyCancellation(t, fixture, active, replacement, balances, lists) {
  const { f } = fixture
  const sent = fixture.calls.length
  const withdrawn = await prepareRead(f, active, replacement, 'HZ01', 'unused')
  const ready = (await lists())(withdrawn, 'ready', true)
  const close = { jobId: withdrawn.jobId, requestId: 'close-unused', expectedRevision: ready.revision }
  await f.reject(409, 'REVISION_CONFLICT', jobs + 'cancel', {
    ...close,
    expectedRevision: ready.revision - 1,
  })
  const closed = await f.ok(jobs + 'cancel', close)
  assert.equal(closed.state, 'cancelled')
  // This job was created after release. Verify the API committed its cancellation to the restored database.
  f.sql((db) => {
    assert.equal(realpathSync(db.location()), realpathSync(f.env.MIRA_PLATFORM_DB))
    assert.notEqual(realpathSync(db.location()), realpathSync(f.database))
    const stored = db
      .prepare('SELECT state, revision FROM m_job WHERE tenant_id=? AND job_id=?')
      .get(f.config.tenants[0].tenant, withdrawn.jobId)
    assert.equal(stored.state, closed.state)
    assert.equal(stored.revision, closed.revision)
  })
  assert.deepEqual((await lists())(withdrawn, 'cancelled'), closed)
  assert.deepEqual(await f.ok(jobs + 'cancel', close), closed)
  const check = () => f.ok(enterprise + 'receipt', { id: withdrawn.dispatch.id })
  const cancelledReceipt = await check()
  assert.equal(cancelledReceipt.status, 'cancelled')
  assert.equal(cancelledReceipt.id, withdrawn.dispatch.id)
  assert.equal(cancelledReceipt.result, undefined)
  await f.reject(409, 'REVISION_CONFLICT', enterprise + 'dispatch', withdrawn.dispatch)
  assert.deepEqual(await check(), cancelledReceipt)
  assert.deepEqual(await accounts(f), balances)
  assert.equal(fixture.calls.length, sent)
  const unsettled = await prepareRead(f, active, replacement, 'HZ01', 'uncertain')
  const attempt = () => f.ok(enterprise + 'dispatch', unsettled.dispatch)
  const currentJob = () => f.ok(jobs + 'read', { jobId: unsettled.jobId })
  const posting = (await lists())(unsettled, 'ready', true)
  let during
  /** @type {Awaited<ReturnType<typeof taskLists>> | undefined} */
  let sending
  const unknown = await interrupt(t, fixture.s, 'invocations', attempt, async () => {
    sending = await lists()
    during = await f.call(jobs + 'cancel', {
      jobId: unsettled.jobId,
      requestId: 'in-flight',
      expectedRevision: posting.revision,
    })
  })
  // The task revision has not changed yet, but the outbox has already been claimed.
  assert.ok(sending)
  assert.equal(sending(unsettled, 'ready').revision, posting.revision)
  assert.deepEqual(during, { status: 409, body: { code: 'REVISION_CONFLICT' } })
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.result, undefined)
  assert.deepEqual(await f.ok(enterprise + 'receipt', { id: unsettled.dispatch.id }), {
    ...unknown,
    args: { store: 'HZ01' },
  })
  assert.deepEqual(await attempt(), unknown)
  await f.reject(409, 'REVISION_CONFLICT', enterprise + 'dispatch', {
    ...unsettled.dispatch,
    requestId: 'repeat-with-new-id',
  })
  const awaiting = await currentJob()
  assert.equal(awaiting.state, 'unknown')
  assert.equal((await lists())(unsettled, 'unknown').revision, awaiting.revision)
  await f.reject(409, 'REVISION_CONFLICT', jobs + 'cancel', {
    jobId: unsettled.jobId,
    requestId: 'pending',
    expectedRevision: awaiting.revision,
  })
  assert.deepEqual(await currentJob(), awaiting)
  const pendingCharge = await balance(f)
  assert.equal(pendingCharge.spentE8, balances.balance.spentE8)
  assert.equal(pendingCharge.heldE8, 1)
  assert.equal(fixture.calls.length, sent + 1)
}

test('AI27/T76 | 独立空库从缺口、导入、原稿采纳和隔离试跑到在途换版、撤权与同安装恢复', async (t) => {
  const observed = []
  let offline = false
  let interruptUse = false
  let provider
  const fixture = await onboard(t, {
    curator: true,
    capabilities: [
      ...workflow,
      'capabilities',
      'catalog',
      'creation',
      'jobs',
      'upgrade',
      'catalogops',
      'governance',
    ],
    business: (id, b) => ({ ...b, grain: id === 'fresh' ? '仓库' : '门店商品', pageSize: 1, costE8: 1 }),
    async setup(f) {
      releasePermissions(f)
      allow(f, 'admin', 'creation', 'start read match plan upgradeDrafts')
      allow(f, 'admin', 'capabilities', 'search repair')
      allow(f, 'reader', 'agents', 'curate samples setSamples decide')
      allow(f, 'reviewer', 'enterprise', 'tools.manage')
      for (const actor of ['admin', 'reviewer']) {
        allow(f, actor, 'creation', 'requestDependency resume')
        allow(f, actor, 'capabilities', 'describe')
      }
      f.env.MIRA_DB03_JOURNAL_KEY = key()
      provider = await modelServer(t, f)
    },
    observe(path, body) {
      const discovery =
        path.endsWith('/catalog') ||
        path.endsWith('/tools') ||
        (typeof body.op === 'string' && ['events', 'lookup', 'readResult'].includes(body.op))
      observed.push({ path, discovery, op: body.op, registration: body.registration })
      return !((offline && discovery) || (interruptUse && body.op === 'checkUse'))
    },
  })
  const { f } = fixture
  fixture.provider = provider
  await prepareModel(f)
  await prepareEnvironment(f)
  for (const path of [agents + 'save', agents + 'trial', jobs + 'submit']) {
    assert.equal((await f.call(path, {})).status, 404)
  }
  await f.reject(400, 'INVALID_REQUEST', '/api/action', {
    ...saveDraft,
    requestId: 'legacy-tool',
    config: { ...baseConfig, tools: [proposal.name] },
  })
  const { original, tool, service, approvedTool } = await fillGaps(fixture, t)
  const a = await publishAgent(fixture, { ...authoring, ...original }, tool, 1)
  const setDefault = (target, expectedRevision) =>
    f.ok('/api/v1/deployments/setDefault', {
      requestId: 'default-' + target.version,
      expectedRevision,
      basisId: target.basisId,
    })
  await setDefault(a, 0)
  const current = await select(f)
  assert.equal(current.version, 1)
  const old = await prepareRead(f, current, tool, 'NB02')
  const stranded = await prepareRead(f, current, tool, 'HZ01', 'stopped')
  const restore = await sealInstallation(f)
  const { b, replacement } = await upgradeAgent(fixture, original, approvedTool, tool, current)
  await setDefault(b, 1)
  const active = await select(f)
  assert.equal(active.version, 2)
  assert.equal(active.basisId, b.basisId)
  assert.equal(active.choice.revision, 2)
  await f.reject(409, 'ROUTE_CHANGED', '/api/jobs', { ...old.input, submissionId: 'stale', tool: undefined })
  await f.reject(403, 'FORBIDDEN', '/api/jobs', {
    ...old.input,
    submissionId: 'cross-version',
    selection: active,
    basisId: b.basisId,
  })
  assert.deepEqual(await f.ok('/api/jobs', old.input), old.job)
  const admin = f.config.tenants[0].members[0]
  const rights = admin.permissions
  admin.permissions = rights.filter(
    (p) => !['creation.upgradeDrafts', 'capabilities.search', 'creation.match'].includes(p),
  )
  offline = true
  observed.length = 0
  await f.start()
  await f.reject(403, 'FORBIDDEN', catalog + 'search', query)
  await f.reject(403, 'FORBIDDEN', url, input)
  await f.reject(403, 'FORBIDDEN', upgradePath, { step: 'list' })
  const prior = fixture.calls.length
  const live = await prepareRead(f, active, replacement, 'HZ01')
  await completeRead(f, old, tool, 64)
  const pendingJob = await f.ok(jobs + 'read', { jobId: stranded.jobId })
  assert.equal(pendingJob.state, 'ready')
  assert.equal(pendingJob.cancelReadyRead, true)
  assert.deepEqual(pendingJob.registration, tool)
  interruptUse = true
  assert.equal((await f.call(enterprise + 'dispatch', stranded.dispatch)).status, 503)
  interruptUse = false
  assert.deepEqual(await f.ok(jobs + 'read', { jobId: stranded.jobId }), pendingJob)
  const lists = () => taskLists(f, observed)
  const beforeRetirement = await lists()
  beforeRetirement(old, 'succeeded')
  beforeRetirement(live, 'ready', true)
  assert.equal(beforeRetirement(stranded, 'ready', true).revision, pendingJob.revision)
  await fixture.ok(
    'retireService',
    { requestId: 'retire-A', serviceId: service.serviceId, version: 1, digest: service.digest },
    'reviewer',
  )
  const blocked = async () => {
    await f.reject(404, 'NOT_VISIBLE', enterprise + 'dispatch', stranded.dispatch)
    await f.reject(404, 'NOT_VISIBLE', jobs + 'read', { jobId: stranded.jobId })
    await f.reject(404, 'NOT_VISIBLE', jobs + 'read', { jobId: old.jobId })
    await f.reject(404, 'NOT_VISIBLE', enterprise + 'dispatch', old.dispatch)
    await f.reject(404, 'NOT_VISIBLE', enterprise + 'receipt', { id: old.dispatch.id })
  }
  const retiredSelection = async () => {
    await f.reject(404, 'NOT_VISIBLE', '/api/jobs', old.input)
    await f.reject(404, 'NOT_VISIBLE', '/api/jobs', {
      agentId,
      basisId: a.basisId,
      submissionId: 'retired-basis',
      text: '继续核验',
    })
    await f.reject(404, 'NOT_VISIBLE', '/api/jobs', {
      sessionId: old.job.sessionId,
      expectedRound: 1,
      submissionId: 'retired-follow',
      text: '继续核验',
    })
    await f.reject(404, 'NOT_VISIBLE', agents + 'resolveRoute', { agentId, basisId: a.basisId })
    await f.reject(404, 'NOT_VISIBLE', agents + 'resolveRoute', { agentId, version: 1 })
    const available = await f.ok(agents + 'available')
    assert.deepEqual(
      available.items.flatMap((item) => item.tools ?? []),
      [replacement],
    )
    assert.equal(available.items.find((item) => item.basisId === b.basisId)?.version, 2)
    assert.deepEqual(await select(f), active)
  }
  await blocked()
  await retiredSelection()
  const retired = await lists()
  retired(old, 'succeeded')
  retired(live, 'ready', true)
  const pending = retired(stranded, 'ready', true)
  assert.equal(pending.revision, pendingJob.revision)
  const cancelAfterRetirement = {
    jobId: stranded.jobId,
    expectedRevision: pending.revision,
    requestId: 'cancel-after-retirement',
  }
  const cancelled = await f.ok(jobs + 'cancel', cancelAfterRetirement)
  assert.equal(cancelled.state, 'cancelled')
  assert.deepEqual((await lists())(stranded, 'cancelled'), cancelled)
  const delivered = await completeRead(f, live, replacement, 120)
  assert.deepEqual(fixture.calls.slice(prior), [
    { store: 'NB02', path: '/inventory/branches' },
    { store: 'HZ01', path: '/inventory/branches' },
  ])
  assert.deepEqual(
    observed.filter((row) => row.path.endsWith('/invocations')).map((row) => row.registration),
    [tool, replacement],
  )
  assert.equal(observed.filter((row) => row.discovery).length, 0)
  assert.ok(observed.some((row) => row.op === 'checkUse'))
  const balances = await accounts(f)
  assert.equal(balances.balance.heldE8, 0)
  assert.equal(balances.balance.spentE8, 172)
  const sent = fixture.calls.length
  await restore()
  assert.deepEqual(await f.ok(jobs + 'cancel', cancelAfterRetirement), cancelled)
  await blocked()
  await retiredSelection()
  const recovered = await lists()
  recovered(old, 'succeeded')
  recovered(live, 'succeeded')
  assert.deepEqual(recovered(stranded, 'cancelled'), cancelled)
  assert.deepEqual(await f.ok(jobs + 'read', { jobId: live.jobId }), delivered)
  assert.equal(observed.filter((row) => row.discovery).length, 0)
  assert.deepEqual(await accounts(f), balances)
  admin.permissions = rights
  await f.start()
  const partial = await f.ok(catalog + 'search', { ...query, requestId: 'source-offline' })
  assert.equal(partial.coverage, 'partial')
  assert.deepEqual(partial.items, [])
  offline = false
  const restored = await fixture.ok('readResult', { requestId: service.requestId }, 'reviewer')
  assert.equal(restored.state, 'retired')
  for (const fault of ['skipped-event', 'wrong-epoch']) {
    const lookup = () => f.ok(catalog + 'search', { ...query, requestId: fault })
    const page = await interrupt(t, fixture.s, 'events', lookup, (reply) => {
      if (fault === 'skipped-event') reply.events[0].sequence++
      else reply.sourceEpoch = 'x'.repeat(43)
      return reply
    })
    assert.equal(page.coverage, 'partial')
    assert.deepEqual(page.items, [])
    await blocked()
  }
  const fresh = await f.ok(catalog + 'search', { ...query, requestId: 'online' })
  assert.equal(fresh.coverage, 'complete')
  assert.deepEqual(
    fresh.items.filter((item) => item.ref.id === tool.name).map((item) => item.ref.serviceVersion),
    [2],
  )
  const repair = catalog + 'repair'
  const status = await f.ok(repair, { action: 'status' })
  const result = await f.ok(repair, {
    action: 'rebuild',
    requestId: 'rebuild',
    reason: '恢复后核对确切版本',
    expectedRevision: status.revision,
  })
  assert.equal(result.invalid, 0)
  assert.equal(result.backlog, 0)
  assert.deepEqual(await f.ok(catalog + 'search', { ...query, requestId: 'rebuilt' }), fresh)
  await blocked()
  assert.deepEqual(await f.ok(jobs + 'read', { jobId: live.jobId }), delivered)
  assert.deepEqual(await accounts(f), balances)
  assert.equal(fixture.calls.length, sent)
  await verifyCancellation(t, fixture, active, replacement, balances, lists)
})
