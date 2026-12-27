import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { db03Fixture } from './db03-fixture.mjs'
import { delivery } from './db03-events.mjs'
import { key } from './fixture.mjs'

const feed = '/api/enterprise/space-events'
const mode = '/api/v1/spaces/mode/'
const session = '/api/v1/session'
const list = '/api/v1/spaces/list'
const command = (body) => ({ requestId: randomUUID(), ...body })
const hash = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const person = (subject) => ({ issuer: 'unbound', subject })
const members = (spaceId) => ['admin', 'reader', ...(spaceId === 'sales' ? ['reviewer'] : [])].map(person)
const spaces = (revision = 1) =>
  ['sales', 'store'].map((spaceId) => ({
    digest: hash(members(spaceId)),
    externalSpaceId: 'ext-' + spaceId,
    name: spaceId === 'sales' ? '销售' : '门店',
    revision: spaceId === 'sales' ? revision : 1,
    spaceId,
    state: 'active',
  }))
const checkpoint = (items, handover, validity = 300000) => ({
  asOf: new Date().toISOString(),
  validUntil: new Date(Date.now() + validity).toISOString(),
  count: items.length,
  digest: hash(items),
  spaces: items,
  ...(handover ? { handover } : {}),
})
const snapshot = (spaceId, revision = 1, all = members(spaceId)) => ({
  snapshotId: randomUUID(),
  throughRevision: revision,
  part: 1,
  parts: 1,
  count: all.length,
  digest: hash(all),
  members: all,
})
const event = (type, revision, payload, spaceId = 'sales', modeEpoch = 2) => ({
  contractVersion: 'space/1',
  source: 'org',
  tenantId: 'north',
  modeEpoch,
  eventId: randomUUID(),
  type: 'space.' + type,
  revision,
  occurredAt: new Date().toISOString(),
  payload,
  ...(type === 'checkpoint' ? {} : { externalSpaceId: 'ext-' + spaceId }),
})
const confirm = (preview, expectedRevision = 1) =>
  command({
    expectedRevision,
    previewId: preview.previewId,
    digest: preview.digest,
  })
async function setup(t) {
  const f = await db03Fixture(t, { capabilities: ['sp1'] })
  f.env.SPACE_KEY = key()
  f.config.tenants[0].spaceEvents = {
    source: 'org',
    audience: 'directory',
    epoch: 1,
    keyEnv: 'SPACE_KEY',
    maxAgeMs: 300000,
  }
  await f.start()
  return f
}

async function stage(f) {
  const proposal = () => command({ expectedRevision: 1, mode: 'push' })
  const begin = await f.ok(mode + 'preview', proposal())
  assert.equal(begin.ready, false)
  assert.equal(begin.modeEpoch, 2)
  const sales = event('members.snapshot', 1, snapshot('sales'))
  assert.equal((await delivery(f, feed, sales, { key: key() })).status, 403)
  assert.equal((await delivery(f, feed, sales, { audience: 'other' })).status, 403)
  assert.equal((await delivery(f, feed, sales, { epoch: 2 })).status, 403)
  assert.equal(
    (await delivery(f, feed, { ...sales, payload: { ...sales.payload, role: 'owner' } })).status,
    400,
  )
  assert.equal((await delivery(f, feed, { ...sales, tenantId: 'south' })).status, 403)
  assert.equal((await delivery(f, '/api/v1/directory/events', sales)).status, 202)
  assert.equal((await delivery(f, feed, sales)).status, 202)
  assert.equal(
    (await delivery(f, feed, event('members.snapshot', 1, snapshot('store'), 'store'))).status,
    202,
  )
  assert.equal((await delivery(f, feed, event('checkpoint', 1, checkpoint(spaces(), 'push')))).status, 202)
  assert.equal((await f.ok(list)).mode, 'manual')
  const preview = await f.ok(mode + 'preview', proposal())
  assert.equal(preview.ready, true)
  const mine = (await f.ok('/api/v1/spaces/list')).pending
  const review = (await f.ok('/api/v1/spaces/list', {}, 'reviewer')).pending
  assert.equal(mine.proposedByMe, true)
  assert.equal(review.proposedByMe, false)
  for (const restricted of ['proposer', 'actor', 'identityEpoch']) assert.equal(restricted in review, false)
  await f.reject(403, 'FORBIDDEN', mode + 'commit', confirm(preview))
  await f.ok(mode + 'commit', confirm(preview), 'reviewer')
  const ack = await delivery(f, feed + '/' + sales.eventId + '?modeEpoch=2')
  assert.equal(ack.body.status, 'applied')
  assert.equal((await f.ok(list)).mode, 'push')
  return sales
}

