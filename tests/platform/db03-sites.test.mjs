import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync, lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { allow, journey, openJob } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'
import { startEnterprise } from './db03-enterprise-fixture.mjs'

const sites = '/api/v1/sites/'
const edit = '/api/v1/siteedit/'
const permissions = 'list saveDraft preview publish read query withdraw'
async function setup(t, { editing = true, inventory = false, saveEdits = true } = {}) {
  const capabilities = [
    'jobs',
    'sites',
    ...(editing ? ['siteedit'] : []),
    ...(inventory ? ['enterprise'] : []),
  ]
  const { f, provider } = await journey(t, {
    capabilities,
    setup: async (f) => {
      allow(f, 'admin', 'sites', permissions + ' review')
      allow(f, 'reader', 'sites', 'read list query')
      allow(f, 'reviewer', 'sites', 'list review preview')
      allow(f, 'reader', 'sites', 'review preview')
      for (const item of f.config.tenants[0].members)
        if (['admin', 'reader'].includes(item.actor)) item.personId = 'one-human'
      allow(f, 'admin', 'siteedit', 'aiEdit restoreAsDraft' + (saveEdits ? ' saveDraft' : ''))
      if (inventory) await startEnterprise(t, f, { siteInventory: true })
    },
  })
  const { jobId } = await openJob(f)
  assert.equal((await runNode(f, 'node', jobId)).state, 'done')
  const draft = {
    requestId: 'draft',
    jobId,
    expectedRevision: 0,
    title: '库存',
    html: '<h1>门店库存</h1>',
    sku: 'MILK-01',
  }
  const saved = await f.ok(sites + 'saveDraft', draft)
  return { f, provider, draft, saved }
}

async function publish(f, saved) {
  const { siteId, version, revision } = saved
  const preview = await f.ok(sites + 'preview', { siteId, version, requestId: 'preview-' + version })
  assert.match(preview.html, /Content-Security-Policy/)
  const submitted = await f.ok(sites + 'publish', {
    requestId: 'pub-' + version,
    siteId,
    version,
    expectedRevision: revision,
  })
  assert.equal(submitted.state, 'pending')
  const review = {
    requestId: 'review-' + version,
    siteId,
    expectedRevision: submitted.revision,
    approve: true,
  }
  await f.reject(403, 'FORBIDDEN', sites + 'review', review)
  await f.reject(403, 'FORBIDDEN', sites + 'review', review, 'reader')
  return f.ok(sites + 'review', review, 'reviewer')
}

test('T16/T34 · only inventory-compatible product codes can enter a page version', async (t) => {
  const { f, draft, saved } = await setup(t)
  const update = { ...draft, siteId: saved.siteId, expectedRevision: saved.revision }
  for (const [i, sku] of ['milk-01', 'A', 'B'.repeat(33), '-AB', 'AB_01a'].entries()) {
    await f.reject(400, 'INVALID_REQUEST', sites + 'saveDraft', {
      ...update,
      requestId: 'bad-product-' + i,
      sku,
    })
  }
  const short = await f.ok(sites + 'saveDraft', { ...update, requestId: 'short-product', sku: '0A' })
  assert.equal(short.version, 2)
  assert.equal(short.sku, '0A')
  const sku = 'Z-_' + '9'.repeat(29)
  const long = await f.ok(sites + 'saveDraft', {
    ...update,
    requestId: 'long-product',
    expectedRevision: short.revision,
    sku,
  })
  assert.equal(long.version, 3)
  assert.equal(long.sku, sku)
})

test('F4 · creating a page never grants edits to existing versions or permits a current-version restore', async (t) => {
  const { f, draft, saved } = await setup(t, { saveEdits: false })
  const { siteId, version, revision: expectedRevision } = saved
  await f.reject(403, 'FORBIDDEN', sites + 'saveDraft', {
    ...draft,
    siteId,
    expectedRevision,
    requestId: 'edit-denied',
    html: '<h1>新库存</h1>',
  })
  await f.reject(400, 'INVALID_REQUEST', edit + 'restoreAsDraft', {
    requestId: 'current',
    siteId,
    expectedRevision,
    version,
  })
  const [item] = (await f.ok(sites + 'list')).items
  assert.equal(item.version, version)
  assert.equal(item.revision, expectedRevision)
})

