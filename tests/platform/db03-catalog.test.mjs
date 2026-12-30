import assert from 'node:assert/strict'
import { test } from 'node:test'
import { db03Fixture } from './db03-fixture.mjs'
import { allow, prepareEnvironment, readyRelease, releasePermissions, workflow } from './db03-journey.mjs'
import { modelServer, prepareModel } from './db03-model-helper.mjs'

const url = '/api/v1/capabilities/search'
const query = {
  requestId: 'lookup',
  purpose: 'author',
  query: '门店现货',
  pageSize: 1,
}
const find = (f, input = {}, actor = 'admin', space = 'sales') =>
  f.ok(url, { ...query, ...input }, actor, space)

async function install(t, settings, existing = false) {
  const f = await db03Fixture(t, {
    capabilities: existing ? ['content'] : ['content', 'capabilities', 'catalog'],
  })
  const tenant = f.config.tenants[0]
  if (settings) tenant.catalogIndex = settings
  for (const user of tenant.members.slice(0, 2))
    user.permissions.push('capabilities.describe', 'capabilities.search')
  await f.start()
  return f
}
async function publish(f, id, title, space = 'sales') {
  const ref = { id, requestId: 'release-' + space + '-' + id }
  await f.ok(
    '/api/v1/souls/save',
    { ...ref, title, body: '隐藏的私有指令不得进入索引', expectedRevision: 0 },
    'admin',
    space,
  )
  await f.ok('/api/v1/souls/publish', { ...ref, expectedRevision: 1 }, 'admin', space)
}
const scalar = (f, sql) => f.sql((db) => db.prepare(sql).get().n)
function rewind(f, family) {
  f.sql((db) => {
    const reset = db.prepare(
      "UPDATE m_catalog_load SET position=0,finished=0 WHERE tenant_id='north' AND family=? AND finished=1",
    )
    assert.equal(reset.run(family).changes, 1)
  }, false)
}

test('T62 · 存量先建双索引，同范围重复建库不重复工作，维度替换不混排', async (t) => {
  const f = await install(t, undefined, true)
  await publish(f, 'front', '门店现货复核')
  await f.stop()
  f.config.capabilities.push('capabilities', 'catalog')
  await f.start()
  const first = await find(f)
  assert.equal(first.coverage, 'complete')
  assert.equal(first.total, 1)
  assert.equal(first.items[0].ref.id, 'front')
  assert.doesNotMatch(JSON.stringify(first), /隐藏|指令|vector|credential|token_hash/)
  assert.equal((await find(f, { requestId: 'private', query: '隐藏的私有指令' })).total, 0)
  const work = () => scalar(f, "SELECT count(*) n FROM m_catalog_work WHERE tenant_id='north'")
  assert.equal(work(), 1)
  assert.ok(scalar(f, 'SELECT count(*) n FROM m_catalog_posting') > 1)
  await f.start()
  assert.deepEqual(await find(f), first)
  assert.equal(work(), 1)
  f.config.tenants[0].catalogIndex = { dimensions: 1024 }
  await f.start()
  assert.equal((await find(f, { requestId: 'changed' })).total, 1)
  assert.equal(work(), 2)
  assert.equal(scalar(f, 'SELECT count(*) n FROM m_catalog_vector WHERE dimensions<>1024'), 0)
  rewind(f, 'soul')
  f.sql((db) => {
    const revoke = db.prepare(
      "UPDATE m_capability SET state='revoked' WHERE tenant_id='north' AND resource_id='front'",
    )
    assert.equal(revoke.run().changes, 1)
  }, false)
  await f.reject(409, 'SOURCE_MISMATCH', url, { ...query, requestId: 'revoked' })
  assert.equal(scalar(f, "SELECT count(*) n FROM m_capability WHERE tenant_id='north' AND state='active'"), 0)
})

