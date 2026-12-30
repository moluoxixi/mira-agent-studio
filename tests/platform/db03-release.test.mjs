import { setTimeout as pause } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  agents,
  agentId,
  allow,
  saveDraft,
  baseConfig,
  journey,
  candidate,
  publish,
  route,
} from './db03-journey.mjs'

test('T50 | tied drafts and releases use scoped, revision-bound pages and filter active releases before limiting', async (t) => {
  const { f, provider } = await journey(t, {
    requireTests: false,
    setup(f) {
      allow(f, 'reader', 'agents', 'list save')
      f.config.tenants[1].members[0].permissions.push('agents.list', 'agents.save')
    },
  })
  const path = agents + 'list'
  const probes = provider.calls.length
  const drafts = { kind: 'drafts' }
  const versions = { kind: 'versions' }
  const active = { ...versions, state: 'active' }
  assert.deepEqual(await f.ok(path, drafts), { ...drafts, items: [] })
  await f.reject(403, 'FORBIDDEN', path, drafts, 'reviewer')
  for (const bad of [
    {},
    { kind: 'all' },
    { ...drafts, state: 'active' },
    { ...versions, state: 'withdrawn' },
    { ...versions, space: 'store' },
    { ...versions, order: 'version' },
    { ...versions, pageToken: '' },
    ...[-1, 0.5, '20', null, Number.MAX_SAFE_INTEGER + 1].map((pageSize) => ({ ...drafts, pageSize })),
  ])
    await f.reject(400, 'INVALID_REQUEST', path, bad)

  const create = (draftId, actor = 'admin', space = 'sales', agent = agentId) =>
    f.ok(
      '/api/action',
      { ...saveDraft, draftId, agentId: agent, requestId: 'add-' + draftId, config: { tools: [] } },
      actor,
      space,
    )
  const ids = Array.from({ length: 41 }, (_, i) => 'd' + String(41 - i).padStart(2, '0'))
  const published = []
  for (const draftId of ids) {
    const id = draftId === 'd21' ? 'other' : agentId
    const info = await candidate(f, { draftId, agentId: id, skip: true })
    const { version } = await publish(f, info)
    published.push({ agentId: id, version, reviewId: info.reviewId })
  }
  published.sort((a, b) => b.agentId.localeCompare(a.agentId) || b.version - a.version)
  const withdraw = ({ agentId, version }) =>
    f.ok(agents + 'withdraw', { agentId, expectedRevision: version, requestId: 'stop-' + agentId + version })
  for (const item of published.slice(0, 20)) await withdraw(item)
  await create('d41', 'southAdmin')
  await create('other-author', 'reader')
  await create('other-space', 'admin', 'store', 'shop')
  await create('archived')
  await f.ok('/api/action', { ...saveDraft, draftId: 'archived', requestId: 'edit', expectedRevision: 1 })
  await f.ok('/api/action', {
    action: 'agent.delete',
    agentId,
    draftId: 'archived',
    requestId: 'delete',
    expectedRevision: 2,
  })
  await f.stop()
  const ms = 1700000000123
  f.sql((db) => {
    db.prepare('UPDATE m_agent_draft SET changed_ms=?').run(ms)
    db.prepare('UPDATE m_agent_release SET published_ms=?').run(ms)
    const queries = readFileSync(join(f.dir, 'platform/v1/migrations/db03/release/statements.sql'), 'utf8')
    for (const [key, index, args] of [
      ['agent.drafts', 'ix_agent_draft_page', ['north', 'sales', 'admin', ms, 'd22', 21]],
      ['agent.versions', 'ix_agent_release_page', ['north', 'sales', 'active', ms, agentId, 22, 21]],
    ]) {
      const sql = queries.split('-- name: ' + key + '\n')[1].split('-- name: ')[0]
      const plan = db
        .prepare('EXPLAIN QUERY PLAN ' + sql)
        .all(...args)
        .map((row) => row.detail)
        .join(' | ')
      t.diagnostic(key + ' ' + plan)
      assert.ok(plan.includes(index))
      assert.doesNotMatch(plan, /TEMP B-TREE FOR ORDER BY/)
    }
  }, false)
  await f.start()
  for (const [actor, scope, expected] of [
    ['southAdmin', 'sales', 'd41'],
    ['reader', 'sales', 'other-author'],
    ['admin', 'store', 'other-space'],
  ]) {
    assert.deepEqual(
      (await f.ok(path, drafts, actor, scope)).items.map((row) => row.draftId),
      [expected],
    )
  }
  const collect = async (query, sizes) => {
    let pageToken, first
    const result = []
    for (const size of sizes) {
      const page = await f.ok(path, { ...query, pageToken })
      assert.equal(page.kind, query.kind)
      assert.equal(page.items.length, size)
      assert.deepEqual(
        Object.keys(page).sort(),
        page.nextPageToken ? ['items', 'kind', 'nextPageToken'] : ['items', 'kind'],
      )
      result.push(...page.items)
      pageToken = page.nextPageToken
      if (!first) first = pageToken
    }
    assert.equal(pageToken, undefined)
    return { result, first }
  }
  const draftPage = await collect(drafts, [20, 20, 1])
  assert.deepEqual(
    draftPage.result,
    ids.map((draftId) => ({
      agentId: draftId === 'd21' ? 'other' : agentId,
      draftId,
      revision: 1,
      sourceVersion: null,
      title: saveDraft.title,
      changedMs: ms,
    })),
  )
  const releasePage = await collect({ ...versions, pageSize: 0 }, [20, 20, 1])
  assert.deepEqual(
    releasePage.result,
    published.map((item, i) => ({
      ...item,
      title: saveDraft.title,
      state: i < 20 ? 'withdrawn' : 'active',
      publishedMs: ms,
    })),
  )
  const filtered = await collect(active, [20, 1])
  assert.deepEqual(filtered.result, releasePage.result.slice(20))
  const last = filtered.result.at(-1)
  const grant = await route(f, last.version, { agentId: last.agentId })
  assert.equal(grant.version, last.version)
  const token = draftPage.first
  for (const [query, pageToken, actor, scope] of [
    [drafts, token, 'southAdmin'],
    [drafts, token, 'reader'],
    [drafts, token, 'admin', 'store'],
    [versions, token],
    [drafts, releasePage.first],
    [active, releasePage.first],
    [versions, filtered.first],
    [drafts, token + 'a'],
  ])
    await f.reject(400, 'INVALID_REQUEST', path, { ...query, pageToken }, actor, scope)
  const prior = await f.ok(path, { ...versions, pageSize: 1 }, 'reader')
  const next = { ...versions, pageToken: prior.nextPageToken }
  assert.deepEqual((await f.ok(path, next, 'reader')).items, releasePage.result.slice(1, 21))
  const member = { spaceId: 'sales', actor: 'reader' }
  await f.ok('/api/v1/spaces/remove', { ...member, expectedRevision: 1, requestId: 'remove' })
  await f.reject(403, 'FORBIDDEN', path, next, 'reader', 'sales')
  await f.ok('/api/v1/spaces/add', { ...member, expectedRevision: 2, requestId: 'rejoin' })
  await f.reject(400, 'INVALID_REQUEST', path, next, 'reader', 'sales')
  assert.equal((await f.ok(path, versions, 'reader', 'sales')).items.length, 20)
  await withdraw(published[20])
  await f.reject(409, 'REVISION_CONFLICT', path, { ...active, pageToken: filtered.first })
  await f.ok('/api/action', { ...saveDraft, draftId: 'd01', expectedRevision: 1, requestId: 'reorder' })
  await f.reject(409, 'REVISION_CONFLICT', path, { ...drafts, pageToken: token })
  for (let i = 0; i < 60; i++) await create('new-' + i)
  assert.equal(
    (await collect({ ...drafts, pageSize: 101 }, [100, 1])).result[0].draftId.startsWith('new-'),
    true,
  )
  assert.equal(provider.calls.length, probes)
})