test('F4 · an interrupted edit keeps v1 online and cannot publish or recover expired output', async (t) => {
  const { f, provider, saved } = await setup(t)
  const active = await publish(f, saved)
  const { siteId, version } = saved
  const input = {
    requestId: 'late-edit',
    siteId,
    expectedRevision: active.revision,
    modelId: 'basic',
    modelVersion: 1,
    environmentId: 'stock',
    instruction: '加小标题',
  }
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  provider.state.response = '<h2>到期以后的候选</h2>'
  provider.state.pause = () => {
    entered.resolve()
    return resume.promise
  }
  const count = provider.calls.length
  const editing = f.call(edit + 'aiEdit', input)
  let folder
  try {
    await Promise.race([entered.promise, editing.then(() => assert.fail('did not start editing'))])
    await f.reject(409, 'DELIVERY_UNKNOWN', edit + 'aiEdit', { ...input, lookupOnly: true })
    assert.equal(provider.calls.length, count + 1)
    const page = await f.ok(sites + 'read', { siteId, version }, 'reader')
    assert.match(page.html, /门店库存/)
    assert.doesNotMatch(page.html, /到期以后的候选/)
    const { run_id } = f.sql((db) =>
      db.prepare("SELECT run_id FROM m_runtime_isolation WHERE purpose='edit' AND cleaned_ms IS NULL").get(),
    )
    folder = join(dirname(f.database), '.mira-isolated-' + run_id)
    assert.equal(lstatSync(folder).mode & 0o777, 0o700)
    assert.equal(
      f.sql(
        (db) =>
          db
            .prepare("UPDATE m_site_edit SET expires_ms=? WHERE run_id=? AND state='running'")
            .run(Date.now() - 1, run_id).changes,
        false,
      ),
      1,
    )
  } finally {
    resume.resolve()
  }
  assert.deepEqual(await editing, { status: 409, body: { code: 'EDIT_EXPIRED' } })
  assert.equal(existsSync(folder), false)
  await f.start()
  await f.reject(409, 'REVISION_CONFLICT', edit + 'aiEdit', input)
  await f.reject(409, 'REVISION_CONFLICT', edit + 'aiEdit', { ...input, lookupOnly: true })
  assert.equal(provider.calls.length, count + 1)
  assert.match((await f.ok(sites + 'read', { siteId, version }, 'reader')).html, /门店库存/)
  assert.equal(
    f.sql(
      (db) =>
        db
          .prepare("SELECT COUNT(*) AS n FROM m_site_edit WHERE state='failed' AND candidate_id IS NULL")
          .get().n,
    ),
    1,
  )
})

test('F4 · revoking the editing grant in flight closes the workspace and withholds the late candidate', async (t) => {
  const { f, provider, saved } = await setup(t)
  const active = await publish(f, saved)
  const input = {
    requestId: 'editing',
    siteId: saved.siteId,
    expectedRevision: active.revision,
    modelId: 'basic',
    modelVersion: 1,
    environmentId: 'stock',
    instruction: '改为盘点表',
  }
  const count = provider.calls.length
  let revoked
  provider.state.response = '<h1>迟到的编辑结果</h1>'
  provider.state.pause = async () => {
    revoked = await f.call('/api/v1/connections/revoke', {
      requestId: 'no-more-edits',
      expectedRevision: 1,
      id: 'inference',
      version: 1,
      target: 'sales',
      purpose: 'edit',
    })
  }
  const result = await f.call(edit + 'aiEdit', input)
  assert.equal(revoked?.status, 200)
  assert.deepEqual(result, { status: 403, body: { code: 'FORBIDDEN' } })
  assert.equal(provider.calls.length, count + 1)
  await f.reject(409, 'REVISION_CONFLICT', edit + 'aiEdit', input)
  assert.equal(provider.calls.length, count + 1)
  const live = await f.ok(sites + 'read', { siteId: saved.siteId, version: 1 }, 'reader')
  assert.match(live.html, /门店库存/)
  assert.doesNotMatch(live.html, /迟到/)
  assert.equal(
    f.sql(
      (db) =>
        db
          .prepare("SELECT count(*) AS n FROM m_site_edit WHERE state='failed' AND candidate_id IS NULL")
          .get().n,
    ),
    1,
  )
  assert.equal(
    f.sql(
      (db) => db.prepare('SELECT count(*) AS n FROM m_runtime_isolation WHERE cleaned_ms IS NULL').get().n,
    ),
    0,
  )
})

