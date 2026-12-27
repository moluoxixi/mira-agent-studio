import test from 'node:test'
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