test('T20 | prepared, reviewed switch, repairs a lost removal without restoring the old role', async (t) => {
  const f = await setup(t)
  await f.ok(
    '/api/v1/spaces/role',
    command({
      actor: 'reader',
      spaceId: 'sales',
      role: 'developer',
      expectedRevision: 1,
    }),
  )
  const sales = await stage(f)
  assert.equal((await delivery(f, feed, sales)).status, 200)
  await f.reject(
    403,
    'FORBIDDEN',
    '/api/v1/spaces/add',
    command({
      actor: 'reviewer',
      spaceId: 'store',
      expectedRevision: 2,
    }),
  )
  const rejoin = event('member.added', 3, person('reader'))
  assert.equal((await delivery(f, feed, rejoin)).status, 202)
  const gap = await f.ok(list, {}, 'admin', '@personal')
  assert.equal(gap.repairFrom, 'SP1-2-1')
  assert.ok(gap.items.find((space) => space.spaceId === 'sales').gap)
  assert.equal((await f.ok(list, {}, 'reader', 'store')).repairFrom, undefined)
  await f.reject(403, 'FORBIDDEN', session, {}, 'reader', 'sales')
  assert.equal((await f.ok(session, {}, 'reader', 'store')).space, 'store')
  await f.stop()
  await f.start()
  await f.reject(403, 'FORBIDDEN', session, {}, 'reader', 'sales')
  assert.equal((await delivery(f, feed, event('member.removed', 2, person('reader')))).status, 200)
  assert.equal((await delivery(f, feed, rejoin)).status, 200)
  const joined = (await f.ok('/api/v1/spaces/members', { spaceId: 'sales' })).items.find(
    (u) => u.actor === 'reader',
  )
  assert.deepEqual(joined, { actor: 'reader', role: 'member', epoch: 2 })
  const high = event('checkpoint', 2, checkpoint(spaces(4)))
  assert.equal((await delivery(f, feed, high)).status, 202)
  await f.reject(403, 'FORBIDDEN', session, {}, 'reader', 'sales')
  const latest = event('updated', 4, { name: '销售' })
  assert.equal((await delivery(f, feed, latest)).status, 200)
  assert.equal((await f.ok(list, {}, 'reviewer')).repairFrom, 'SP1-2-2')
  assert.equal((await f.ok(session, {}, 'reader', 'sales')).space, 'sales')
  assert.equal((await delivery(f, feed, event('checkpoint', 3, checkpoint(spaces(4), 'manual')))).status, 200)
  const back = await f.ok(mode + 'preview', command({ mode: 'manual', expectedRevision: 2 }))
  assert.equal(back.ready, true)
  await f.ok(mode + 'commit', confirm(back, 2), 'reviewer')
  assert.equal((await f.ok(list)).mode, 'manual')
  assert.equal((await f.ok(list)).repairFrom, undefined)
  assert.equal((await delivery(f, feed, event('member.added', 5, person('reader')))).status, 403)
})