test('F4/F5 · publication requires private preview, independent approval, visitor scope and withdrawal', async (t) => {
  const { f, saved } = await setup(t, { editing: false, inventory: true })
  const { siteId, version } = saved
  const read = { siteId, version }
  await f.reject(404, 'NOT_VISIBLE', sites + 'read', read, 'reader')
  await f.reject(403, 'FORBIDDEN', sites + 'preview', { ...read, requestId: 'peek' }, 'reader')
  await f.reject(409, 'PREVIEW_REQUIRED', sites + 'publish', {
    ...read,
    requestId: 'missing',
    expectedRevision: 1,
  })
  await f.reject(404, 'NOT_VISIBLE', edit + 'aiEdit', { siteId, requestId: 'no-edit', expectedRevision: 1 })
  const approved = await publish(f, saved)
  const page = await f.ok(sites + 'read', read, 'reader')
  assert.equal(page.liveVersion, 1)
  assert.match(page.html, /门店库存/)
  assert.ok(!page.html.includes('120'))
  assert.ok(!Object.hasOwn(page, 'quantity'))
  assert.equal(page.jobId, undefined)
  const probe = { ...read, checkOnly: true }
  const { html, ...metadata } = page
  assert.deepEqual(await f.ok(sites + 'read', probe, 'reader'), {
    ...metadata,
    htmlDigest: createHash('sha256').update(html).digest('hex'),
  })
  await f.reject(400, 'INVALID_REQUEST', sites + 'read', { ...read, checkOnly: 'true' }, 'reader')
  await f.reject(404, 'NOT_VISIBLE', sites + 'read', probe, 'admin', 'store')
  await f.reject(404, 'NOT_VISIBLE', sites + 'read', read, 'admin', 'store')
  const query = { ...read, requestId: 'q1', fields: ['sku', 'quantity'] }
  await f.reject(400, 'INVALID_REQUEST', sites + 'query', { ...query, fields: ['token'] })
  await f.reject(400, 'INVALID_REQUEST', sites + 'query', { ...query, actor: 'admin' }, 'reader')
  const result = await f.ok(sites + 'query', query)
  assert.equal(result.sku, 'MILK-01')
  assert.equal(result.quantity, 120)
  assert.deepEqual(await f.ok(sites + 'query', query), result)
  await f.ok(sites + 'withdraw', { requestId: 'withdraw', siteId, expectedRevision: approved.revision })
  await f.reject(404, 'NOT_VISIBLE', sites + 'read', read, 'reader')
  await f.reject(404, 'NOT_VISIBLE', sites + 'read', probe, 'reader')
  await f.reject(404, 'NOT_VISIBLE', sites + 'query', query)
})

test('F4 · an isolated edit and rollback create candidates without changing the approved page', async (t) => {
  const { f, provider, draft, saved } = await setup(t)
  const { siteId } = saved
  const active = await publish(f, saved)
  const input = {
    requestId: 'edit',
    siteId,
    expectedRevision: active.revision,
    modelId: 'basic',
    modelVersion: 1,
    environmentId: 'stock',
    instruction: '更新为门店盘点',
  }
  const one = { siteId, version: 1 }
  await f.reject(404, 'NOT_VISIBLE', edit + 'aiEdit', { ...input, environmentId: 'unknown' })
  provider.state.response = '<h1>门店盘点</h1>'
  const editResult = await f.ok(edit + 'aiEdit', input)
  assert.equal((await f.ok(edit + 'aiEdit', input)).editId, editResult.editId)
  assert.match(editResult.html, /门店盘点/)
  assert.match((await f.ok(sites + 'read', one, 'reader')).html, /门店库存/)
  const save = {
    requestId: 'save',
    siteId,
    expectedRevision: active.revision,
    editId: editResult.editId,
  }
  const second = await f.ok(edit + 'saveDraft', save)
  assert.equal(second.version, 2)
  assert.equal(second.sku, draft.sku)
  // A reviewer replaying an older decision must never be handed a later private draft.
  assert.deepEqual(
    await f.ok(
      sites + 'review',
      { requestId: 'review-1', siteId, expectedRevision: active.revision - 1, approve: true },
      'reviewer',
    ),
    active,
  )
  assert.equal((await f.ok(sites + 'read', one, 'reader')).state, 'published')
  assert.equal((await f.ok(sites + 'read', one, 'reader')).revision, undefined)
  assert.match((await f.ok(sites + 'read', one, 'reader')).html, /门店库存/)
  await f.reject(409, 'REVISION_CONFLICT', edit + 'restoreAsDraft', {
    requestId: 'stale',
    siteId,
    version: 1,
    expectedRevision: active.revision,
  })
  const live = await publish(f, second)
  await f.reject(404, 'NOT_VISIBLE', sites + 'read', one, 'reader')
  const copy = await f.ok(edit + 'restoreAsDraft', {
    requestId: 'copy',
    siteId,
    version: 1,
    expectedRevision: live.revision,
  })
  assert.equal(copy.version, 3)
  assert.equal(copy.sku, draft.sku)
  assert.equal(copy.liveVersion, 2)
  // Recover the original command after a later private draft. Never label v3 as submitted, saved or live.
  assert.deepEqual(await f.ok(sites + 'saveDraft', draft), saved)
  assert.deepEqual(await f.ok(edit + 'saveDraft', save), second)
  const pending = await f.ok(sites + 'publish', {
    requestId: 'pub-1',
    siteId,
    version: 1,
    expectedRevision: saved.revision,
  })
  assert.equal(pending.version, 1)
  assert.equal(pending.state, 'pending')
  assert.equal(pending.revision, active.revision - 1)
  assert.equal(pending.liveVersion, undefined)
  assert.match((await f.ok(sites + 'read', { siteId, version: 2 }, 'reader')).html, /门店盘点/)
  provider.state.response = '{"action":"call","tool":"stock.submit"}'
  await f.reject(403, 'FORBIDDEN', edit + 'aiEdit', {
    ...input,
    requestId: 'tool',
    expectedRevision: copy.revision,
  })
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_runtime_isolation WHERE cleaned_ms IS NULL').get())
      .n,
    0,
  )
})

