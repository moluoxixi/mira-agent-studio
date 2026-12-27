import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { owner } from '../../services/gateway/src/config.ts'
import { omitCustodyAudience } from '../authorization/stack.mjs'
import { random } from '../authorization/support.mjs'
import { startEnterprise } from './db03-enterprise-fixture.mjs'
import { tenant } from './db03-fixture.mjs'
import { allow, journey, openJob } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'

const sites = '/api/v1/sites/'
const unitE8 = 7

// Visitors are independent of the author, reviewer and gateway administrators.
async function inventory(t, secondSite, siteInventory = 'exchange') {
  let stack
  const north = tenant('north')
  const accounts = []
  const subjects = ['admin', 'reviewer']
  if (secondSite) {
    const actor = secondSite.operator
    north.members.push({
      actor,
      permissions: ['sites.read', 'sites.query', 'enterprise.read'],
      tokenEnv: 'TEST_NORTH_VISITOR',
      space: 'sales',
    })
    north.spaces[0].members.push(actor)
    accounts.push({
      id: actor,
      name: '宁波店员',
      password: random(),
      clients: ['gateway', 'workbench'],
      actions: ['stock.read'],
    })
    subjects.push(actor)
  }
  const { f, provider } = await journey(t, {
    tenants: [north, tenant('south')],
    capabilities: ['jobs', 'sites', 'enterprise'],
    async setup(f) {
      allow(f, 'admin', 'sites', 'saveDraft preview publish withdraw')
      allow(f, 'reviewer', 'sites', 'list review preview')
      allow(f, 'reader', 'sites', 'read query')
      f.config.tenants[0].enterprisePricesE8 = { stock_availability: unitE8 }
      stack = await startEnterprise(t, f, {
        operator: 'reader',
        secondSite,
        accounts,
        subjects: subjects.map((actor) => ({ sub: actor, actor })),
        personActions: ['stock.read'],
        siteInventory,
      })
    },
  })
  const { jobId } = await openJob(f)
  assert.equal((await runNode(f, 'node', jobId)).state, 'done')
  const draft = await f.ok(sites + 'saveDraft', {
    requestId: 'draft',
    jobId,
    expectedRevision: 0,
    title: '库存盘点',
    html: '<h1>门店库存</h1>',
    sku: 'MILK-01',
  })
  const page = { siteId: draft.siteId, version: draft.version }
  await f.ok(sites + 'preview', { ...page, requestId: 'preview' })
  const pending = await f.ok(sites + 'publish', {
    ...page,
    requestId: 'publish',
    expectedRevision: draft.revision,
  })
  const approved = await f.ok(
    sites + 'review',
    {
      siteId: page.siteId,
      requestId: 'review',
      expectedRevision: pending.revision,
      approve: true,
    },
    'reviewer',
  )
  assert.equal((await f.ok(sites + 'read', page, 'reader')).liveVersion, page.version)
  return { f, stack, page, approved, provider }
}