test('T62 · 倒排记录只有其他租户的文档时拒绝重开，修复后才推进写入代次', async (t) => {
  const f = await install(t)
  await publish(f, 'stock', '门店现货')
  const first = await find(f)
  assert.equal(first.total, 1)
  await f.stop()
  const epoch = () => scalar(f, 'SELECT writer_epoch n FROM m_installation')
  const before = epoch()
  f.sql((db) => {
    // Simulate a damaged offline copy. The independent service must still check every reference.
    db.exec(`PRAGMA foreign_keys=OFF;
      INSERT INTO m_catalog_posting(tenant_id,target_space,generation,token_hash,capability_id)
      SELECT 'south',target_space,generation,token_hash,capability_id
      FROM m_catalog_posting WHERE tenant_id='north' ORDER BY target_space,generation,token_hash,capability_id LIMIT 1;
      PRAGMA foreign_keys=ON`)
    assert.equal(db.prepare('PRAGMA foreign_key_check').get()?.table, 'm_catalog_posting')
  }, false)
  await f.refuseStart()
  assert.equal(epoch(), before)
  f.sql((db) => {
    assert.equal(db.prepare("DELETE FROM m_catalog_posting WHERE tenant_id='south'").run().changes, 1)
  }, false)
  await f.start()
  assert.equal(epoch(), before + 1)
  assert.deepEqual(await find(f), first)
})

test('T62 · 存量上架和部署按页回填，重复扫描不逐条回查，策略错配不推进水位', async (t) => {
  let metric
  const f = await db03Fixture(t, { capabilities: workflow, onMetric: (value) => metric.resolve(value) })
  f.env.MIRA_CATALOG_METRICS = '1'
  releasePermissions(f, false)
  allow(f, 'admin', 'capabilities', 'describe search')
  await modelServer(t, f)
  await f.start()
  await prepareModel(f)
  await prepareEnvironment(f)
  for (const id of ['first', 'second', 'third']) {
    await readyRelease(f, { agentId: id, draftId: id, key: id, skip: true, target: 'store' })
    await publish(f, id, '仓储复核员')
    const { itemId, digest } = await f.ok('/api/v1/catalog/submit', {
      id,
      requestId: id,
      kind: 'soul',
      version: 1,
      mode: 'reference',
      portable: [],
      target: 'store',
      expiresMs: Date.now() + 600000,
      expectedRevision: 0,
    })
    await f.ok(
      '/api/v1/catalog/review',
      { requestId: id, itemId, digest, decision: 'approved', expectedRevision: 1 },
      'reviewer',
    )
  }
  f.config.capabilities.push('capabilities', 'catalog')
  await f.start()
  const input = { query: '仓储复核员', pageSize: 10 }
  const sample = async (requestId) => {
    metric = Promise.withResolvers()
    const page = await find(f, { ...input, requestId }, 'admin', 'store')
    assert.equal(page.coverage, 'complete')
    assert.equal(page.total, 6)
    return { items: page.items, queries: (await metric.promise).queries }
  }
  const first = await sample('cold')
  const steady = await sample('steady')
  assert.deepEqual(steady.items, first.items)
  for (const kind of ['agent', 'soul', 'skill']) {
    const filtered = await find(f, { ...input, requestId: 'kind-' + kind, kind }, 'admin', 'store')
    const expected = steady.items.filter((item) => item.ref.kind === kind)
    assert.equal(filtered.total, kind === 'skill' ? 0 : 3)
    assert.deepEqual(filtered.items, expected)
  }
  const events = () => scalar(f, "SELECT count(*) n FROM m_capability_event WHERE tenant_id='north'")
  const before = events()
  for (const family of ['offers', 'deployments']) {
    rewind(f, family)
    const scan = await sample(family)
    assert.deepEqual(scan.items, first.items)
    assert.equal(events(), before)
    const extra = scan.queries - steady.queries
    assert.ok(extra > 0 && extra <= 6, family + ' 重扫额外语句数 ' + extra)
  }
  rewind(f, 'offers')
  f.sql((db) => {
    const mismatch = db.prepare(
      "UPDATE m_access_policy SET resource_id='other' WHERE tenant_id='north' AND resource_kind='soul'",
    )
    assert.equal(mismatch.run().changes, 3)
  }, false)
  await f.reject(404, 'NOT_VISIBLE', url, { ...query, ...input, requestId: 'mismatch' }, 'admin', 'store')
  assert.equal(
    scalar(f, "SELECT finished n FROM m_catalog_load WHERE tenant_id='north' AND family='offers'"),
    0,
  )
})