test('T16/T34 · 按原号核对网页只读已完成回执，不创建草稿、调用模型或代查库存', async (t) => {
  const { f, provider, saved, draft } = await setup(t, { inventory: true })
  const { siteId, version } = saved
  const read = { siteId, version }
  const check = (input) => ({ ...input, lookupOnly: true })
  const miss = (path, input, user = 'admin') => f.reject(409, 'DELIVERY_UNKNOWN', path, check(input), user)
  const count = () =>
    f.sql((db) =>
      db
        .prepare(
          `SELECT held_e8, spent_e8, revision,
        (SELECT COUNT(*) FROM m_audit_event) AS receipts,
        (SELECT COUNT(*) FROM m_enterprise_call) AS calls,
        (SELECT COUNT(*) FROM m_outbox) AS deliveries,
        (SELECT COUNT(*) FROM m_site_edit) AS edits,
        (SELECT COUNT(*) FROM m_runtime_isolation) AS runs
        FROM m_budget_ledger WHERE tenant_id='north'`,
        )
        .get(),
    )
  const before = count()
  await miss(sites + 'saveDraft', { ...draft, requestId: 'missing' })
  assert.deepEqual(await f.ok(sites + 'saveDraft', check(draft)), saved)
  await f.reject(400, 'INVALID_REQUEST', sites + 'saveDraft', { ...draft, lookupOnly: false })
  await f.reject(409, 'SUBMISSION_CONFLICT', sites + 'saveDraft', check({ ...draft, title: '不同' }))
  await f.reject(409, 'SUBMISSION_CONFLICT', sites + 'saveDraft', check(draft), 'admin', 'store')
  await f.reject(403, 'FORBIDDEN', sites + 'saveDraft', check(draft), 'reader')
  const preview = { ...read, requestId: 'preview-1' }
  const submit = { ...read, requestId: 'pub-1', expectedRevision: saved.revision }
  const review = { requestId: 'review-1', siteId, expectedRevision: 2, approve: true }
  await miss(sites + 'preview', preview)
  await miss(sites + 'publish', submit)
  await miss(sites + 'review', review, 'reviewer')
  assert.deepEqual(count(), before)
  const active = await publish(f, saved)
  assert.match((await f.ok(sites + 'preview', check(preview))).html, /门店库存/)
  assert.equal((await f.ok(sites + 'publish', check(submit))).state, 'pending')
  assert.deepEqual(await f.ok(sites + 'review', check(review), 'reviewer'), active)
  const query = { ...read, requestId: 'stock', fields: ['sku', 'quantity'] }
  const withdraw = { requestId: 'withdraw', siteId, expectedRevision: active.revision }
  const generate = {
    siteId,
    requestId: 'generate',
    expectedRevision: active.revision,
    modelId: 'basic',
    modelVersion: 1,
    environmentId: 'stock',
    instruction: '改成盘点表',
  }
  const ready = count()
  const calls = provider.calls.length
  provider.state.response = '<h1>盘点表</h1>'
  await miss(sites + 'withdraw', withdraw)
  await miss(sites + 'query', query)
  await miss(edit + 'aiEdit', generate)
  assert.equal(provider.calls.length, calls)
  assert.deepEqual(count(), ready)
  const result = await f.ok(sites + 'query', query)
  const candidate = await f.ok(edit + 'aiEdit', generate)
  const commit = { requestId: 'save', siteId, expectedRevision: active.revision, editId: candidate.editId }
  const done = count()
  await f.start()
  assert.deepEqual(await f.ok(sites + 'query', check(query)), result)
  await f.reject(409, 'SUBMISSION_CONFLICT', sites + 'query', check({ ...query, fields: ['sku'] }))
  await miss(sites + 'query', query, 'reader')
  assert.deepEqual(await f.ok(edit + 'aiEdit', check(generate)), candidate)
  await miss(edit + 'saveDraft', commit)
  assert.equal(provider.calls.length, calls + 1)
  assert.deepEqual(count(), done)
  const next = await f.ok(edit + 'saveDraft', commit)
  assert.deepEqual(await f.ok(edit + 'saveDraft', check(commit)), next)
  const restore = { requestId: 'restore', siteId, expectedRevision: next.revision, version }
  await miss(edit + 'restoreAsDraft', restore)
  const copy = await f.ok(edit + 'restoreAsDraft', restore)
  assert.deepEqual(await f.ok(edit + 'restoreAsDraft', check(restore)), copy)
  withdraw.expectedRevision = copy.revision
  const withdrawn = await f.ok(sites + 'withdraw', withdraw)
  assert.deepEqual(await f.ok(sites + 'withdraw', check(withdraw)), withdrawn)
  await f.reject(404, 'NOT_VISIBLE', sites + 'query', check(query))
})