test('T50 | competing draft saves commit one revision, one body and one receipt and reject a stale replay', async (t) => {
  const { f } = await journey(t, { setup: (f) => allow(f, 'reader', 'agents', 'save') })
  await f.ok('/api/action', saveDraft)
  const key = { agentId, draftId: saveDraft.draftId }
  const attempts = ['window-a', 'window-b'].map((requestId) => ({
    ...saveDraft,
    requestId,
    expectedRevision: 1,
    config: { tools: [], prompt: requestId },
  }))
  await f.reject(403, 'FORBIDDEN', '/api/action', attempts[0], 'reader')
  await f.reject(404, 'NOT_VISIBLE', '/api/action', attempts[0], 'admin', 'store')
  const count = () =>
    f.sql((db) =>
      db
        .prepare(
          `SELECT
    (SELECT COUNT(*) FROM m_agent_draft WHERE tenant_id='north' AND draft_id='first') AS revisions,
    (SELECT COUNT(*) FROM m_audit_event WHERE tenant_id='north' AND action='agents.save') AS receipts,
    (SELECT COUNT(*) FROM m_tenant_content WHERE tenant_id='north' AND purpose='agent') AS bodies`,
        )
        .get(),
    )
  const before = count()
  const results = await Promise.all(attempts.map((body) => f.call('/api/action', body)))
  const winner = results.findIndex((r) => r.status === 200)
  assert.ok(winner >= 0)
  assert.deepEqual(results[1 - winner], { status: 409, body: { code: 'REVISION_CONFLICT' } })
  assert.equal(results[winner].body.revision, 2)
  const saved = attempts[winner]
  assert.deepEqual(await f.ok('/api/action', saved), results[winner].body)
  await f.reject(409, 'SUBMISSION_CONFLICT', '/api/action', { ...saved, title: 'different' })
  assert.deepEqual((await f.ok(agents + 'draft', key)).config, saved.config)
  const after = count()
  for (const field of ['revisions', 'receipts', 'bodies']) assert.equal(after[field], before[field] + 1)
  await f.ok('/api/action', { ...key, action: 'agent.delete', expectedRevision: 2, requestId: 'archive' })
  await f.reject(404, 'NOT_VISIBLE', '/api/action', saved)
  await f.reject(404, 'NOT_VISIBLE', '/api/action', { ...saved, requestId: 'after', expectedRevision: 2 })
  assert.deepEqual(await f.ok(agents + 'list', { kind: 'drafts' }), { kind: 'drafts', items: [] })
})

test('T25 + T10 | pinned isolated trial, revision fences, natural-person review and non-monotone release order', async (t) => {
  const { f, provider } = await journey(t)
  const draft = await f.ok('/api/action', saveDraft)
  assert.equal(draft.revision, 1)
  await f.reject(409, 'REVISION_CONFLICT', '/api/action', { ...saveDraft, requestId: 'stale' })
  await f.reject(403, 'FORBIDDEN', agents + 'draft', { agentId, draftId: 'first' }, 'reader')
  const selection = { agentId, draftId: 'first', expectedRevision: 1 }
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', {
    ...selection,
    requestId: 'no-trial',
    reserve: false,
  })
  const first = await candidate(f, { existing: true, reserve: true })
  assert.equal(first.reservedVersion, 1)
  const panel = (await f.ok(agents + 'reviewList', {}, 'reviewer')).items[0]
  assert.equal(panel.reviewId, first.reviewId)
  assert.deepEqual(panel.tools, [])
  assert.equal(panel.delivery, 'whole')
  assert.equal(panel.inventoryReviewers, 0)
  assert.equal(panel.votesCast, 0)
  assert.equal(panel.canDecide, true)
  assert.equal((await f.ok(agents + 'reviewList')).items[0].canDecide, false)
  assert.doesNotMatch(JSON.stringify(panel), /你是仓储复核员|connection_id|content_id/)
  await f.reject(403, 'FORBIDDEN', agents + 'reviewList', {}, 'reader')
  await f.reject(403, 'FORBIDDEN', agents + 'decide', {
    requestId: 'self',
    reviewId: first.reviewId,
    digest: first.digest,
    expectedRevision: 1,
    decision: 'approved',
  })
  const second = await candidate(f, { draftId: 'second', config: { ...baseConfig, prompt: '复核台账' } })
  assert.equal((await publish(f, second)).version, 2)
  assert.equal((await publish(f, first)).version, 1)
  assert.equal(provider.calls.length, 3)
  const stats = f.sql((db) =>
    db.prepare("SELECT count(*) n FROM m_test_allocation WHERE state='released'").get(),
  )
  assert.equal(stats.n, 2)
  const baseline = { agentId, draftId: 'base', requestId: 'base', expectedRevision: 0, version: 1 }
  await f.ok(agents + 'start', baseline)
  await f.ok(agents + 'rollback', { ...baseline, draftId: 'back', requestId: 'back', version: 2 })
  const diff = await f.ok(agents + 'diff', { agentId, before: 'base', after: 'back' })
  assert.ok(diff.changed.includes('prompt'))
  await f.reject(409, 'NO_ROUTE', agents + 'resolveRoute', { agentId }, 'reader')
})

test('T10 | sample fingerprints and delivery mode cannot reuse stale evidence', async (t) => {
  const { f } = await journey(t, { requireTests: false })
  const info = await candidate(f, { skip: true })
  assert.equal(info.verified, false)
  await publish(f, info)
  const sample = { id: 'check', question: '库存', required: true, contains: '核对' }
  const set = { agentId, samples: [sample], requestId: 'test-set', expectedRevision: 0 }
  await f.ok(agents + 'setSamples', set)
  const command = {
    agentId,
    draftId: 'first',
    expectedRevision: 1,
    sampleId: 'check',
    requestId: 'run-check',
  }
  const trial = await f.ok('/api/run', command)
  assert.equal(trial.state, 'verified')
  assert.deepEqual(await f.ok('/api/run', command), trial)
  await f.ok(agents + 'setSamples', {
    ...set,
    samples: [{ ...sample, question: '今日库存' }],
    requestId: 'changed',
    expectedRevision: 1,
  })
  const submit = { agentId, draftId: 'first', requestId: 'new', expectedRevision: 1, reserve: false }
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', submit)
  await f.ok('/api/action', {
    ...saveDraft,
    config: { ...baseConfig, delivery: 'stream' },
    requestId: 'stream',
    expectedRevision: 1,
  })
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', { ...submit, expectedRevision: 2 })
})

test('T11 + T26 | acceptance never expands fields and automatic routing never combines distinct payers', async (t) => {
  const { f } = await journey(t)
  const first = await publish(f, await candidate(f))
  const a = await route(f, first.version)
  const resolve = agents + 'resolveRoute'
  assert.equal((await f.ok(resolve, { agentId }, 'reader')).basisId, a.basisId)
  await f.reject(409, 'NO_ROUTE', resolve, { agentId }, 'reader', 'store')
  await f.reject(403, 'FORBIDDEN', '/api/v1/bindings/narrow', {
    basisId: a.basisId,
    requestId: 'wider',
    expectedRevision: a.revision,
    fields: ['text', 'files'],
  })
  const b = await route(f, first.version, { payer: 'source', key: 'other' })
  await f.reject(409, 'ROUTE_REQUIRED', resolve, { agentId }, 'reader')
  assert.equal((await f.ok(resolve, { agentId, basisId: b.basisId }, 'reader')).payer, 'source')
  const titles = () => f.ok(agents + 'available', { basisIds: [b.basisId] }, 'reader')
  assert.equal((await titles()).items[0].basisId, b.basisId)
  await f.ok('/api/v1/grants/revoke', {
    requestId: 'close',
    basisId: b.basisId,
    expectedRevision: b.revision,
  })
  assert.deepEqual(await titles(), { items: [] })
  assert.equal((await f.ok(resolve, { agentId }, 'reader')).basisId, a.basisId)
  const next = await publish(f, await candidate(f, { draftId: 'next' }))
  const d = await route(f, next.version)
  await f.ok('/api/v1/deployments/setDefault', {
    requestId: 'default',
    basisId: a.basisId,
    expectedRevision: 0,
  })
  await f.ok('/api/v1/deployments/pilot', {
    requestId: 'pilot',
    basisId: d.basisId,
    expectedRevision: 0,
    members: ['reader'],
    expiresMs: Date.now() + 60000,
  })
  assert.equal((await f.ok(resolve, { agentId }, 'reader')).version, 2)
  assert.equal((await f.ok(resolve, { agentId })).version, 1)
})

test('T25 | editor suggests only authorized defaults and keeps the draft incomplete', async (t) => {
  const { f } = await journey(t)
  const path = agents + 'options'
  await f.reject(403, 'FORBIDDEN', path, { agentId }, 'reader')
  await f.ok('/api/v1/models/setDefault', {
    id: 'basic',
    expectedRevision: 1,
    requestId: 'choose',
    settingsRevision: 1,
  })
  const options = await f.ok(path, { agentId })
  assert.deepEqual(options.models, [{ id: 'basic', version: 1, preferred: true }])
  assert.deepEqual(options.environments, [
    { environmentId: 'stock', suiteId: 'E3', revision: 1, preferred: true },
  ])
  assert.equal(JSON.stringify(options).includes('connection'), false)
  await f.ok('/api/action', { ...saveDraft, config: { tools: [] } })
  const input = { agentId, draftId: 'first' }
  assert.deepEqual((await f.ok(agents + 'draft', input)).config, { tools: [] })
  await f.reject(409, 'INCOMPLETE_DRAFT', '/api/run', {
    ...input,
    expectedRevision: 1,
    requestId: 'empty',
    question: '测试',
  })
  await f.ok('/api/v1/models/disable', { id: 'basic', expectedRevision: 1, requestId: 'disable' })
  assert.deepEqual((await f.ok(path, { agentId })).models, [])
})