test('T62 · 按来源停在缺序处，补齐后只消费一次，冲突来源隔离', async (t) => {
  const f = await install(t)
  await publish(f, 'old', '门店现货')
  assert.equal((await find(f)).total, 1)
  await publish(f, 'current', '门店现货复核')
  await publish(f, 'third', '门店现货校对')
  const missing = f.sql(
    (db) =>
      db.prepare("DELETE FROM m_capability_event WHERE tenant_id='north' AND sequence=2 RETURNING *").get(),
    false,
  )
  const gap = await find(f, { requestId: 'gap' })
  assert.equal(gap.total, 0)
  assert.equal(gap.coverage, 'partial')
  for (const [actor, target] of [
    ['reader', 'sales'],
    ['admin', 'store'],
  ]) {
    const isolated = await find(f, { requestId: 'other-' + target }, actor, target)
    assert.equal(isolated.total, 0)
    assert.equal(isolated.coverage, 'complete')
  }
  assert.equal((await find(f, { requestId: 'other-kind', kind: 'skill' })).coverage, 'complete')
  assert.equal(scalar(f, "SELECT sequence n FROM m_catalog_stream WHERE tenant_id='north'"), 1)
  f.sql(
    (db) =>
      db
        .prepare(
          'INSERT INTO m_capability_event VALUES (' +
            Object.keys(missing)
              .map(() => '?')
              .join(',') +
            ')',
        )
        .run(...Object.values(missing)),
    false,
  )
  const recovered = await find(f, { requestId: 'resume', pageSize: 10 })
  assert.equal(recovered.total, 3)
  assert.equal(recovered.coverage, 'complete')
  assert.equal(scalar(f, "SELECT sequence n FROM m_catalog_stream WHERE tenant_id='north'"), 3)
  assert.equal(scalar(f, 'SELECT count(*) n FROM m_catalog_work'), 3)
  f.sql(
    (db) =>
      db
        .prepare("UPDATE m_capability_event SET digest=? WHERE tenant_id='north' AND sequence=3")
        .run('0'.repeat(64)),
    false,
  )
  const conflict = await find(f, { requestId: 'conflict' })
  assert.equal(conflict.total, 0)
  assert.equal(conflict.coverage, 'partial')
  assert.equal((await find(f, { requestId: 'still-hidden' }, 'reader')).coverage, 'complete')
  assert.equal(
    (await f.ok('/api/v1/capabilities/describe', recovered.items[0].ref)).capabilityId,
    recovered.items[0].capabilityId,
  )
  assert.equal(scalar(f, "SELECT count(*) n FROM m_catalog_stream WHERE state='quarantined'"), 1)
})

test('T62 · 未准许本地处理、配额耗尽或处理地域不符，保留关键词和确切引用', async (t) => {
  const f = await install(t, { approved: false })
  await publish(f, 'pending', '门店现货')
  for (const [index, policy] of [{ approved: false }, { maxVectors: 0 }, { region: 'other' }].entries()) {
    f.config.tenants[0].catalogIndex = policy
    await f.start()
    const page = await find(f, { requestId: 'fallback' + index })
    assert.equal(page.coverage, 'partial')
    assert.equal(page.total, 1)
    assert.equal(scalar(f, 'SELECT count(*) n FROM m_catalog_vector'), 0)
    const exact = await f.ok('/api/v1/capabilities/describe', page.items[0].ref)
    assert.equal(exact.capabilityId, page.items[0].capabilityId)
  }
  f.config.tenants[0].catalogIndex = { maxVectors: 1 }
  await f.start()
  assert.equal((await find(f, { requestId: 'again' })).coverage, 'complete')
})

test('T62 · 首个发布事件缺失，仅向获准范围提示覆盖不足', async (t) => {
  const f = await install(t)
  await find(f, { requestId: 'empty' })
  await publish(f, 'first', '门店现货')
  f.sql(
    (db) => db.prepare("DELETE FROM m_capability_event WHERE tenant_id='north' AND sequence=1").run(),
    false,
  )
  const blocked = await find(f)
  assert.equal(blocked.total, 0)
  assert.equal(blocked.coverage, 'partial')
  assert.equal((await find(f, {}, 'reader')).coverage, 'complete')
})

