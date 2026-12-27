import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAgentPath, isGrant } from '@mira/contracts/platform'
import { tenant } from './db03-fixture.mjs'
import { agentId, agents, candidate, journey, publish, route } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'

const api = '/api/v1/',
  grants = api + 'grants/'
async function regional(t, maximum) {
  const north = tenant('north')
  north.members.find((x) => x.actor === 'admin').permissions.push('jobs.receive')
  north.members.find((x) => x.actor === 'reader').permissions.push('jobs.deliver')
  north.members.push({
    actor: 'sponsor',
    tokenEnv: 'TEST_NORTH_SPONSOR',
    space: 'region',
    node: false,
    permissions: ['spaces.list', 'jobs.read', 'grants.sponsors', 'grants.sponsor', 'grants.unsponsor'],
  })
  north.spaces.push({ spaceId: 'region', name: '区域', owner: 'sponsor', members: ['sponsor', 'admin'] })
  if (maximum != null)
    north.limits = [{ rule: 3, dimension: 'space', subject: 'region', period: 'lifetime', limitE8: maximum }]
  const { f, provider } = await journey(t, { capabilities: ['jobs'], tenants: [north, tenant('south')] })
  const { version } = await publish(f, await candidate(f))
  const request = {
    requestId: 'issue',
    expectedRevision: 0,
    agentId,
    version,
    targetKind: 'space',
    target: 'store',
    purpose: 'chat',
    fields: ['text', 'deliver'],
    payer: 'sponsor',
    sponsorSpace: 'region',
    expiresMs: Date.now() + 360000,
  }
  for (const change of [
    { payer: 'consumer' },
    { sponsorSpace: 'sales' },
    { sponsorSpace: 'store' },
    { targetKind: 'member', target: 'reader' },
  ])
    await f.reject(400, 'INVALID_REQUEST', grants + 'issue', { ...request, ...change })
  const issued = await f.ok(grants + 'issue', request)
  assert.ok(isGrant(issued))
  const { basisId, digest, sponsorship } = issued
  assert.equal(sponsorship, 'pending')
  const list = async () => (await f.ok(grants + 'sponsors', {}, 'sponsor')).items
  assert.deepEqual(await list(), [])
  const ticket = { requestId: 'approve', expectedRevision: 1, basisId, digest }
  await f.ok(grants + 'approve', ticket, 'reviewer')
  const offer = (await list())[0]
  assert.ok(isGrant(offer))
  assert.equal(offer.basisId, basisId)
  assert.equal(offer.digest, digest)
  assert.equal(offer.sponsorSpace, 'region')
  const agree = { ...ticket, requestId: 'sponsor', expectedRevision: 2 }
  const accept = { requestId: 'accept', basisId, expectedRevision: 2, fields: request.fields }
  await f.reject(403, 'FORBIDDEN', api + 'bindings/accept', accept, 'admin', 'store')
  await f.reject(403, 'FORBIDDEN', grants + 'sponsor', agree)
  await f.reject(409, 'REVISION_CONFLICT', grants + 'sponsor', { ...agree, digest: 'other' }, 'sponsor')
  const approved = await f.ok(grants + 'sponsor', agree, 'sponsor')
  assert.equal(approved.sponsorship, 'approved')
  assert.deepEqual(await f.ok(grants + 'sponsor', agree, 'sponsor'), approved)
  const result = await f.ok(
    api + 'bindings/accept',
    { ...accept, expectedRevision: approved.revision },
    'admin',
    'store',
  )
  const active = await f.ok(
    api + 'deployments/activate',
    { requestId: 'open', basisId, expectedRevision: result.revision, automatic: true },
    'admin',
    'store',
  )
  const revoke = () =>
    f.ok(grants + 'unsponsor', { ...ticket, requestId: 'end', expectedRevision: active.revision }, 'sponsor')
  const resolve = () => f.ok(agents + 'resolveRoute', { agentId, basisId }, 'reader', 'store')
  const submit = (submissionId, recipient) =>
    f.ok('/api/jobs', { agentId, submissionId, text: '请核对', basisId, recipient }, 'reader', 'store')
  return { f, provider, resolve, submit, revoke, version, basisId, active }
}