test('T26 | a renewed pilot has its own membership and stays pinned to the approved baseline', async (t) => {
  const members = Array.from({ length: 100 }, (_, i) => 'member-' + i)
  const { f } = await journey(t, {
    requireTests: false,
    setup(f) {
      const company = f.config.tenants[0]
      for (const actor of members) {
        company.members.push({
          actor,
          space: 'sales',
          permissions: ['jobs.submit', 'models.use'],
          node: false,
        })
        company.spaces[0].members.push(actor)
      }
    },
  })
  const baseline = await route(f, (await publish(f, await candidate(f, { skip: true }))).version)
  const target = await route(
    f,
    (await publish(f, await candidate(f, { draftId: 'next', skip: true }))).version,
  )
  const path = '/api/v1/deployments/'
  await f.ok(path + 'setDefault', { requestId: 'base', basisId: baseline.basisId, expectedRevision: 0 })
  const pilot = {
    basisId: target.basisId,
    requestId: 'too-many',
    expectedRevision: 0,
    members: ['reader', ...members],
    expiresMs: Date.now() + 60000,
  }
  await f.reject(400, 'INVALID_REQUEST', path + 'pilot', pilot)
  await f.reject(403, 'FORBIDDEN', path + 'pilot', { ...pilot, requestId: 'machine', members: ['node'] })
  const end = Date.now() + 2200
  const first = await f.ok(path + 'pilot', {
    ...pilot,
    requestId: 'pilot',
    members: ['reader', ...members.slice(1)],
    expiresMs: end,
  })
  assert.equal(first.revision, 1)
  assert.equal((await f.ok(agents + 'resolveRoute', { agentId }, 'reader')).version, 2)
  await f.reject(409, 'PILOT_EXISTS', path + 'pilot', { ...pilot, requestId: 'concurrent', members })
  await pause(Math.max(0, end - Date.now() + 20))
  assert.equal((await f.ok(agents + 'resolveRoute', { agentId }, 'reader')).version, 1)
  const next = await f.ok(path + 'pilot', {
    ...pilot,
    requestId: 'later',
    expectedRevision: 1,
    members: ['admin'],
  })
  assert.equal(next.revision, 2)
  assert.equal((await f.ok(agents + 'resolveRoute', { agentId })).version, 2)
  assert.equal((await f.ok(agents + 'resolveRoute', { agentId }, 'reader')).version, 1)
  await f.ok('/api/v1/grants/revoke', {
    requestId: 'withdraw',
    basisId: baseline.basisId,
    expectedRevision: baseline.revision,
  })
  await f.reject(409, 'NO_ROUTE', agents + 'resolveRoute', { agentId })
})

test('T11 | personal authorization works without a business space and does not grant the recipient admin rights', async (t) => {
  const { f } = await journey(t, {
    requireTests: false,
    setup(f) {
      allow(f, 'reader', 'bindings', 'list accept narrow withdraw')
      allow(f, 'reader', 'deployments', 'activate setDefault list')
    },
  })
  const version = await publish(f, await candidate(f, { skip: true }))
  const path = await route(f, version.version, { targetKind: 'member', target: 'reader', receiver: 'reader' })
  const selection = await f.ok(
    agents + 'resolveRoute',
    { agentId, basisId: path.basisId },
    'reader',
    '@personal',
  )
  assert.equal(selection.targetKind, 'member')
  await f.reject(
    403,
    'FORBIDDEN',
    '/api/v1/deployments/setDefault',
    { requestId: 'personal', expectedRevision: 0, basisId: path.basisId },
    'reader',
    '@personal',
  )
  await f.reject(
    409,
    'NO_ROUTE',
    agents + 'resolveRoute',
    { agentId, basisId: path.basisId },
    'admin',
    '@personal',
  )
})

test('T11 | one authorization at a time, preview is counts only and a cancelled request cannot be approved', async (t) => {
  const { f } = await journey(t, { capabilities: ['jobs'] })
  const { version } = await publish(f, await candidate(f))
  const grants = '/api/v1/grants/'
  const pending = await f.ok(grants + 'issue', {
    requestId: 'pending',
    expectedRevision: 0,
    agentId,
    version,
    targetKind: 'space',
    target: 'sales',
    purpose: 'chat',
    fields: ['text'],
    payer: 'consumer',
    expiresMs: Date.now() + 120000,
  })
  const request = { basisId: pending.basisId, expectedRevision: 1 }
  await f.reject(403, 'FORBIDDEN', grants + 'approve', {
    ...request,
    requestId: 'self-review',
    digest: pending.digest,
  })
  const path = await route(f, version)
  const other = await route(f, version, { target: 'store', key: 'another' })
  const { basisId } = path
  const submitted = await f.ok(
    '/api/jobs',
    { basisId, submissionId: 'only', agentId, text: '个人信息不应出现在影响预览中' },
    'reader',
  )
  const preview = await f.ok(grants + 'impact', { basisId })
  assert.equal(preview.sessions, 1)
  assert.equal(preview.unfinishedJobs, 1)
  assert.equal((await f.ok(grants + 'impact', { basisId: other.basisId })).sessions, 0)
  assert.doesNotMatch(JSON.stringify(preview), /个人信息|reader|jobId|sessionId/)
  await f.reject(403, 'FORBIDDEN', grants + 'impact', { basisId }, 'admin', 'store')
  await f.ok(
    '/api/v1/jobs/cancel',
    { requestId: 'cancel', jobId: submitted.jobId, expectedRevision: submitted.revision },
    'reader',
  )
  assert.equal((await f.ok(grants + 'impact', { basisId })).unfinishedJobs, 0)
  const cancel = await f.ok(grants + 'revoke', { ...request, requestId: 'cancel-grant' })
  assert.equal(cancel.state, 'revoked')
  await f.reject(
    409,
    'REVISION_CONFLICT',
    grants + 'approve',
    { ...request, requestId: 'after', digest: pending.digest },
    'reviewer',
  )
})

const editorTrial = {
  agentId,
  draftId: 'first',
  expectedRevision: 1,
  question: '核对库存',
  requestId: 'editor-trial',
}
async function trialStream(f, accept = 'text/event-stream', input = editorTrial) {
  const response = await fetch(f.base + '/api/run', {
    method: 'POST',
    headers: { ...f.headers(), Accept: accept },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15000),
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type').split(';')[0], accept)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  return {
    cancel: () => reader.cancel().catch(() => {}),
    async next() {
      for (;;) {
        if (buffer.includes('\n')) {
          const pos = buffer.indexOf('\n'),
            line = buffer.slice(0, pos)
          buffer = buffer.slice(pos + 1)
          if (line && !line.startsWith('event:')) return JSON.parse(line.replace(/^data: /, ''))
          continue
        }
        const { value, done } = await reader.read()
        if (done) return null
        buffer += value
      }
    },
  }
}
function allocation(f, runId) {
  return f.sql((db) =>
    db
      .prepare(
        'SELECT t.state AS result,t.proof_id AS proof,a.state AS allocation FROM m_test_run t JOIN m_test_allocation a USING(tenant_id,run_id) WHERE t.run_id=?',
      )
      .get(runId),
  )
}
const receiptPath = agents + 'trialReceipt'
test('T10 | editor SSE shows partial output before completion, confirms delivery once and never creates a job', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  await f.ok('/api/action', { ...saveDraft, config: { ...baseConfig, delivery: 'stream' } })
  const gate = Promise.withResolvers()
  provider.state.parts = ['已查🔎', '库存']
  provider.state.partial = async (index) => {
    if (index === 0) await gate.promise
  }
  let stream, runId
  try {
    stream = await trialStream(f)
    const start = await stream.next()
    runId = start.runId
    assert.deepEqual(start, { type: 'started', runId, delivery: 'stream' })
    assert.deepEqual(await stream.next(), { type: 'snapshot', runId, answer: '已查🔎' })
    assert.equal(allocation(f, runId).allocation, 'held')
  } finally {
    gate.resolve()
  }
  let ready = await stream.next()
  while (ready.type === 'snapshot') ready = await stream.next()
  assert.equal(ready.type, 'receipt')
  assert.equal(ready.answer, '已查🔎库存')
  assert.equal(ready.runId, runId)
  const ack = { runId, receiptId: ready.receiptId }
  await f.reject(404, 'NOT_VISIBLE', receiptPath, ack, 'reader')
  await f.reject(404, 'NOT_VISIBLE', receiptPath, { ...ack, runId: 'other' })
  assert.equal(allocation(f, runId).result, 'pending')
  assert.deepEqual(await f.ok(receiptPath, ack), { runId, received: true })
  const done = await stream.next()
  assert.deepEqual(done, {
    type: 'result',
    result: { runId, answer: ready.answer, delivery: 'stream', state: 'verified' },
  })
  assert.equal(await stream.next(), null)
  assert.equal(allocation(f, runId).allocation, 'released')
  assert.deepEqual(await f.ok('/api/run', editorTrial), done.result)
  assert.equal(provider.calls.length, 2)
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) n FROM m_job').get().n),
    0,
  )
})
test('T10 | whole answer withheld until complete, closed editor leaves no proof or reserved trial', async (t) => {
  const { f, provider } = await journey(t)
  await f.ok('/api/action', saveDraft)
  const trial = await trialStream(f, 'application/x-ndjson')
  const { runId, delivery } = await trial.next()
  assert.equal(delivery, 'whole')
  const ready = await trial.next()
  assert.equal(ready.type, 'receipt')
  assert.equal(ready.answer, provider.state.response)
  await trial.cancel()
  for (let i = 0; i < 125 && allocation(f, runId).result === 'pending'; i++) await pause(100)
  assert.deepEqual({ ...allocation(f, runId) }, { result: 'failed', proof: null, allocation: 'released' })
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', {
    agentId,
    draftId: 'first',
    expectedRevision: 1,
    requestId: 'no-proof',
    reserve: false,
  })
  assert.deepEqual(await f.ok('/api/run', editorTrial), { runId, delivery, state: 'failed' })
  assert.equal(provider.calls.length, 2)
})
test('T10 | control restart cannot turn an unacknowledged interactive trial into evidence', async (t) => {
  const { f, provider } = await journey(t)
  await f.ok('/api/action', saveDraft)
  const trial = await trialStream(f)
  const { runId } = await trial.next()
  const ready = await trial.next()
  assert.equal(ready.type, 'receipt')
  await f.start()
  await trial.cancel()
  await f.reject(404, 'NOT_VISIBLE', receiptPath, { runId, receiptId: ready.receiptId })
  assert.deepEqual({ ...allocation(f, runId) }, { result: 'failed', proof: null, allocation: 'released' })
  assert.equal((await f.ok('/api/run', editorTrial)).state, 'failed')
  assert.equal(provider.calls.length, 2)
})