function reconcile(f, stack, count) {
  const epochs = f.sql((db) =>
    db
      .prepare(
        `
    SELECT o.dispatch_epoch AS epoch
    FROM m_enterprise_call AS c
    JOIN m_outbox AS o ON o.tenant_id=c.tenant_id AND o.call_id=c.call_id
    JOIN m_metered_call AS m ON m.tenant_id=c.tenant_id AND m.origin_key='enterprise/'||o.outbox_id
    JOIN m_settlement AS s ON s.tenant_id=m.tenant_id AND s.origin_key=m.origin_key
    JOIN m_invoice_line AS i ON i.tenant_id=s.tenant_id AND i.origin_key=s.origin_key AND i.report_rev=s.report_rev
    WHERE c.tenant_id='north' AND c.member_id='reader' AND c.space_id='sales'
      AND c.site_request_id IS NOT NULL AND c.state='succeeded' AND c.tool='stock_availability'
      AND o.probe=0 AND o.consumed_ms IS NOT NULL AND o.settled_ms IS NOT NULL
      AND m.state='settled' AND m.payer='reader' AND m.purpose='enterprise.stock_availability'
      AND o.price_e8=? AND i.delta_e8=? ORDER BY epoch`,
      )
      .all(unitE8, unitE8),
  )
  assert.equal(epochs.length, count)
  assert.equal(new Set(epochs.map((row) => row.epoch)).size, count)
  const gateway = stack.gdb
    .prepare(
      `
    SELECT d.epoch FROM dispatches AS d JOIN calls AS c ON c.id=d.call
    WHERE c.state='finished' AND c.origin='internal' AND c.action='stock.read' ORDER BY d.epoch`,
    )
    .all()
  assert.deepEqual(gateway, epochs)
  const metrics = Object.fromEntries(
    stack.gdb
      .prepare("SELECT correlation,count(*) n FROM audit WHERE kind='measurement' GROUP BY correlation")
      .all()
      .map((row) => [row.correlation, row.n]),
  )
  for (const [name, expected] of Object.entries({
    decision: count,
    internal_consume: count,
    warehouse_http: count,
    resolution: 1,
    custody_http: 1,
    exchange_http: 1,
    hit: count - 1,
    downstream_introspection: count + 1,
    external_introspection: 0,
    evidence_hit: 0,
  }))
    assert.equal(metrics[name] ?? 0, expected, name)
  assert.equal(stack.count('dispatch'), count)
  const accepted = stack.wdb
    .prepare(
      `
    SELECT count(*) n, count(DISTINCT credential) tickets FROM dispatch
    WHERE actor='reader' AND client='workbench' AND action='stock'`,
    )
    .get()
  assert.equal(accepted.n, count)
  assert.equal(accepted.tickets, 1)
  assert.equal(stack.stock(), 120)
}

test('T16 · 同一发布页和同一请求号按访客独立查库，撤回后两人均不能重读', async (t) => {
  const { f, stack, page, approved } = await inventory(t, {
    id: 'nb02',
    name: '宁波仓',
    team: 'ningbo',
    operator: 'visitor',
    reviewer: 'reviewer',
  })
  // The sample warehouse seeds the same quantity for every site.
  const db = new DatabaseSync(join(stack.warehouse, 'inventory.sqlite'))
  try {
    assert.equal(
      db.prepare("UPDATE stock SET available=37 WHERE site='nb02' AND sku='MILK-01'").run().changes,
      1,
    )
  } finally {
    db.close()
  }
  const input = { ...page, requestId: 'same', fields: ['sku', 'quantity'] }
  const read = (actor) => f.ok(sites + 'query', input, actor)
  const visitors = ['reader', 'visitor']
  for (const actor of visitors)
    assert.equal((await f.ok(sites + 'read', page, actor)).liveVersion, page.version)
  const expected = [
    { sku: 'MILK-01', quantity: 120 },
    { sku: 'MILK-01', quantity: 37 },
  ]
  assert.deepEqual(await Promise.all(visitors.map(read)), expected)
  assert.deepEqual(await Promise.all(visitors.map(read)), expected)
  const calls = stack.gdb
    .prepare("SELECT owner FROM calls WHERE origin='internal' AND action='stock.read' AND state='finished'")
    .all()
  assert.deepEqual(
    calls.map((call) => call.owner).sort(),
    visitors
      .map((actor) => owner(stack.cfg, { actor, application: 'workbench', channel: 'internal' }))
      .sort(),
  )
  const dispatched = stack.wdb
    .prepare("SELECT actor FROM dispatch WHERE action='stock' AND client='workbench' ORDER BY actor")
    .all()
  assert.deepEqual(
    dispatched.map((row) => row.actor),
    visitors,
  )
  assert.equal(stack.wdb.prepare('SELECT count(DISTINCT credential) AS n FROM dispatch').get().n, 2)
  await f.ok(sites + 'withdraw', {
    siteId: page.siteId,
    requestId: 'withdraw',
    expectedRevision: approved.revision,
  })
  for (const actor of visitors) {
    await f.reject(404, 'NOT_VISIBLE', sites + 'read', page, actor)
    await f.reject(404, 'NOT_VISIBLE', sites + 'query', input, actor)
  }
  assert.equal(stack.count('dispatch'), 2)
  const stock = stack.wdb.prepare("SELECT site, available FROM stock WHERE sku='MILK-01' ORDER BY site").all()
  assert.deepEqual(
    stock.map(({ site, available }) => [site, available]),
    [
      ['hz01', 120],
      ['nb02', 37],
    ],
  )
})