test('X03 | the regional sponsor pays store compute and model charges, gains no answer, and cannot be substituted', async (t) => {
  const { f, resolve, submit, revoke, version, basisId, provider } = await regional(t)
  const selection = await resolve()
  assert.ok(isAgentPath(selection))
  assert.equal(selection.payer, 'sponsor')
  assert.equal(selection.sponsorship, 'approved')
  await route(f, version, { target: 'store' })
  await f.reject(409, 'ROUTE_REQUIRED', agents + 'resolveRoute', { agentId }, 'reader', 'store')
  await f.reject(
    409,
    'ROUTE_CHANGED',
    '/api/jobs',
    {
      agentId,
      submissionId: 'misread',
      text: '核实',
      basisId,
      selection: { ...selection, sponsorSpace: 'sales' },
    },
    'reader',
    'store',
  )
  const first = await submit('first', 'admin')
  await runNode(f, 'node', first.jobId)
  const read = () => f.ok(api + 'jobs/read', { jobId: first.jobId }, 'reader', 'store')
  assert.equal((await read()).answer.text, '库存已核对')
  await f.reject(404, 'NOT_VISIBLE', api + 'jobs/read', { jobId: first.jobId }, 'sponsor')
  const [entry] = (await f.ok(api + 'jobs/inbox', {}, 'admin', 'store')).items
  const delivery = { deliveryId: entry.deliveryId }
  const receive = () => f.ok(api + 'jobs/receive', delivery, 'admin', 'store')
  assert.deepEqual(await receive(), { ...delivery, text: '库存已核对' })
  await f.reject(403, 'FORBIDDEN', api + 'jobs/receive', delivery, 'sponsor')
  const charges = () =>
    f.sql((db) =>
      db
        .prepare(
          `
    SELECT c.purpose,c.producer,c.payer,c.space_id,c.state,f.producer_space FROM m_metered_call c
      JOIN m_charge_basis f USING(tenant_id,origin_key) WHERE f.basis_id=? ORDER BY c.purpose`,
        )
        .all(basisId)
        .map((r) => Object.values(r)),
    )
  assert.deepEqual(
    charges(),
    ['model.chat', 'runtime.compute'].map((p) => [p, 'reader', 'sponsor', 'region', 'settled', 'store']),
  )
  const waiting = await submit('pending')
  const calls = provider.calls.length
  const stopped = await revoke()
  assert.equal(stopped.state, 'active')
  assert.equal(stopped.sponsorship, 'revoked')
  await f.start()
  assert.deepEqual(await receive(), { ...delivery, text: '库存已核对' })
  assert.equal((await read()).answer.text, '库存已核对')
  await f.reject(409, 'NO_ROUTE', agents + 'resolveRoute', { agentId, basisId }, 'reader', 'store')
  await f.reject(
    403,
    'FORBIDDEN',
    api + 'runtime/claim',
    { requestId: 'recheck', jobId: waiting.jobId },
    'node',
  )
  await f.reject(
    403,
    'FORBIDDEN',
    '/api/jobs',
    { sessionId: first.sessionId, expectedRound: 1, submissionId: 'next', text: '继续' },
    'reader',
    'store',
  )
  assert.equal(provider.calls.length, calls)
  assert.equal(charges().length, 2)
})

test('X03 | one separate sponsor cap blocks allocation even when the caller has a large unused budget', async (t) => {
  const { f, submit, basisId } = await regional(t, 99)
  const { jobId } = await submit('over-quota')
  await f.reject(429, 'BUDGET_EXCEEDED', api + 'runtime/claim', { jobId, requestId: 'cap' }, 'node')
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_charge_basis WHERE basis_id=?').get(basisId).n),
    0,
  )
})

test('X03 | revocation after sending preserves original liability until a late receipt, with no new dispatch', async (t) => {
  const { f, submit, revoke, basisId, provider } = await regional(t)
  const { jobId } = await submit('sent')
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers()
  provider.state.pause = () => {
    started.resolve()
    return resume.promise
  }
  const process = runNode(f, 'node', jobId)
  try {
    await Promise.race([
      started.promise,
      process.then(() => assert.fail('executor returned before delivery')),
    ])
    await revoke()
  } finally {
    resume.resolve()
  }
  await process
  const settled = f.sql((db) =>
    db
      .prepare(
        `
    SELECT c.payer,c.space_id,c.state,r.amount_e8 FROM m_metered_call c JOIN m_charge_basis f USING(tenant_id,origin_key)
    JOIN m_usage_report r USING(tenant_id,origin_key) WHERE f.basis_id=? AND c.purpose='model.chat'`,
      )
      .get(basisId),
  )
  assert.deepEqual({ ...settled }, { payer: 'sponsor', space_id: 'region', state: 'settled', amount_e8: 10 })
})