test('T10 | readiness reports missing mandatory samples, alternate delivery cannot prove a different mode', async (t) => {
  const { f, provider } = await journey(t)
  await f.ok('/api/action', saveDraft)
  const selection = { agentId, draftId: 'first', expectedRevision: 1 }
  const path = agents + 'readiness'
  await f.reject(403, 'FORBIDDEN', path, selection, 'reader')
  await f.reject(409, 'REVISION_CONFLICT', path, { ...selection, expectedRevision: 2 })
  const empty = {
    draftRevision: 1,
    sampleRevision: 0,
    delivery: 'whole',
    verified: false,
    needsTrial: true,
    missingRequired: 0,
  }
  assert.deepEqual(await f.ok(path, selection), empty)
  const sample = { id: 'first', question: '库存', contains: '核对', required: true }
  await f.ok(agents + 'setSamples', {
    agentId,
    samples: [sample, { ...sample, id: 'second', question: '第二题', required: false }],
    requestId: 'samples',
    expectedRevision: 0,
  })
  assert.deepEqual(await f.ok(path, selection), { ...empty, sampleRevision: 1, missingRequired: 1 })
  const input = {
    ...selection,
    requestId: 'stream',
    delivery: 'stream',
    sampleId: 'first',
    expectedSampleRevision: 1,
  }
  const callsBefore = provider.calls.length
  await f.reject(409, 'SAMPLE_SET_CHANGED', '/api/run', {
    ...input,
    requestId: 'stale',
    expectedSampleRevision: 0,
  })
  assert.equal(provider.calls.length, callsBefore)
  const stream = await f.ok('/api/run', input)
  assert.equal(stream.state, 'verified')
  assert.equal(stream.delivery, 'stream')
  assert.equal(provider.calls.at(-1).request.stream, true)
  assert.deepEqual(await f.ok(path, selection), { ...empty, sampleRevision: 1, missingRequired: 1 })
  await f.reject(409, 'TEST_REQUIRED', agents + 'submit', {
    ...selection,
    requestId: 'other-mode',
    reserve: false,
  })
  await f.ok('/api/run', { ...input, requestId: 'whole', delivery: 'whole' })
  assert.deepEqual(await f.ok(path, selection), {
    ...empty,
    sampleRevision: 1,
    verified: true,
    needsTrial: false,
  })
  await f.reject(409, 'SAMPLE_SET_CHANGED', agents + 'submit', {
    ...selection,
    requestId: 'old-submit',
    reserve: true,
    expectedSampleRevision: 0,
  })
  assert.equal(provider.calls.length, 3)
  assert.equal((await f.ok(agents + 'reviewList')).items.length, 0)
})

test('T22 | editor binds live shared roles and referenced skills by local ID without copying the source', async (t) => {
  const { f } = await journey(t)
  const store = (url, data) => f.ok(url, data, 'admin', 'store')
  const choices = async () => (await store(agents + 'options', { agentId })).received
  const catalog = '/api/v1/catalog/'
  await f.ok('/api/v1/souls/import', {
    id: 'auditor',
    title: '复核员',
    expectedRevision: 0,
    requestId: 'role',
    body: '私有角色指令',
    overwrite: false,
  })
  await f.ok('/api/v1/skills/save', {
    requestId: 'skill',
    id: 'stock',
    title: '核对',
    expectedRevision: 0,
    requirements: { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items: [] },
    manifest: '---\nname: stock\ndescription: 账本\n---\n内部台账',
    files: [],
    deleted: [],
  })
  async function offer(kind, id, mode) {
    await f.ok('/api/v1/' + kind + 's/publish', { requestId: kind + '-publish', id, expectedRevision: 1 })
    const { itemId, digest } = await f.ok(catalog + 'submit', {
      kind,
      id,
      mode,
      version: 1,
      target: 'store',
      expiresMs: Date.now() + 600000,
      expectedRevision: 0,
      requestId: kind + '-submit',
      portable: [],
    })
    await f.ok(
      catalog + 'review',
      { itemId, digest, decision: 'approved', expectedRevision: 1, requestId: kind + '-review' },
      'reviewer',
    )
    assert.equal(
      (await choices()).some((item) => item.kind === kind),
      false,
    )
    const { localId } = await store(catalog + 'accept', {
      itemId,
      digest,
      expectedRevision: 2,
      requestId: kind + '-accept',
    })
    const option = (await choices()).find((item) => item.kind === kind)
    assert.deepEqual(option, {
      id: localId,
      kind,
      mode,
      version: 1,
      title: kind === 'soul' ? '复核员' : '核对',
    })
    return { itemId, pin: { id: localId, version: 1 } }
  }
  const role = await offer('soul', 'auditor', 'shared')
  const skill = await offer('skill', 'stock', 'reference')
  assert.deepEqual((await f.ok(agents + 'options', { agentId: 'outside' })).received, [])
  const config = { soul: role.pin, skills: [skill.pin], tools: [] }
  const saved = await store('/api/action', { ...saveDraft, config })
  assert.equal(saved.revision, 1)
  const editor = await store(agents + 'draft', { agentId, draftId: 'first' })
  assert.deepEqual(editor.config, config)
  assert.doesNotMatch(JSON.stringify(editor), /私有角色指令|内部台账/)
  await f.ok(catalog + 'withdraw', { requestId: 'withdraw', itemId: skill.itemId, expectedRevision: 2 })
  assert.deepEqual(
    (await choices()).map((item) => item.id),
    [role.pin.id],
  )
  await f.reject(
    403,
    'FORBIDDEN',
    '/api/action',
    { ...saveDraft, requestId: 'edit', expectedRevision: 1, config },
    'admin',
    'store',
  )
})

test('T10 | a pending review survives refresh, two editor tabs cannot consume two reserved numbers', async (t) => {
  const { f } = await journey(t, { requireTests: false })
  await f.ok('/api/action', saveDraft)
  const selection = { agentId, draftId: 'first', expectedRevision: 1 }
  const send = (requestId) => f.call(agents + 'submit', { ...selection, requestId, reserve: true })
  const submissions = await Promise.all([send('left'), send('right')])
  const accepted = submissions.find((item) => item.status === 200)
  assert.equal(accepted.body.reservedVersion, 1)
  assert.deepEqual(
    submissions.find((item) => item !== accepted),
    { status: 409, body: { code: 'REVIEW_PENDING' } },
  )
  await f.start()
  const state = await f.ok(agents + 'readiness', selection)
  assert.deepEqual(state.review, accepted.body)
  const { reviewId, digest } = state.review
  await f.ok(agents + 'cancel', { reviewId, digest, requestId: 'withdraw', expectedRevision: 1 })
  assert.equal((await f.ok(agents + 'readiness', selection)).review, undefined)
  assert.equal((await send('again')).body.reservedVersion, 2)
})