test('T16 · 网页已留号但库存未受理，恢复权限后查单仍不得发起请求', async (t) => {
  const { f, saved } = await setup(t, { editing: false, inventory: true })
  await publish(f, saved)
  const { siteId, version } = saved
  const member = f.config.tenants[0].members.find((row) => row.actor === 'admin')
  const query = { requestId: 'recorded', siteId, version, fields: ['quantity'] }
  const lookup = { ...query, lookupOnly: true }
  const path = sites + 'query'
  member.permissions = member.permissions.filter((scope) => scope !== 'enterprise.read')
  await f.start()
  await f.reject(403, 'FORBIDDEN', path, query)
  await f.reject(403, 'FORBIDDEN', path, lookup)
  member.permissions.push('enterprise.read')
  await f.start()
  await f.reject(409, 'DELIVERY_UNKNOWN', path, lookup)
  const rows = f.sql((db) =>
    db
      .prepare(
        `SELECT
    (SELECT COUNT(*) FROM m_audit_event WHERE action='sites.query') AS queries,
    (SELECT COUNT(*) FROM m_enterprise_call WHERE site_request_id IS NOT NULL) AS calls,
    (SELECT COUNT(*) FROM m_metered_call WHERE purpose='enterprise.stock_availability') AS reservations`,
      )
      .get(),
  )
  assert.deepEqual({ ...rows }, { queries: 1, calls: 0, reservations: 0 })
})

test('T16 · 库存查询消费许可前失败可重新发起，消费后失联仍按原号待核', async (t) => {
  const { f, saved } = await setup(t, { editing: false, inventory: true })
  await publish(f, saved)
  const { siteId, version } = saved
  const path = sites + 'query'
  const query = { siteId, version, fields: ['quantity'], requestId: 'before' }
  const request = globalThis.fetch
  let consume = false
  let attempts = 0
  const lost = t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url) !== f.base + '/api/gateway/dispatch-authorizations/consume') return request(url, init)
    attempts++
    if (consume) await (await request(url, init)).arrayBuffer()
    return new Response('', { status: 503 })
  })
  await f.reject(409, 'SITE_QUERY_FAILED', path, query)
  await f.reject(409, 'SITE_QUERY_FAILED', path, { ...query, lookupOnly: true })
  assert.equal(attempts, 1)
  consume = true
  const pending = { ...query, requestId: 'after' }
  await f.reject(503, 'CAPABILITY_UNAVAILABLE', path, pending)
  await f.reject(409, 'DELIVERY_UNKNOWN', path, { ...pending, lookupOnly: true })
  assert.equal(attempts, 2)
  lost.mock.restore()
  assert.equal((await f.ok(path, { ...query, requestId: 'fresh' })).quantity, 120)
})