test('T62 · 同义词只能通过语义分支命中，向量额度为零时需告知覆盖不足', async (t) => {
  const f = await db03Fixture(t, {
    capabilities: ['content', 'capabilities', 'catalog', 'catalogops'],
  })
  const tenant = f.config.tenants[0]
  tenant.catalogIndex = { maxVectors: 0 }
  tenant.members[0].permissions.push('capabilities.terms')
  for (const user of tenant.members.slice(0, 2))
    user.permissions.push('capabilities.describe', 'capabilities.search')
  await f.start()
  await f.ok('/api/v1/capabilities/terms', {
    action: 'save',
    scope: 'enterprise',
    term: '余货',
    definition: '现货',
    expectedRevision: 0,
    requestId: 'alias',
    reason: '门店核对余货',
  })
  await publish(f, 'term', '门店现货')
  const byAlias = { query: '余货' }
  const page = await find(f, byAlias)
  assert.equal(page.total, 0)
  assert.equal(page.coverage, 'partial')
  assert.equal((await find(f, byAlias, 'reader')).coverage, 'complete')
  tenant.catalogIndex = { maxVectors: 1 }
  await f.start()
  const ready = await find(f, { ...byAlias, requestId: 'ready' })
  assert.equal(ready.coverage, 'complete')
  assert.equal(ready.total, 1)
})

test('T63 · 同分资源按可见标识跨页，重开后顺序保持一致', async (t) => {
  const f = await install(t)
  const ids = ['west', 'dept-2', 'east', 'dept-10', 'North', 'dept']
  for (const id of ids) await publish(f, id, query.query)
  async function pages(prefix) {
    const result = []
    let cursor
    for (let i = 0; i < 3; i++) {
      const page = await find(f, { requestId: prefix + i, pageSize: 2, cursor })
      assert.equal(page.total, ids.length)
      assert.equal(page.coverage, 'complete')
      assert.equal(page.items.length, 2)
      result.push(...page.items.map((r) => r.ref.id))
      cursor = page.next
    }
    assert.equal(cursor, undefined)
    assert.deepEqual(result, [...ids].sort())
  }
  await pages('before')
  await f.start()
  await pages('after')
  // All six references share one work key. Damage must stay visible only inside the authorized result.
  assert.equal(
    f.sql(
      (db) => db.prepare("UPDATE m_catalog_vector SET payload=x'00' WHERE tenant_id='north'").run().changes,
      false,
    ),
    1,
  )
  const damaged = await find(f, { requestId: 'damaged', pageSize: 10 })
  assert.equal(damaged.coverage, 'partial')
  assert.deepEqual(
    damaged.items.map((row) => row.ref.id),
    [...ids].sort(),
  )
  const hidden = await find(f, { requestId: 'hidden' }, 'reader')
  assert.equal(hidden.coverage, 'complete')
  assert.equal(hidden.total, 0)
})

test('T63 · 高分无权记录不改变可见结果，精确检索和分页只承认当前主体、空间和代次', async (t) => {
  const f = await install(t)
  const hidden = await find(f, {}, 'reader')
  await publish(f, 'east', '门店现货')
  await publish(f, 'west', '门店现货')
  assert.deepEqual(await find(f, {}, 'reader'), hidden)
  const first = await find(f)
  assert.equal(first.total, 2)
  assert.equal(first.items.length, 1)
  assert.ok(first.next)
  const next = await find(f, { requestId: 'page2', cursor: first.next })
  assert.ok(!next.next)
  assert.notEqual(first.items[0].capabilityId, next.items[0].capabilityId)
  const key = await find(f, { query: 'west', requestId: 'exact' })
  assert.equal(key.items[0].ref.id, 'west')
  await f.reject(409, 'SUBMISSION_CONFLICT', url, {
    ...query,
    query: 'changed',
  })
  for (const [actor, space] of [
    ['admin', 'store'],
    ['reader', 'sales'],
  ])
    await f.reject(
      409,
      'REVISION_CONFLICT',
      url,
      { ...query, requestId: 'foreign', cursor: first.next },
      actor,
      space,
    )
  await publish(f, 'newest', '门店现货')
  await f.reject(409, 'REVISION_CONFLICT', url, {
    ...query,
    requestId: 'stale',
    cursor: first.next,
  })
  await f.reject(400, 'INVALID_REQUEST', url, {
    ...query,
    requestId: 'untrusted',
    sourceSpace: 'store',
  })
  await f.reject(403, 'FORBIDDEN', url, query, 'reviewer')
})