test('T26 | a default switch leaves the named pilot intact, stale previews and changed bases need a new choice', async (t) => {
  const { f } = await journey(t, { requireTests: false, capabilities: ['jobs'] })
  const create = async (draftId) =>
    route(f, (await publish(f, await candidate(f, { draftId, skip: true }))).version)
  const [baseline, trial, next] = [await create('baseline'), await create('trial'), await create('another')]
  const path = '/api/v1/deployments/'
  const pick = (who) => f.ok(agents + 'resolveRoute', { agentId }, who)
  await f.ok(path + 'setDefault', { requestId: 'base', basisId: baseline.basisId, expectedRevision: 0 })
  const old = await pick('admin')
  const expiresMs = Date.now() + 120000
  await f.ok(path + 'pilot', {
    basisId: trial.basisId,
    requestId: 'pilot',
    expectedRevision: 0,
    members: ['reader'],
    expiresMs,
  })
  const offered = await pick('reader')
  await f.ok(path + 'setDefault', { requestId: 'new', basisId: next.basisId, expectedRevision: 1 })
  await f.start()
  assert.equal((await pick('reader')).version, trial.version)
  assert.equal((await pick('admin')).version, next.version)
  assert.deepEqual(offered.choice, { kind: 'pilot', revision: 1, expiresMs })
  assert.deepEqual((await pick('admin')).choice, { kind: 'default', revision: 2 })
  const submit = (selection) => ({
    agentId,
    basisId: selection.basisId,
    selection,
    submissionId: 'new-room',
    text: '回读库存',
  })
  await f.reject(409, 'ROUTE_CHANGED', '/api/jobs', submit(old))
  const turn = await f.ok('/api/jobs', submit(offered), 'reader')
  assert.equal(turn.selection.version, trial.version)
  assert.deepEqual(turn.selection.choice, offered.choice)
  await f.ok(
    '/api/v1/jobs/cancel',
    { requestId: 'stop', jobId: turn.jobId, expectedRevision: turn.revision },
    'reader',
  )
  // The same fields with a replacement revision cannot renew the old proof.
  await f.ok('/api/v1/bindings/narrow', {
    requestId: 'again',
    basisId: baseline.basisId,
    expectedRevision: baseline.revision,
    fields: ['text'],
  })
  await f.reject(409, 'NO_ROUTE', agents + 'resolveRoute', { agentId }, 'reader')
  assert.equal((await pick('admin')).version, next.version)
  await f.reject(
    409,
    'ROUTE_CHANGED',
    '/api/jobs',
    { sessionId: turn.sessionId, submissionId: 'ask', expectedRound: 1, text: '追问' },
    'reader',
  )
  const state = (await f.ok(path + 'list')).items.find((item) => item.basisId === trial.basisId)
  assert.equal(state.pilotPaused, true)
  assert.equal(state.pilot, undefined)
  assert.equal(
    (await f.ok(agents + 'resolveRoute', { agentId, basisId: trial.basisId }, 'reader')).choice,
    undefined,
  )
  await f.ok('/api/v1/bindings/narrow', {
    requestId: 'again-next',
    basisId: next.basisId,
    expectedRevision: next.revision,
    fields: ['text'],
  })
  await f.reject(409, 'NO_ROUTE', agents + 'resolveRoute', { agentId })
  assert.equal(
    (await f.ok(path + 'list')).items.find((item) => item.basisId === next.basisId).default,
    undefined,
  )
})

test('T11 | narrowing at the source never restores a recipient opt-out or changes a different grant', async (t) => {
  const { f } = await journey(t, {
    capabilities: ['jobs'],
    requireTests: false,
    setup(f) {
      allow(f, 'admin', 'grants', 'restrict')
    },
  })
  const { version } = await publish(f, await candidate(f, { skip: true }))
  const shared = { target: 'store', fields: ['text', 'tools', 'files'] }
  const first = await route(f, version, shared)
  const other = await route(f, version, { ...shared, key: 'untouched' })
  const toStore = (path, input) => f.ok('/api/v1/' + path, input, 'admin', 'store')
  const { revision } = await toStore('bindings/narrow', {
    basisId: first.basisId,
    expectedRevision: first.revision,
    fields: ['tools', 'text'],
    requestId: 'recipient',
  })
  const get = async () => (await f.ok(agents + 'available', {}, 'reader', 'store')).items
  const offer = (await get()).find((row) => row.basisId === first.basisId)
  const names = { basisIds: [first.basisId, 'missing'] }
  assert.deepEqual(await f.ok(agents + 'available', names, 'reader', 'store'), {
    items: [{ basisId: first.basisId, title: offer.title }],
  })
  assert.deepEqual(await f.ok(agents + 'available', names, 'reader'), { items: [] })
  assert.deepEqual(await f.ok(agents + 'available', { basisIds: [] }, 'reader', 'store'), { items: [] })
  for (const basisIds of [
    [first.basisId, first.basisId],
    [null],
    null,
    Array.from({ length: 101 }, (_, i) => 'b' + i),
  ])
    await f.reject(400, 'INVALID_REQUEST', agents + 'available', { basisIds }, 'reader', 'store')
  const change = {
    requestId: 'trim-tools',
    basisId: first.basisId,
    expectedRevision: revision,
    fields: ['files', 'text'],
  }
  const path = '/api/v1/grants/restrict'
  await f.reject(403, 'FORBIDDEN', path, change, 'admin', 'store')
  const preview = await f.ok('/api/v1/grants/impact', { basisId: first.basisId })
  assert.deepEqual(preview.fields, ['files', 'text', 'tools'])
  const result = await f.ok(path, change)
  assert.deepEqual(result.fields, ['files', 'text'])
  assert.deepEqual(await f.ok(path, change), result)
  await f.start()
  const options = await get()
  assert.deepEqual(options.find((row) => row.basisId === first.basisId).fields, ['text'])
  assert.deepEqual(options.find((row) => row.basisId === other.basisId).fields, ['files', 'text', 'tools'])
  await f.reject(
    409,
    'ROUTE_CHANGED',
    '/api/jobs',
    { agentId, basisId: first.basisId, selection: offer, submissionId: 'old', text: '查库存' },
    'reader',
    'store',
  )
  await f.reject(403, 'FORBIDDEN', path, {
    ...change,
    requestId: 'expand',
    expectedRevision: result.revision,
    fields: shared.fields,
  })
  await f.reject(409, 'REVISION_CONFLICT', path, { ...change, requestId: 'stale', fields: ['text'] })
  await f.reject(
    403,
    'FORBIDDEN',
    '/api/v1/bindings/narrow',
    {
      requestId: 'take-back',
      basisId: first.basisId,
      expectedRevision: result.revision,
      fields: ['text', 'files'],
    },
    'admin',
    'store',
  )
})

test('AI10/T59 | only exact reviewed bindings can be saved, strings, mixed lists, duplicates and 33 tools fail', async (t) => {
  const { f } = await journey(t, { requireTests: false })
  const { stockBinding } = await import('./db03-tool-samples.mjs')
  const tool = stockBinding('stock_lookup')
  const custom = {
    ...tool,
    name: 'other_service',
    serviceId: 'branches',
    parameters: [{ name: 'sku', choices: ['milk'] }],
  }
  const many = Array.from({ length: 33 }, (_, i) => ({
    ...custom,
    definitionDigest: String(i).padStart(43, 'A'),
  }))
  for (const [n, tools] of [
    undefined,
    ['stock_lookup'],
    [tool, 'submit_outbound'],
    [tool, tool],
    many,
    [{ ...tool, alias: 'stock' }],
    [{ ...tool, toolVersion: 0 }],
    [{ ...tool, policy: { ...tool.policy, effect: 'write' } }],
    [{ ...tool, required: [] }],
    [{ ...tool, fields: ['sku', 'sku'] }],
    [{ ...tool, forbidden: ['stock.submit'] }, stockBinding('submit_outbound')],
  ].entries())
    await f.reject(400, 'INVALID_REQUEST', '/api/action', {
      ...saveDraft,
      requestId: 'malformed-' + n,
      config: { ...baseConfig, tools },
    })
})

test('T61 | 技能缺少必需来源仍可存助手草稿，试跑前阻断，旧版引用不随新版放宽', async (t) => {
  const { f, provider } = await journey(t)
  const item = {
    id: 'available',
    version: 1,
    action: 'stock.read',
    effect: 'read',
    object: '库存',
    grain: '门店商品',
    scope: 'current',
    freshnessSeconds: 600,
    count: 1,
    required: true,
    allowManual: false,
    inputs: [{ name: 'store', source: 'user' }],
    outputs: [{ name: 'available', meaning: '可用量', unit: '件' }],
    forbidden: ['stock.submit'],
  }
  const skill = {
    requestId: 'requirements',
    id: 'stock',
    title: '补货建议',
    expectedRevision: 0,
    manifest: '---\nname: stock\ndescription: 补货建议\n---\n核验可用量。',
    requirements: { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items: [item] },
    files: [],
    deleted: [],
  }
  await f.ok('/api/v1/skills/save', skill)
  await f.ok('/api/v1/skills/publish', { requestId: 'stock', id: 'stock', expectedRevision: 1 })
  const config = { ...baseConfig, skills: [{ id: 'stock', version: 1 }] }
  await f.ok('/api/action', { ...saveDraft, config })
  const calls = provider.calls.length
  const trial = {
    agentId,
    draftId: saveDraft.draftId,
    expectedRevision: 1,
    question: '核对库存',
    requestId: 'blocked',
  }
  await f.reject(409, 'SKILL_REQUIREMENTS_MISSING', '/api/run', trial)
  await f.ok('/api/v1/skills/save', {
    ...skill,
    requestId: 'no-deps',
    expectedRevision: 1,
    requirements: { ...skill.requirements, items: [] },
  })
  await f.ok('/api/v1/skills/publish', { requestId: 'stock2', id: 'stock', expectedRevision: 2 })
  await f.reject(409, 'SKILL_REQUIREMENTS_MISSING', '/api/run', { ...trial, requestId: 'blocked2' })
  assert.equal(provider.calls.length, calls)
  await f.ok('/api/action', {
    ...saveDraft,
    config: { ...baseConfig, skills: [{ id: 'stock', version: 2 }] },
    requestId: 'replace',
    expectedRevision: 1,
  })
  await f.ok('/api/run', { ...trial, requestId: 'trial', expectedRevision: 2 })
  assert.equal(provider.calls.length, calls + 1)
})