test('T20 | cancellation retires a candidate epoch and leaves the active manual writer intact', async (t) => {
  const f = await setup(t)
  const begin = await f.ok(mode + 'preview', command({ mode: 'push', expectedRevision: 1 }))
  await f.ok(mode + 'cancel', confirm(begin))
  const next = await f.ok(mode + 'preview', command({ mode: 'push', expectedRevision: 1 }))
  assert.ok(next.modeEpoch > begin.modeEpoch)
  assert.equal((await delivery(f, feed, event('members.snapshot', 1, snapshot('sales')))).status, 403)
  assert.equal((await f.ok(list)).mode, 'manual')
})

test('T20 | an out-of-order snapshot waits for every part and a disputed revision cannot grant access', async (t) => {
  const f = await setup(t)
  await stage(f)
  const remaining = [person('admin'), person('reviewer')]
  const common = { ...snapshot('sales', 2, remaining), parts: 2 }
  const page = (part) =>
    event('members.snapshot', 2, {
      ...common,
      part,
      members: [remaining[part - 1]],
    })
  const tail = page(2)
  assert.equal((await delivery(f, feed, tail)).status, 202)
  await f.reject(403, 'FORBIDDEN', session, {}, 'reader', 'sales')
  assert.equal((await f.ok(session, {}, 'reader', 'store')).space, 'store')
  assert.equal((await delivery(f, feed, page(1))).status, 200)
  assert.equal((await delivery(f, feed, tail)).status, 200)
  const current = await f.ok('/api/v1/spaces/members', { spaceId: 'sales' })
  assert.deepEqual(current.items.map((item) => item.actor).sort(), ['admin', 'reviewer'])
  await f.reject(403, 'FORBIDDEN', session, {}, 'reader', 'sales')
  const dispute = page(1)
  dispute.payload.members = [person('reader')]
  assert.equal((await delivery(f, feed, dispute)).status, 409)
  await f.reject(403, 'FORBIDDEN', session, {}, 'admin', 'sales')
  await f.stop()
  await f.start()
  await f.reject(403, 'FORBIDDEN', session, {}, 'reader', 'sales')
})

test('T20 | human directory reconciliation cannot claim or remove an independent staff principal', async (t) => {
  const { allow, journey } = await import('./db03-journey.mjs')
  const { f } = await journey(t, {
    capabilities: ['jobs', 'staff', 'sp1'],
    setup(f) {
      f.env.SPACE_KEY = key()
      const company = f.config.tenants[0]
      company.spaceEvents = {
        source: 'org',
        audience: 'directory',
        epoch: 1,
        keyEnv: 'SPACE_KEY',
        maxAgeMs: 300000,
      }
      company.staffPrincipals = [{ staffId: 'counter', principal: 'pos01', spaceId: 'sales' }]
      allow(f, 'admin', 'staff', 'admin read supervise')
    },
  })
  await f.ok(
    '/api/v1/staff/create',
    command({
      staffId: 'counter',
      title: '库存核验员',
      supervisor: 'admin',
      expectedRevision: 0,
    }),
  )
  const people = await f.ok('/api/v1/spaces/members', { spaceId: 'sales' })
  assert.equal(
    people.items.some((item) => item.actor === 'pos01'),
    false,
  )
  await f.reject(
    403,
    'FORBIDDEN',
    '/api/v1/spaces/transfer',
    command({
      actor: 'pos01',
      spaceId: 'sales',
      expectedRevision: 1,
    }),
  )
  await f.reject(
    404,
    'NOT_VISIBLE',
    '/api/v1/spaces/remove',
    command({
      actor: 'pos01',
      spaceId: 'sales',
      expectedRevision: 1,
    }),
  )
  await stage(f)
  const staff = f.sql((db) =>
    db
      .prepare(
        "SELECT active,membership_epoch FROM m_space_member WHERE tenant_id='north' AND space_id='sales' AND member_id='pos01'",
      )
      .get(),
  )
  assert.deepEqual([staff.active, staff.membership_epoch], [1, 1])
})