test('T62/T63 · 同名跨空间授权撤回后只保留自有版本和获准副本，重建与重新授权不改变旧引用', async (t) => {
  const f = await db03Fixture(t, {
    capabilities: ['content', 'capabilities', 'catalog', 'catalogops'],
  })
  f.config.tenants[0].members[0].permissions.push(
    'capabilities.describe',
    'capabilities.search',
    'capabilities.repair',
  )
  await f.start()
  const path = '/api/v1/catalog/'
  const describe = '/api/v1/capabilities/describe'
  const repair = '/api/v1/capabilities/repair'
  const local = { kind: 'soul', id: 'inventory', version: 1 }
  const store = (path, input) => f.ok(path, input, 'admin', 'store')
  const search = async (requestId) => (await find(f, { requestId, pageSize: 10 }, 'admin', 'store')).items
  for (const space of ['sales', 'store']) await publish(f, local.id, '门店现货', space)
  const own = await store(describe, local)
  assert.notEqual(own.capabilityId, (await f.ok(describe, local)).capabilityId)
  const offer = async (mode, requestId) => {
    const { itemId, digest } = await f.ok(path + 'submit', {
      ...local,
      requestId,
      mode,
      portable: [],
      target: 'store',
      expiresMs: Date.now() + 600000,
      expectedRevision: 0,
    })
    await f.ok(
      path + 'review',
      { requestId, itemId, digest, decision: 'approved', expectedRevision: 1 },
      'reviewer',
    )
    const { localId } = await store(path + 'accept', {
      requestId,
      itemId,
      digest,
      expectedRevision: 2,
    })
    const ref = { ...local, id: localId }
    const view = await store(describe, ref)
    assert.equal(view.access.path, mode)
    return { itemId, ref, view }
  }
  const live = await offer('reference', 'live')
  const copy = await offer('copy', 'copy')
  const before = await search('visible')
  assert.ok(before.some((item) => item.capabilityId === live.view.capabilityId))
  for (const row of [live, copy])
    await f.ok(path + 'withdraw', {
      requestId: row.itemId,
      itemId: row.itemId,
      expectedRevision: 2,
    })
  const check = async (requestId) => {
    await f.reject(404, 'NOT_VISIBLE', describe, live.ref, 'admin', 'store')
    await f.reject(
      404,
      'NOT_VISIBLE',
      describe,
      { kind: 'soul', version: 1, itemId: live.itemId },
      'admin',
      'store',
    )
    assert.deepEqual(await store(describe, local), own)
    assert.deepEqual(await store(describe, copy.ref), copy.view)
    const data = await search(requestId)
    assert.deepEqual(
      data.map((row) => row.capabilityId).sort(),
      [own.capabilityId, copy.view.capabilityId].sort(),
    )
  }
  await check('withdrawn')
  await f.start()
  const status = await store(repair, { action: 'status' })
  await store(repair, {
    action: 'rebuild',
    requestId: 'rebuild',
    expectedRevision: status.revision,
    reason: '按当前目录重建',
  })
  await check('rebuilt')
  const next = await offer('reference', 'renewed')
  assert.notEqual(next.ref.id, live.ref.id)
  assert.notEqual(next.view.capabilityId, live.view.capabilityId)
  await f.reject(404, 'NOT_VISIBLE', describe, live.ref, 'admin', 'store')
  const renewed = await search('resumed')
  assert.deepEqual(
    renewed.map((item) => item.capabilityId).sort(),
    [own.capabilityId, copy.view.capabilityId, next.view.capabilityId].sort(),
  )
})

test('T62 · 本地向量落盘中断时整批回滚，重开重放只完成并计量一次', async (t) => {
  const f = await install(t)
  const count = (table) => scalar(f, 'SELECT count(*) n FROM ' + table)
  f.sql(
    (db) =>
      db.exec(
        "CREATE TRIGGER fail_vector BEFORE INSERT ON m_catalog_vector BEGIN SELECT RAISE(ABORT,'interrupted'); END",
      ),
    false,
  )
  try {
    await publish(f, 'resume', '门店现货')
    assert.notEqual((await f.call(url, query)).status, 200)
    for (const table of ['m_catalog_work', 'm_catalog_document', 'm_catalog_vector'])
      assert.equal(count(table), 0)
  } finally {
    f.sql((db) => db.exec('DROP TRIGGER fail_vector'), false)
  }
  await f.start()
  const page = await find(f)
  assert.equal(page.coverage, 'complete')
  assert.equal(page.items[0].ref.id, 'resume')
  assert.deepEqual(await find(f), page)
  for (const table of ['m_catalog_work', 'm_catalog_document', 'm_catalog_vector'])
    assert.equal(count(table), 1)
  assert.equal(scalar(f, 'SELECT sum(cost_e8) n FROM m_catalog_work'), 0)
})