import { accept, authoring, begin, creation, creationFixture, deliver, prepare } from './db03-creation.mjs'

test('T68 | 两店补货逐项采纳且禁止下单，改收件人后只重写交付说明，手写角色和私有标识不出站', async (t) => {
  const { f, read, provider } = await creationFixture(t)
  const { stockBinding } = await import('./db03-tool-samples.mjs')
  const { creationId } = begin
  const goal = '每天整理北店和南店近 30 个完整营业日的净销量与库存，禁止下单，任务不提交采购单'
  const suggestions = {
    title: '双店补货建议',
    prompt: '检查库存与净销量。',
    instructions: '列出需要补货的商品。',
  }
  const support = {
    questions: ['两个门店使用哪个时区？'],
    requirements: { schemaVersion: 1, vocabularyRevision: 1, confirmed: false, items: [] },
    samples: [{ question: '缺销量时可以先下单吗？', contains: '不能下单' }],
    resources: [{ kind: 'skill', query: '库存建议', reason: '按门店商品汇总净销量。' }],
  }
  provider.state.response = JSON.stringify({ ...suggestions, ...support })
  await f.ok(creation + 'start', { ...begin, goal, forbidden: '' })
  await f.ok(creation + 'generate', prepare)
  await f.ok(creation + 'generate', deliver)
  const ready = await read()
  assert.deepEqual(ready.suggestions, suggestions)
  assert.deepEqual(ready.support, support)
  assert.equal(ready.forbidden, '禁止下单\n不提交采购单')
  await f.ok(creation + 'accept', { ...accept, accepted: ['title', 'instructions'], rejected: ['prompt'] })
  const draft = () => f.ok(agents + 'draft', authoring)
  const initial = await draft()
  const { brief } = initial.config
  assert.equal(initial.config.prompt, undefined)
  assert.equal(brief.instructions, suggestions.instructions)
  assert.deepEqual(brief.source, { creationId, batch: 2 })
  assert.deepEqual(brief.questions, support.questions)
  assert.deepEqual(brief.schedule, 'pending')
  assert.ok(brief.restrictions.includes('procurement.fulfill'))
  assert.deepEqual((await f.ok(agents + 'samples', { agentId })).items, [])
  const save = (config, requestId, expectedRevision = 1) => ({
    ...saveDraft,
    requestId,
    expectedRevision,
    config,
  })
  await f.reject(409, 'CREATION_REVIEW_REQUIRED', '/api/run', {
    ...authoring,
    expectedRevision: 1,
    question: '试试',
    requestId: 'trial',
  })
  for (const [i, config] of [
    { tools: [] },
    { ...initial.config, brief: { ...brief, source: { creationId: 'another', batch: 2 } } },
    { ...initial.config, brief: { ...brief, restrictions: [], forbidden: '' } },
    { ...initial.config, tools: [stockBinding('purchase_fulfillment')] },
  ].entries())
    await f.reject(409, 'CREATION_RESTRICTION', '/api/action', save(config, 'reject-' + i))
  for (const [index, recipient] of [
    { actor: 'node', epoch: 1 },
    { actor: 'reader', epoch: 3 },
    { actor: 'southAdmin', epoch: 1 },
  ].entries())
    await f.reject(
      403,
      'FORBIDDEN',
      '/api/action',
      save({ ...initial.config, brief: { ...brief, recipient } }, 'recipient-' + index),
    )
  await f.ok('/api/v1/souls/import', {
    id: 'handwritten',
    title: '手写角色',
    requestId: 'manual',
    body: '手写私有角色原文',
    overwrite: false,
    expectedRevision: 0,
  })
  await f.ok('/api/v1/souls/publish', { id: 'handwritten', requestId: 'publish', expectedRevision: 1 })
  const { prompt, ...rest } = baseConfig
  const config = {
    ...rest,
    soul: { id: 'handwritten', version: 1 },
    brief: { ...brief, questions: [], schedule: 'manual', recipient: { actor: 'reader', epoch: 1 } },
  }
  await f.ok('/api/action', save(config, 'manual'))
  await f.reject(409, 'REVISION_CONFLICT', '/api/action', save(config, 'conflict'))
  const current = { ...config, brief: { ...config.brief, recipient: { actor: 'reviewer', epoch: 1 } } }
  await f.ok('/api/action', save(current, 'recipient', 2))
  await f.ok(creation + 'revise', {
    creationId,
    requestId: 'timezone',
    expectedRevision: 4,
    draftRevision: 3,
    goal: '两店按北京时间，以近 30 个完整营业日净销量为准。',
    forbidden: '',
  })
  assert.match((await read()).forbidden, /禁止下单/)
  const instructions = '按门店和商品列出建议，面向值班复核人员。'
  provider.state.response = JSON.stringify({ ...suggestions, instructions })
  await f.ok(creation + 'generate', {
    ...prepare,
    requestId: 'again',
    expectedRevision: 5,
    focus: 'instructions',
  })
  await f.ok(creation + 'generate', { ...deliver, requestId: 'again-send', expectedRevision: 6, batch: 6 })
  assert.deepEqual((await read()).suggestions, { instructions })
  await f.ok(creation + 'accept', {
    ...accept,
    requestId: 'accept2',
    batch: 6,
    expectedRevision: 7,
    draftRevision: 3,
    accepted: ['instructions'],
  })
  await f.start()
  assert.deepEqual((await draft()).config, {
    ...current,
    brief: { ...current.brief, instructions, source: { creationId, batch: 6 } },
  })
  assert.equal((await read()).state, 'completed')
  assert.doesNotMatch(JSON.stringify(provider.calls), /手写私有角色原文|handwritten|reviewer|reader/)
  assert.equal(provider.calls.length, 3)
  assert.deepEqual((await f.ok(agents + 'reviewList')).items, [])
  // Rejecting a focused alternative must leave the earlier confirmation intact.
  provider.state.response = JSON.stringify({ instructions: '弃用这个版本。' })
  await f.ok(creation + 'generate', {
    ...prepare,
    requestId: 'alternative',
    expectedRevision: 8,
    focus: 'instructions',
  })
  await f.ok(creation + 'generate', {
    ...deliver,
    requestId: 'alternative-send',
    expectedRevision: 9,
    batch: 9,
  })
  assert.equal((await read()).suggestions.instructions, '弃用这个版本。')
  await f.ok(creation + 'accept', {
    ...accept,
    requestId: 'reject3',
    batch: 9,
    expectedRevision: 10,
    draftRevision: 4,
    accepted: [],
    rejected: ['instructions'],
  })
  assert.ok((await read()).confirmed.includes('instructions'))
  await f.ok(creation + 'generate', { ...prepare, requestId: 'general', expectedRevision: 11 })
  await f.ok(creation + 'generate', {
    ...deliver,
    requestId: 'general-send',
    expectedRevision: 12,
    batch: 12,
  })
  assert.equal((await read()).state, 'completed')
  assert.equal((await draft()).config.brief.instructions, instructions)
  provider.state.response = JSON.stringify({ title: '只返回了名称' })
  await f.ok(creation + 'generate', {
    ...prepare,
    requestId: 'missing-field',
    expectedRevision: 13,
    focus: 'instructions',
  })
  await f.ok(creation + 'generate', {
    ...deliver,
    requestId: 'missing-send',
    expectedRevision: 14,
    batch: 14,
  })
  assert.equal((await read()).state, 'failed')
  assert.ok((await read()).confirmed.includes('instructions'))
})

test('T68 | 文本任务不强制推荐工具，模型不能写收件人、已确认依赖、调度或能力标识', async (t) => {
  const { f, provider, read } = await creationFixture(t)
  await f.ok(creation + 'start', { ...begin, goal: '帮忙润色文字', forbidden: '' })
  const suggestion = { title: '文稿校正', prompt: '逐句润色文字。' }
  let expectedRevision = 1
  for (const bad of [
    { recipient: 'admin' },
    { schedule: 'daily' },
    { tools: [] },
    { resources: [{ kind: 'tool', query: '下单', reason: '必要', id: 'private' }] },
    { requirements: { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items: [] } },
    { samples: [{ question: '触发', contains: '提交', required: true }] },
    { instructions: 'a'.repeat(2001) },
    { questions: [''] },
    { questions: ['重复', '重复'] },
    undefined,
  ]) {
    provider.state.response = JSON.stringify({ ...suggestion, ...bad })
    await f.ok(creation + 'generate', {
      ...prepare,
      requestId: 'prepare' + expectedRevision,
      expectedRevision,
    })
    expectedRevision++
    await f.ok(creation + 'generate', {
      ...deliver,
      requestId: 'deliver' + expectedRevision,
      expectedRevision,
      batch: expectedRevision,
    })
    expectedRevision++
    assert.equal((await read()).state, bad ? 'failed' : 'ready')
  }
  await f.ok(creation + 'accept', {
    ...accept,
    accepted: ['title', 'prompt'],
    expectedRevision,
    batch: expectedRevision - 1,
  })
  const { config } = await f.ok(agents + 'draft', authoring)
  assert.equal(config.prompt, suggestion.prompt)
  assert.equal(config.brief.schedule, 'manual')
  assert.deepEqual(config.tools, [])
  assert.deepEqual(config.brief.restrictions, [])
  await f.reject(409, 'CREATION_RESTRICTION', '/api/action', {
    ...saveDraft,
    agentId: 'forged',
    draftId: 'forged',
    config,
  })
})

