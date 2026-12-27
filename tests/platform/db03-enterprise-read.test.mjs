import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { owner } from '../../services/gateway/src/config.ts'
import { random } from '../authorization/support.mjs'
import { startEnterprise } from './db03-enterprise-fixture.mjs'
import { tenant } from './db03-fixture.mjs'
import { allow, journey, openJob } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'

const sites = '/api/v1/sites/'
const unitE8 = 7

// Visitors are independent of the author, reviewer and gateway administrators.
async function inventory(t, secondSite) {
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
        siteInventory: 'exchange',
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