test(
  'T08/T47 · 500 次本人库存查询逐次回验、实收、结算，原号重放与撤回不增加调用',
  { timeout: 360000 },
  async (t) => {
    const { f, stack, page, approved, provider } = await inventory(t)
    const budget = () =>
      f.sql((db) => db.prepare("SELECT spent_e8,held_e8 FROM m_budget_ledger WHERE tenant_id='north'").get())
    const before = budget(),
      calls = provider.calls.length
    const input = (n) => ({ ...page, requestId: 'inventory-' + n, fields: ['sku', 'quantity'] })
    const read = async (n) =>
      assert.deepEqual(await f.ok(sites + 'query', input(n), 'reader'), { sku: 'MILK-01', quantity: 120 })
    for (let n = 1; n <= 500; n++) {
      await read(n)
      if (n === 2) reconcile(f, stack, 2)
    }
    await read(1)
    await read(500)
    await f.ok(sites + 'withdraw', {
      siteId: page.siteId,
      requestId: 'withdraw',
      expectedRevision: approved.revision,
    })
    for (const n of [1, 501]) await f.reject(404, 'NOT_VISIBLE', sites + 'query', input(n), 'reader')
    reconcile(f, stack, 500)
    assert.equal(provider.calls.length, calls)
    const after = budget()
    assert.equal(after.spent_e8 - before.spent_e8, 500 * unitE8)
    assert.equal(after.held_e8, before.held_e8)
  },
)

for (const adapter of ['existing', 'exchange', 'enterprise'])
  test('AC01/13/15/16 本人授权只按已发布页面的实际查询取票 · ' + adapter, async (t) => {
    const { f, stack, page } = await inventory(t, undefined, adapter)
    const db = new DatabaseSync(join(stack.config.folder, 'authority.sqlite'), { readOnly: true })
    t.after(() => db.close())
    const log = (kind) =>
      db.prepare("SELECT count(*) n FROM custody_log WHERE approval='site' AND kind=?").get(kind).n
    const query = (requestId) =>
      f.call(sites + 'query', { ...page, requestId, fields: ['sku', 'quantity'] }, 'reader')
    assert.equal(log('resolve'), 0)
    assert.equal(log('issue'), adapter === 'existing' ? 1 : 0)
    assert.equal(stack.count('dispatch'), 0)
    if (adapter === 'exchange') {
      const missing = omitCustodyAudience(t, stack)
      const response = await query('missing-audience')
      missing.mock.restore()
      assert.notEqual(response.status, 200, JSON.stringify(response))
      assert.equal(log('issue'), 0)
      assert.equal(stack.count('dispatch'), 0)
    }
    for (const id of ['first', 'second']) {
      const response = await query(id)
      assert.deepEqual(response, { status: 200, body: { sku: 'MILK-01', quantity: 120 } })
    }
    assert.equal(log('issue'), 1)
    assert.equal(log('resolve'), adapter === 'exchange' ? 2 : 1)
    assert.equal(stack.count('dispatch'), 2)
  })

import { handoff, request, resume, requirements } from './db03-dependencies.mjs'
import { creation } from './db03-creation.mjs'