test('T68 | 角色和职责互斥，名称与正文边界，两个协作者可保存，第三个和继承禁令的读操作拒绝', async (t) => {
  const { creationGrant, advice } = await import('./db03-creation.mjs')
  const { readyRelease } = await import('./db03-journey.mjs')
  const { startEnterprise } = await import('./db03-enterprise-fixture.mjs')
  const { stockBinding } = await import('./db03-tool-samples.mjs')
  const { f, provider } = await journey(t, {
    capabilities: ['jobs', 'collaboration', 'enterprise', 'creation'],
    async setup(f) {
      await startEnterprise(t, f)
      allow(f, 'admin', 'creation', 'start read generate accept')
      for (const actor of ['admin', 'reader']) allow(f, actor, 'agents.collab', 'list read')
    },
  })
  async function helper(id, tools = []) {
    const release = await readyRelease(f, {
      agentId: id,
      draftId: id,
      key: id,
      purpose: 'delegate',
      fields: tools.length ? ['text', 'delegate', 'tools', 'inventory'] : ['text', 'delegate'],
      config: { ...baseConfig, tools },
    })
    return { agentId: id, basisId: release.basisId, version: release.version, required: true }
  }
  const first = await helper('first-review')
  const second = await helper('second-review')
  const inventory = await helper('stock-review', [stockBinding('stock_lookup')])
  const prompt = '文'.repeat(6000)
  const form = {
    ...saveDraft,
    title: '稿'.repeat(100),
    config: { ...baseConfig, prompt, collaborators: [first, second] },
  }
  await f.ok('/api/action', form)
  for (const [i, bad] of [
    { title: form.title + '稿' },
    { config: { ...form.config, prompt: prompt + '文' } },
    { config: { ...form.config, soul: { id: 'soul', version: 1 } } },
    { config: { ...form.config, collaborators: [first, second, inventory] } },
  ].entries())
    await f.reject(400, 'INVALID_REQUEST', '/api/action', {
      ...form,
      ...bad,
      requestId: 'bad-' + i,
      expectedRevision: 1,
    })
  await f.ok('/api/v1/connections/grant', {
    ...creationGrant,
    requestId: 'grant-creation',
    expectedRevision: 0,
    expiresMs: Date.now() + 3600000,
  })
  provider.state.response = JSON.stringify(advice)
  await f.ok(creation + 'start', {
    ...begin,
    forbidden: '禁止查询库存',
    draft: { ...begin.draft, revision: 1 },
  })
  await f.ok(creation + 'generate', prepare)
  await f.ok(creation + 'generate', deliver)
  await f.ok(creation + 'accept', { ...accept, draftRevision: 1 })
  const { config } = await f.ok(agents + 'draft', authoring)
  assert.deepEqual(config.collaborators, [first, second])
  assert.equal(config.prompt, prompt)
  await f.reject(409, 'CREATION_RESTRICTION', '/api/action', {
    ...form,
    requestId: 'indirect',
    expectedRevision: 2,
    config: { ...config, collaborators: [inventory] },
  })
  assert.equal((await f.ok(agents + 'draft', authoring)).revision, 2)
})

test('T68 | 无差异返回可重新匹配，尚待处理的建议、未发送、费用未知或取消时不可生成方案', async (t) => {
  const { creationGrant } = await import('./db03-creation.mjs')
  const { f, provider } = await journey(t, {
    capabilities: ['creation', 'catalog', 'capabilities'],
    setup(f) {
      allow(f, 'admin', 'creation', 'start read generate accept cancel match plan')
      allow(f, 'admin', 'capabilities', 'describe search')
    },
  })
  const { creationId } = begin
  await f.ok('/api/v1/connections/grant', {
    ...creationGrant,
    requestId: 'grant-creation',
    expectedRevision: 0,
    expiresMs: Date.now() + 3600000,
  })
  await f.ok('/api/action', saveDraft)
  await f.ok(creation + 'start', { ...begin, draft: { ...begin.draft, revision: 1 } })
  const request = (expectedRevision) => ({
    creationId,
    requestId: 'match' + expectedRevision,
    expectedRevision,
    query: '文字',
    maxCostE8: 0,
    requirements: { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items: [] },
  })
  const deny = (revision) => f.reject(409, 'REVISION_CONFLICT', creation + 'match', request(revision))
  provider.state.response = JSON.stringify({ title: saveDraft.title, prompt: baseConfig.prompt })
  await f.ok(creation + 'generate', prepare)
  await deny(2)
  await f.ok(creation + 'generate', deliver)
  assert.equal((await f.ok(creation + 'read', { creationId })).state, 'completed')
  const plan = await f.ok(creation + 'match', request(3))
  assert.equal(plan.state, 'ready')
  assert.equal(plan.calls, 0)
  assert.deepEqual(await f.ok(creation + 'plan', { creationId }), plan)
  provider.state.response = JSON.stringify({ title: '新建议' })
  await f.ok(creation + 'generate', { ...prepare, requestId: 'prepare4', expectedRevision: 3 })
  await f.ok(creation + 'generate', { ...deliver, requestId: 'deliver4', expectedRevision: 4, batch: 4 })
  assert.equal((await f.ok(creation + 'read', { creationId })).state, 'ready')
  await deny(5)
  provider.state.response = null
  await f.ok(creation + 'generate', { ...prepare, requestId: 'prepare6', expectedRevision: 5 })
  await f.ok(creation + 'generate', { ...deliver, requestId: 'deliver6', expectedRevision: 6, batch: 6 })
  assert.equal((await f.ok(creation + 'read', { creationId })).state, 'unknown')
  await deny(7)
  await f.ok(creation + 'cancel', { creationId, requestId: 'cancel', expectedRevision: 7 })
  await deny(8)
})

import { upgradeScenario, upgradePath } from './db03-upgrades.mjs'

test('T71 | 同一来源影响三个助手，忽略一个并断线恢复两稿，保留来源、试跑门槛和原默认与试点', async (t) => {
  const gateway = []
  const {
    f,
    list,
    begin,
    advance,
    send,
    publish: upgrade,
    live,
    frozen,
  } = await upgradeScenario(t, {
    agents: ['clerk', 'desk', 'salesperson'],
    observe(path, body) {
      if (path.endsWith('/onboarding')) gateway.push(body.op)
    },
  })
  const source = live.clerk
  const target = await candidate(f, { agentId, draftId: 'trial-route', config: baseConfig })
  const trial = await route(f, (await publish(f, target)).version, {
    key: 'trial-route',
    fields: ['text', 'tools'],
  })
  await f.ok('/api/v1/deployments/setDefault', {
    requestId: 'pin-default',
    basisId: source.basisId,
    expectedRevision: 0,
  })
  await f.ok('/api/v1/deployments/pilot', {
    requestId: 'pin-pilot',
    basisId: trial.basisId,
    expectedRevision: 0,
    members: ['reader'],
    expiresMs: Date.now() + 180000,
  })
  const routeOf = (actor) => f.ok(agents + 'resolveRoute', { agentId }, actor)
  const before = await Promise.all(['admin', 'reader'].map(routeOf))
  assert.equal(before[0].basisId, source.basisId)
  assert.equal(before[1].basisId, trial.basisId)
  assert.deepEqual((await list()).items, [])
  await upgrade(undefined, 0, { connectionId: 'coast', serviceId: 'coastal' })
  assert.deepEqual((await list()).items, [])
  const replacement = await upgrade()
  const page = await list()
  assert.deepEqual(
    page.items.map((x) => x.key.agentId),
    ['clerk', 'desk', 'salesperson'],
  )
  assert.equal(new Set(page.items.map((x) => x.key.eventId)).size, 1)
  assert.ok(
    page.items.every((x) => x.service.from === 1 && x.service.to === 2 && x.difference === 'compatible'),
  )
  assert.deepEqual((await list()).items, page.items)
  assert.deepEqual((await send('list', {}, 'reader')).items, [])
  await f.reject(403, 'FORBIDDEN', upgradePath, { step: 'list' }, 'reviewer')
  const ignore = { requestId: 'ignore', key: page.items[2].key, reason: 'not_needed' }
  assert.deepEqual(await send('ignore', ignore), { phase: 'ignored' })
  assert.deepEqual(await send('ignore', ignore), { phase: 'ignored' })
  await f.reject(409, 'SUBMISSION_CONFLICT', upgradePath, { step: 'ignore', ...ignore, reason: 'defer' })
  const selected = (await list()).items
  assert.equal(selected.length, 2)
  const batch = await begin(selected, 'selected')
  assert.deepEqual(await begin(selected, 'selected'), batch)
  const query = { step: 'result', batchId: batch.batchId, slot: 0 }
  const counts = () =>
    f.sql((db) =>
      db
        .prepare(
          `SELECT
          (SELECT count(*) FROM m_audit_event WHERE action='creation.upgradeDrafts') AS receipts,
          (SELECT count(*) FROM m_agent_draft) AS drafts,
          (SELECT count(*) FROM m_upgrade_result) AS results`,
        )
        .get(),
    )
  const unprocessed = counts()
  gateway.length = 0
  await f.reject(409, 'DELIVERY_UNKNOWN', upgradePath, query)
  await f.reject(400, 'INVALID_REQUEST', upgradePath, { ...query, requestId: 'first-upgrade' })
  await f.reject(400, 'INVALID_REQUEST', upgradePath, { ...query, slot: batch.count })
  assert.deepEqual(gateway, [])
  assert.deepEqual(counts(), unprocessed)
  const first = await advance(batch.batchId, 0, 'first-upgrade')
  assert.equal(first.phase, 'created')
  await f.start()
  const history = await send('history')
  assert.equal(history.items[0].batchId, batch.batchId)
  assert.equal(history.items[0].processed, 1)
  const recorded = counts()
  gateway.length = 0
  assert.deepEqual(await f.ok(upgradePath, query), first)
  assert.deepEqual(gateway, ['lookup', 'readResult'])
  assert.deepEqual(counts(), recorded)
  assert.deepEqual(await advance(batch.batchId, 0, 'first-upgrade'), first)
  await f.reject(409, 'SUBMISSION_CONFLICT', upgradePath, {
    ...query,
    step: 'advance',
    slot: 1,
    requestId: 'first-upgrade',
  })
  assert.deepEqual(await advance(batch.batchId, 0), first)
  const second = await advance(batch.batchId, 1)
  assert.equal(second.phase, 'created')
  assert.notEqual(first.draftId, second.draftId)
  for (const result of [first, second]) {
    const key = { agentId: result.agentId, draftId: result.draftId }
    const actual = await f.ok(agents + 'draft', key)
    assert.equal(actual.revision, 1)
    const [changed] = actual.config.tools
    assert.equal(changed.serviceDigest, replacement.digest)
    assert.equal(changed.definitionDigest, replacement.tools[0].definitionDigest)
    assert.equal(changed.version, 2)
    assert.deepEqual(changed.fields, ['sku', 'available'])
    assert.deepEqual(changed.parameters, frozen.parameters)
    assert.deepEqual(changed.policy, frozen.policy)
    assert.deepEqual(changed.forbidden, frozen.forbidden)
    const old = await f.ok(agents + 'draft', { agentId: key.agentId, draftId: key.agentId + '-original' })
    assert.deepEqual(old.config.tools, [frozen])
    const review = { ...key, expectedRevision: 1 }
    assert.equal((await f.ok(agents + 'readiness', review)).needsTrial, true)
    await f.reject(409, 'TEST_REQUIRED', agents + 'submit', {
      ...review,
      requestId: result.draftId,
      reserve: false,
    })
  }
  assert.deepEqual((await list()).items, [])
  assert.deepEqual(await Promise.all(['admin', 'reader'].map(routeOf)), before)
  const paths = (await f.ok(agents + 'available', {})).items
  assert.deepEqual(paths.find((p) => p.basisId === source.basisId).tools, [frozen])
  await f.stop()
  f.sql((db) => {
    const items = db
      .prepare('SELECT phase,reason,draft_id FROM m_upgrade_decision WHERE tenant_id=? ORDER BY agent_id')
      .all('north')
    assert.deepEqual(
      items.map((x) => [x.phase, x.reason]),
      [
        ['created', null],
        ['created', null],
        ['ignored', 'not_needed'],
      ],
    )
    for (const { draft_id } of items.slice(0, 2))
      assert.equal(
        db
          .prepare('SELECT source_version FROM m_agent_draft WHERE tenant_id=? AND draft_id=?')
          .get('north', draft_id).source_version,
        1,
      )
    const plan = db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT agent_id,version FROM m_release_asset WHERE tenant_id=? AND kind=? AND asset_id=? AND asset_ver=?',
      )
      .all('north', 'tool', frozen.serviceDigest + '-' + frozen.definitionDigest, frozen.toolVersion)
    assert.ok(plan.some((row) => row.detail.includes('ix_upgrade_asset')))
  })
})

test('T71 | 同一助手按原版分别起稿，重开后只拦截对应原版的并发编辑', async (t) => {
  const { f, list, begin, advance, publish: upgrade, frozen } = await upgradeScenario(t)
  const config = { ...baseConfig, prompt: '按门店复核库存。', tools: [frozen] }
  await publish(f, await candidate(f, { draftId: 'another', config }))
  await publish(f, await candidate(f, { draftId: 'third', config: { ...config, prompt: '复核台账。' } }))
  await upgrade()
  const { items } = await list()
  assert.deepEqual(
    items.map((item) => item.key.version),
    [1, 2, 3],
  )
  const { batchId } = await begin(items)
  const newer = await advance(batchId, 1)
  assert.equal(newer.phase, 'created')
  await f.ok(agents + 'start', {
    agentId,
    draftId: 'manual',
    requestId: 'manual',
    expectedRevision: 0,
    version: 3,
  })
  await f.start()
  const older = await advance(batchId, 0)
  assert.equal(older.phase, 'created')
  assert.notEqual(older.draftId, newer.draftId)
  for (const [draft, prompt] of [
    [older, baseConfig.prompt],
    [newer, config.prompt],
  ]) {
    const saved = await f.ok(agents + 'draft', { agentId, draftId: draft.draftId })
    assert.equal(saved.config.prompt, prompt)
  }
  assert.deepEqual(await advance(batchId, 1), newer)
  assert.equal((await advance(batchId, 2)).phase, 'conflict')
  assert.deepEqual(
    (await list()).items.map((item) => item.key.version),
    [3],
  )
})

test('T71 | 技能升级只改所选的确切版本，新增业务要求停在待核，不替旧版扩权', async (t) => {
  const { f } = await journey(t, {
    requireTests: false,
    capabilities: ['creation', 'capabilities', 'upgrade'],
    setup(f) {
      allow(f, 'admin', 'creation', 'upgradeDrafts')
      allow(f, 'admin', 'capabilities', 'describe')
    },
  })
  const skill = async (revision, items = []) => {
    await f.ok('/api/v1/skills/save', {
      requestId: 'stock-' + revision,
      id: 'stock',
      title: '补货建议',
      expectedRevision: revision - 1,
      manifest: '---\nname: stock\ndescription: 补货建议\n---\n核验可用量。第 ' + revision + ' 版。',
      requirements: { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items },
      files: [],
      deleted: [],
    })
    await f.ok('/api/v1/skills/publish', {
      requestId: 'open-' + revision,
      id: 'stock',
      expectedRevision: revision,
    })
  }
  const send = (step, params = {}) => f.ok(upgradePath, { step, ...params })
  const run = async (item, id) => {
    const { batchId } = await send('start', { items: [item.key], requestId: 'start-' + id })
    return send('advance', { batchId, slot: 0, requestId: 'advance-' + id })
  }
  await skill(1)
  const config = { ...baseConfig, skills: [{ id: 'stock', version: 1 }] }
  await publish(f, await candidate(f, { config }))
  assert.equal((await send('list')).items.length, 0)
  await skill(2)
  const first = await send('list')
  assert.equal(first.items.length, 1)
  const [item] = first.items
  assert.equal(item.kind, 'skill')
  assert.equal(item.from, 1)
  assert.equal(item.to, 2)
  assert.equal(item.difference, 'compatible')
  const draft = await run(item, 2)
  assert.equal(draft.phase, 'created')
  const upgraded = await f.ok(agents + 'draft', { agentId, draftId: draft.draftId })
  assert.deepEqual(upgraded.config, { ...config, skills: [{ id: 'stock', version: 2 }] })
  await skill(3, [
    {
      id: 'available',
      version: 1,
      action: 'stock.read',
      effect: 'read',
      object: '库存',
      grain: '门店商品',
      scope: 'current',
      freshnessSeconds: 600,
      count: 1,
      required: true,
      allowManual: false,
      inputs: [{ name: 'store', source: 'user' }],
      outputs: [{ name: 'available', meaning: '可用量', unit: '件' }],
      forbidden: ['stock.submit'],
    },
  ])
  const [newer] = (await send('list')).items
  assert.equal(newer.from, 1)
  assert.equal(newer.to, 3)
  assert.equal(newer.difference, 'definition')
  assert.equal((await run(newer, 3)).phase, 'review')
  const old = await f.ok(agents + 'draft', { agentId, draftId: saveDraft.draftId })
  assert.deepEqual(old.config, config)
  assert.deepEqual(
    (await f.ok(agents + 'draft', { agentId, draftId: draft.draftId })).config,
    upgraded.config,
  )
})