test('T69 | 子单最小披露、仅登记需求，改口径或取消后不回填也不删除已发资源', async (t) => {
  const { f, key, read, update, issue, queue, tool, original, ok } = await handoff(t)
  const command = issue('tool')
  const ticket = await f.ok(request, command)
  assert.deepEqual(await f.ok(request, command), ticket)
  await f.reject(409, 'SUBMISSION_CONFLICT', request, { ...command, assignee: 'admin' })
  await f.reject(409, 'REVISION_CONFLICT', request, issue('tool'))
  await f.reject(403, 'FORBIDDEN', request, issue('skill', 'reviewer'))
  await f.reject(400, 'INVALID_REQUEST', request, {
    ...issue('skill'),
    parentDependencyId: ticket.dependencyId,
  })
  const reference = { dependencyId: ticket.dependencyId }
  const worker = await read(ticket, 'reader')
  assert.deepEqual(Object.keys(worker).sort(), [
    'check',
    'dependencyId',
    'kind',
    'owner',
    'phase',
    'revision',
    'scope',
    'worker',
  ])
  assert.equal(worker.owner, false)
  assert.equal(worker.worker, true)
  assert.deepEqual(worker.scope.example, { store: 'sample_1' })
  assert.deepEqual(worker.scope.outputs, requirements.items[0].outputs)
  assert.doesNotMatch(JSON.stringify(worker), /STORE-552|PRIVATE-GOAL|禁止发货|clerk|reader|admin|HZ01|NB02/)
  assert.equal((await read(ticket)).assignee, 'reader')
  assert.deepEqual(
    (await f.ok(resume, { inbox: true }, 'reader')).items.map((v) => v.dependencyId),
    [ticket.dependencyId],
  )
  assert.deepEqual((await f.ok(resume, { inbox: true }, 'reviewer')).items, [])
  await f.reject(404, 'NOT_VISIBLE', resume, reference, 'reviewer')
  await f.reject(404, 'NOT_VISIBLE', resume, reference, 'reader', 'store')
  await f.reject(404, 'NOT_VISIBLE', resume, key, 'reader')
  await f.reject(404, 'NOT_VISIBLE', creation + 'read', { creationId: key.creationId }, 'reader')
  await f.reject(404, 'NOT_VISIBLE', request, issue('tool', 'admin'), 'reader')
  await f.reject(404, 'NOT_VISIBLE', request, update(ticket, 'cancel'), 'reader')
  await f.reject(
    404,
    'NOT_VISIBLE',
    request,
    update(ticket, 'return', { reason: 'no_interface' }),
    'reviewer',
  )
  const pending = await f.ok(request, update(ticket, 'return', { reason: 'no_interface' }), 'reader')
  assert.equal(pending.phase, 'requirement')
  assert.equal((await read(ticket)).check, 'pending')
  assert.equal((await queue()).items[0].phase, 'requirement')
  assert.equal((await original()).revision, 1)
  const ref = await tool()
  const obsolete = await f.ok(request, update(pending, 'submit', { ref }), 'reader')
  const preview = await read(obsolete)
  assert.equal(preview.check, 'confirmed')
  assert.equal((await original()).config.tools.length, 0)
  const changed = await f.ok(creation + 'revise', {
    requestId: random(),
    creationId: key.creationId,
    expectedRevision: 1,
    goal: '改为门店汇总，不再需要库存明细',
    forbidden: '禁止提交',
    draftRevision: 1,
  })
  const mismatched = await read(obsolete)
  assert.ok(['changed', 'unavailable'].includes(mismatched.check))
  assert.ok(!mismatched.result)
  const denied = await f.call(
    request,
    update(obsolete, 'accept', { previewDigest: preview.result.previewDigest }),
  )
  assert.ok([404, 409].includes(denied.status))
  await f.ok(creation + 'cancel', {
    requestId: random(),
    creationId: key.creationId,
    expectedRevision: changed.revision,
  })
  await f.reject(404, 'NOT_VISIBLE', resume, reference, 'reader')
  assert.equal((await original()).config.tools.length, 0)
  assert.equal(
    (await ok('readResult', { serviceId: ref.serviceId, version: ref.serviceVersion })).state,
    'published',
  )
})

test('T69 | 先交回的旧技能单位不匹配，拒绝后仅更新显式选中的确切版本', async (t) => {
  const { f, read, update, assign, confirm, skill, original } = await handoff(t)
  const old = structuredClone(requirements)
  old.items[0].outputs[1].unit = '箱'
  const initial = await assign('skill')
  const first = await skill(old)
  const correct = await skill(requirements, 1)
  const stale = await f.ok(request, update(initial, 'submit', { ref: first }))
  assert.equal((await read(stale)).check, 'changed')
  assert.ok(!(await read(stale)).result)
  assert.equal((await original()).revision, 1)
  await f.ok(request, update(stale, 'decline'))
  const ticket = await assign('skill')
  const ready = await f.ok(request, update(ticket, 'submit', { ref: correct }))
  const approve = await confirm(ready)
  await f.reject(409, 'REVISION_CONFLICT', request, {
    ...approve,
    requestId: random(),
    previewDigest: 'wrong',
  })
  await f.ok(request, approve)
  await f.reject(409, 'REVISION_CONFLICT', request, { ...approve, requestId: random() })
  assert.deepEqual((await original()).config.skills, [{ id: correct.id, version: correct.version }])
})

test('T69 | 重新匹配已删除的缺口后，旧方案的交回结果不能覆盖当前稿', async (t) => {
  const { f, key, read, assign, update, skill, confirm, original } = await handoff(t)
  const ticket = await assign('skill')
  const submitted = await f.ok(request, update(ticket, 'submit', { ref: await skill() }))
  const previous = await confirm(submitted)
  const changed = await f.ok(creation + 'match', {
    creationId: key.creationId,
    expectedRevision: 1,
    requestId: random(),
    query: '门店库存',
    requirements,
    maxCostE8: 100,
  })
  assert.notEqual(changed.planId, key.planId)
  assert.ok(!changed.gaps.some((g) => g.expectedKind === 'skill'))
  const invalid = await read(ticket)
  assert.ok(!invalid.result)
  assert.notEqual(invalid.check, 'confirmed')
  assert.equal((await f.call(request, previous)).status, 404)
  assert.equal((await original()).revision, 1)
})
for (const kind of ['skill', 'service']) {
  test('T67/T69 | ' + kind + ' 交回并采纳后重配原需求，旧交付不可替代改过的用途或字段', async (t) => {
    const { f, key, plan, assign, update, confirm, skill, tool, original } = await handoff(t, undefined, kind)
    const ticket = await assign(kind)
    const linked = kind === 'skill' ? await assign('tool') : null
    const ref = await tool()
    const returned = kind === 'skill' ? await skill() : ref
    const submitted = await f.ok(
      request,
      update(ticket, 'submit', { ref: returned }),
      kind === 'skill' ? 'admin' : 'reader',
    )
    await f.ok(request, await confirm(submitted))
    if (linked) {
      const next = await f.ok(request, update(linked, 'submit', { ref }), 'reader')
      await f.ok(request, await confirm(next))
    }
    const current = await original()
    const body = {
      creationId: key.creationId,
      requestId: random(),
      expectedRevision: current.revision,
      query: plan.query,
      maxCostE8: plan.maxCostE8,
      requirements,
      needs: plan.needs,
    }
    const rematch = async (change = {}) =>
      f.ok(creation + 'match', { ...body, requestId: random(), ...change })
    const chosen = await rematch()
    assert.deepEqual(chosen.gaps, [])
    assert.equal(chosen.state, 'ready')
    assert.deepEqual(chosen.needs, plan.needs)
    assert.equal(chosen.draftRevision, current.revision)
    assert.equal(chosen.costE8, 7)
    const attached = chosen.selections.find((s) => s.ref.kind === kind)
    assert.equal(attached.calls, 0)
    assert.equal(attached.costE8, 0)
    assert.deepEqual(
      attached.ref,
      kind === 'skill' ? returned : { kind: 'service', id: ref.serviceId, version: ref.serviceVersion },
    )
    assert.deepEqual((await rematch()).selections, chosen.selections)
    const altered = await rematch({ needs: [{ ...plan.needs[0], title: '核算运费' }] })
    assert.ok(altered.gaps.some((g) => g.expectedKind === kind))
    const changed = structuredClone(requirements)
    changed.items[0].version++
    assert.ok((await rematch({ requirements: changed })).gaps.some((g) => g.expectedKind === kind))
  })
}
