import { stockBinding } from './db03-tool-samples.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { agentId, allow, baseConfig, journey, readyRelease, route } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'
import { eventually } from '../authorization/support.mjs'

const jobs = '/api/v1/jobs/'
const command = (fields) => ({ requestId: randomUUID(), ...fields })
const fields = ['text', 'deliver']
const setup = (f) => {
  allow(f, 'admin', 'jobs', 'deliver')
  allow(f, 'admin', 'grants', 'restrict')
  allow(f, 'reviewer', 'jobs', 'receive')
  allow(f, 'reader', 'jobs', 'receive')
}
const start = (extra) => (t) =>
  journey(t, {
    capabilities: ['jobs'],
    setup(f) {
      setup(f)
      extra?.(f)
    },
  })
const input = (basisId, recipient = 'reader') => ({
  submissionId: randomUUID(),
  agentId,
  basisId,
  text: '请核对内部材料，禁止复制问题',
  recipient,
})
const list = async (f, user = 'reader', space = 'sales') =>
  (await f.ok(jobs + 'inbox', {}, user, space)).items
const read = (f, deliveryId, user = 'reader', space = 'sales') =>
  f.ok(jobs + 'receive', { deliveryId }, user, space)
const hidden = (f, deliveryId, user = 'reader', space = 'sales') =>
  f.reject(404, 'NOT_VISIBLE', jobs + 'receive', { deliveryId }, user, space)
const edit = (jobId, expectedRevision, recipient) => command({ jobId, expectedRevision, recipient })

test('T11 X03 X23 | a separate recipient reads only the final answer until replaced or withdrawn', async (t) => {
  const { f, provider } = await start()(t)
  const { basisId } = await readyRelease(f, { fields })
  const sender = (await f.ok('/api/v1/session')).permissions
  const receiver = (await f.ok('/api/v1/session', {}, 'reviewer')).permissions
  assert.ok(sender.includes('jobs.deliver') && !sender.includes('jobs.receive'))
  assert.ok(
    receiver.includes('jobs.receive') &&
      !receiver.includes('jobs.read') &&
      !receiver.includes('jobs.deliver'),
  )
  const selection = (await f.ok('/api/v1/agents/available')).items.find((item) => item.basisId === basisId)
  assert.ok(selection.fields.includes('deliver'))
  const first = { ...input(basisId), selection }
  await f.reject(409, 'ROUTE_CHANGED', '/api/jobs', {
    ...first,
    selection: { ...selection, fields: ['text'] },
  })
  const submit = await f.ok('/api/jobs', first)
  assert.deepEqual(submit.selection, selection)
  const { jobId, sessionId } = submit
  assert.deepEqual(await f.ok('/api/jobs', first), submit)
  await f.reject(409, 'SUBMISSION_CONFLICT', '/api/jobs', { ...first, recipient: 'reviewer' })
  assert.deepEqual(await list(f), [])
  assert.deepEqual(await f.ok(jobs + 'delivery', { jobId }), {
    revision: 1,
    state: 'waiting',
    recipient: 'reader',
    allowed: true,
  })
  await f.reject(403, 'FORBIDDEN', jobs + 'delivery', { jobId }, 'reader')
  await f.reject(403, 'FORBIDDEN', jobs + 'inbox', {}, 'admin')
  provider.state.response = '本次核对完成'
  assert.equal((await runNode(f, 'node', jobId)).state, 'done')
  assert.doesNotMatch(JSON.stringify(provider.calls.at(-1).request.messages), /recipient|reader/)
  const [one] = await list(f)
  assert.deepEqual(Object.keys(one).sort(), ['completedMs', 'deliveryId'])
  const { deliveryId } = one
  assert.deepEqual(await read(f, deliveryId), { deliveryId, text: provider.state.response })
  assert.deepEqual(await list(f, 'reviewer'), [])
  await hidden(f, deliveryId, 'reviewer')
  await hidden(f, deliveryId, 'reader', 'store')
  for (const action of ['read', 'events', 'answer'])
    await f.reject(404, 'NOT_VISIBLE', jobs + action, { jobId }, 'reader')
  assert.equal((await f.ok(jobs + 'list', {}, 'reader')).items.length, 0)
  const change = edit(jobId, 1, 'reviewer')
  await f.reject(409, 'REVISION_CONFLICT', jobs + 'deliver', edit(jobId, 1, 'reader'))
  assert.equal((await list(f))[0].deliveryId, deliveryId)
  const moved = await f.ok(jobs + 'deliver', change)
  assert.deepEqual(moved, { revision: 2 })
  assert.deepEqual(await f.ok(jobs + 'deliver', change), moved)
  await f.reject(409, 'SUBMISSION_CONFLICT', jobs + 'deliver', { ...change, recipient: null })
  await f.reject(409, 'REVISION_CONFLICT', jobs + 'deliver', edit(jobId, 1, null))
  await f.stop()
  await f.start()
  await hidden(f, deliveryId)
  assert.deepEqual(await list(f), [])
  const [second] = await list(f, 'reviewer')
  assert.notEqual(second.deliveryId, deliveryId)
  assert.equal((await read(f, second.deliveryId, 'reviewer')).text, provider.state.response)
  await f.reject(403, 'FORBIDDEN', jobs + 'read', { jobId }, 'reviewer')
  await f.ok(jobs + 'deliver', edit(jobId, 2, null))
  assert.deepEqual(await list(f, 'reviewer'), [])
  await hidden(f, second.deliveryId, 'reviewer')
  assert.deepEqual(await f.ok(jobs + 'deliver', change), moved)
  assert.deepEqual(await f.ok('/api/jobs', first), submit)
  assert.deepEqual(await list(f), [])
  assert.deepEqual(await list(f, 'reviewer'), [])
  assert.equal((await f.ok(jobs + 'read', { jobId })).answer.text, provider.state.response)
  await f.ok(jobs + 'deliver', edit(jobId, 3, 'reader'))
  assert.notEqual((await list(f))[0].deliveryId, deliveryId)
  await hidden(f, deliveryId)
  const follow = { submissionId: randomUUID(), sessionId, expectedRound: 1, text: '继续核对' }
  await f.reject(403, 'FORBIDDEN', '/api/jobs', { ...follow, recipient: 'reader' })
  const next = await f.ok('/api/jobs', follow)
  await f.reject(403, 'FORBIDDEN', jobs + 'deliver', edit(next.jobId, 0, 'reader'))
  assert.equal((await list(f)).length, 1)
})

test('T11 X03 | no personal route, absent member, mixed attachment or missing delivery permission can disclose', async (t) => {
  const { f } = await start((f) => allow(f, 'admin', 'jobs', 'receive'))(t)
  const narrow = await readyRelease(f)
  const shared = await route(f, narrow.version, {
    key: 'wide',
    target: 'store',
    fields: [...fields, 'files'],
  })
  const personal = await route(f, narrow.version, {
    key: 'direct',
    target: 'admin',
    targetKind: 'member',
    fields: ['text'],
  })
  const reject = (body, actor = 'admin', space = 'sales') =>
    f.reject(403, 'FORBIDDEN', '/api/jobs', body, actor, space)
  await reject(input(narrow.basisId))
  await reject(input(personal.basisId), 'admin', '@personal')
  for (const actor of ['admin', 'node', 'reviewer', 'unknown'])
    await reject(input(shared.basisId, actor), 'admin', 'store')
  await reject(input(shared.basisId, 'admin'), 'reader', 'store')
  const { fileId } = await f.ok(
    jobs + 'upload',
    command({
      name: '私有.csv',
      mediaType: 'text/csv',
      data: Buffer.from('sku,count\nprivate,3').toString('base64'),
    }),
    'admin',
    'store',
  )
  const mixed = { ...input(shared.basisId), fileIds: [fileId] }
  await reject(mixed, 'admin', 'store')
  await reject({ ...input(shared.basisId), needsInput: true }, 'admin', 'store')
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) AS n FROM m_job').get().n),
    0,
  )
  delete mixed.recipient
  const { jobId } = await f.ok('/api/jobs', mixed, 'admin', 'store')
  await runNode(f, 'node', jobId)
  await f.reject(403, 'FORBIDDEN', jobs + 'deliver', edit(jobId, 0, 'reader'), 'admin', 'store')
  assert.deepEqual(await list(f, 'reader', 'store'), [])
  const valid = await f.ok('/api/jobs', input(shared.basisId), 'admin', 'store')
  assert.equal((await f.ok(jobs + 'delivery', { jobId: valid.jobId }, 'admin', 'store')).state, 'waiting')
})

test('T11 8b | recipient identity and space epochs cannot revive old links or borrow a second basis', async (t) => {
  const { f } = await start()(t)
  const path = await readyRelease(f, { fields, target: 'store' })
  await route(f, path.version, { key: 'other', fields, target: 'store' })
  const { jobId } = await f.ok('/api/jobs', input(path.basisId), 'admin', 'store')
  await runNode(f, 'node', jobId)
  const inbox = () => list(f, 'reader', 'store')
  const [first] = await inbox()
  const update = (op, expectedRevision) =>
    f.ok(
      '/api/v1/spaces/' + op,
      command({ actor: 'reader', spaceId: 'store', expectedRevision }),
      'admin',
      'store',
    )
  const removed = await update('remove', 1)
  await update('add', removed.revision)
  assert.deepEqual(await f.ok(jobs + 'delivery', { jobId }, 'admin', 'store'), {
    revision: 1,
    state: 'blocked',
    allowed: true,
  })
  assert.deepEqual(await inbox(), [])
  await hidden(f, first.deliveryId, 'reader', 'store')
  await f.ok(jobs + 'deliver', edit(jobId, 1, 'reader'), 'admin', 'store')
  const [next] = await inbox()
  assert.notEqual(next.deliveryId, first.deliveryId)
  await f.ok(
    '/api/v1/bindings/narrow',
    command({ basisId: path.basisId, expectedRevision: path.revision, fields: ['text'] }),
    'admin',
    'store',
  )
  assert.deepEqual(await inbox(), [])
  await hidden(f, next.deliveryId, 'reader', 'store')
  assert.deepEqual(await f.ok(jobs + 'delivery', { jobId }, 'admin', 'store'), {
    revision: 2,
    state: 'blocked',
    allowed: false,
  })
  assert.equal((await f.ok(jobs + 'read', { jobId }, 'admin', 'store')).state, 'succeeded')
  await f.reject(403, 'FORBIDDEN', jobs + 'deliver', edit(jobId, 2, 'reader'), 'admin', 'store')
  await f.ok(jobs + 'deliver', edit(jobId, 2, null), 'admin', 'store')
})

test('T11 X23 | live receipt and source authorization are independent from the owner reading their answer', async (t) => {
  const { f } = await start()(t)
  const path = await readyRelease(f, { fields })
  const selection = (await f.ok('/api/v1/agents/available')).items.find(
    (item) => item.basisId === path.basisId,
  )
  const first = { ...input(path.basisId), selection }
  const receipt = await f.ok('/api/jobs', first)
  const { jobId } = receipt
  await runNode(f, 'node', jobId)
  const [one] = await list(f)
  await f.stop()
  const person = f.config.tenants[0].members.find((item) => item.actor === 'reader')
  person.permissions = person.permissions.filter((item) => item !== 'jobs.receive')
  await f.start()
  await f.reject(403, 'FORBIDDEN', jobs + 'receive', { deliveryId: one.deliveryId }, 'reader')
  await f.reject(403, 'FORBIDDEN', jobs + 'inbox', {}, 'reader')
  await f.stop()
  person.permissions.push('jobs.receive')
  f.sql(
    (db) =>
      db
        .prepare(
          "UPDATE m_member SET identity_epoch=identity_epoch+1 WHERE tenant_id='north' AND member_id='reader'",
        )
        .run(),
    false,
  )
  await f.start()
  await hidden(f, one.deliveryId)
  assert.deepEqual(await list(f), [])
  await f.ok(jobs + 'deliver', edit(jobId, 1, 'reader'))
  const [fresh] = await list(f)
  await f.ok(
    '/api/v1/grants/restrict',
    command({ basisId: path.basisId, expectedRevision: path.revision, fields: ['text'] }),
  )
  await hidden(f, fresh.deliveryId)
  assert.deepEqual(await f.ok('/api/jobs', first), receipt)
  await f.reject(409, 'ROUTE_CHANGED', '/api/jobs', { ...first, submissionId: randomUUID() })
  await f.reject(403, 'FORBIDDEN', '/api/jobs', input(path.basisId))
  await f.reject(403, 'FORBIDDEN', jobs + 'deliver', edit(jobId, 2, 'reviewer'))
  assert.equal((await f.ok(jobs + 'read', { jobId })).state, 'succeeded')
})

test('T11 X03 | same natural person cannot self-deliver, and sender authority loss blocks a separate reader', async (t) => {
  const { f } = await start((f) => {
    for (const member of f.config.tenants[0].members)
      if (['admin', 'reader'].includes(member.actor)) member.personId = 'one-person'
  })(t)
  const { basisId } = await readyRelease(f, { fields })
  await f.reject(403, 'FORBIDDEN', '/api/jobs', input(basisId))
  const { jobId } = await f.ok('/api/jobs', input(basisId, 'reviewer'))
  await runNode(f, 'node', jobId)
  const [first] = await list(f, 'reviewer')
  assert.ok(first.deliveryId)
  await f.stop()
  const sender = f.config.tenants[0].members.find((member) => member.actor === 'admin')
  sender.permissions = sender.permissions.filter((name) => name !== 'jobs.deliver')
  await f.start()
  assert.deepEqual(await list(f, 'reviewer'), [])
  await hidden(f, first.deliveryId, 'reviewer')
  await f.reject(403, 'FORBIDDEN', jobs + 'delivery', { jobId })
  await f.reject(403, 'FORBIDDEN', jobs + 'deliver', edit(jobId, 1, null))
  assert.equal((await f.ok(jobs + 'read', { jobId })).state, 'succeeded')
})

test('T11 8b | retaining the delivery field cannot bypass an invalidated original session', async (t) => {
  const { f } = await start()(t)
  const route = await readyRelease(f, { fields: [...fields, 'files'] })
  const { jobId } = await f.ok('/api/jobs', input(route.basisId))
  await runNode(f, 'node', jobId)
  const [one] = await list(f)
  assert.ok(one.deliveryId)
  await f.ok(
    '/api/v1/bindings/narrow',
    command({ basisId: route.basisId, expectedRevision: route.revision, fields }),
  )
  await f.reject(404, 'NOT_VISIBLE', jobs + 'read', { jobId })
  await hidden(f, one.deliveryId)
  assert.deepEqual(await list(f), [])
  const next = await f.ok('/api/jobs', input(route.basisId))
  await runNode(f, 'node', next.jobId)
  const [two] = await list(f)
  assert.notEqual(two.deliveryId, one.deliveryId)
  await f.ok(
    '/api/v1/grants/revoke',
    command({ basisId: route.basisId, expectedRevision: route.revision + 1 }),
  )
  await hidden(f, two.deliveryId)
  await f.reject(404, 'NOT_VISIBLE', jobs + 'read', { jobId: next.jobId })
  assert.deepEqual(await list(f), [])
})

test('T11 X03 | delivery is omitted from a streaming selection and adding it to the preview cannot unlock it', async (t) => {
  const { f } = await start()(t)
  const { basisId } = await readyRelease(f, { fields, config: { ...baseConfig, delivery: 'stream' } })
  const selection = (await f.ok('/api/v1/agents/available')).items.find((item) => item.basisId === basisId)
  assert.deepEqual(selection.fields, ['text'])
  const request = { ...input(basisId), selection }
  await f.reject(409, 'ROUTE_CHANGED', '/api/jobs', { ...request, selection: { ...selection, fields } })
  await f.reject(403, 'FORBIDDEN', '/api/jobs', request)
  delete request.recipient
  const accepted = await f.ok('/api/jobs', request)
  assert.deepEqual(accepted.selection, selection)
  await f.reject(403, 'FORBIDDEN', jobs + 'deliver', edit(accepted.jobId, 0, 'reader'))
})

test('T11 X23 | an enterprise receipt mixed into an answer remains with its operator, never redispatched', async (t) => {
  const { startEnterprise } = await import('./db03-enterprise-fixture.mjs')
  let gateway
  const { f } = await journey(t, {
    capabilities: ['jobs', 'enterprise'],
    async setup(f) {
      setup(f)
      allow(f, 'reader', 'agents', 'decide')
      gateway = await startEnterprise(t, f)
    },
  })
  const tool = 'submit_outbound'
  const { basisId } = await readyRelease(f, {
    fields: [...fields, 'tools'],
    second: 'reader',
    config: { ...baseConfig, tools: [tool].map(stockBinding) },
  })
  const selection = (await f.ok('/api/v1/agents/available')).items.find((item) => item.basisId === basisId)
  assert.deepEqual(selection.fields, ['text', 'tools'])
  assert.deepEqual(selection.tools, [stockBinding(tool)])
  const task = { ...input(basisId), tool: stockBinding(tool), selection }
  await f.reject(403, 'FORBIDDEN', '/api/jobs', task)
  assert.equal(gateway.count('dispatch'), 0)
  delete task.recipient
  const { jobId } = await f.ok('/api/jobs', task)
  const api = '/api/v1/enterprise/'
  const prepared = await f.ok(
    api + 'prepare',
    command({ jobId, tool, args: { sku: 'MILK-01', quantity: 1 }, step: 'stock', ordinal: 1 }),
  )
  const id = prepared.id
  const ready = await f.ok(
    api + 'confirm',
    command({ id, decision: 'confirm', expectedRevision: prepared.revision }),
  )
  const challenge = await f.ok(api + 'dispatch', command({ id, expectedRevision: ready.revision }))
  await gateway.authorize(challenge.url)
  const accepted = await f.ok(api + 'continue', command({ id, expectedRevision: challenge.revision }))
  await gateway.decide(accepted.operationId, 'approve')
  await gateway.decide(accepted.operationId, 'execute')
  const status = () =>
    gateway.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(accepted.operationId)?.status
  await eventually(() => status() === 'done')
  assert.equal((await f.ok(api + 'receipt', { id })).status, 'succeeded')
  const received = await f.ok(jobs + 'read', { jobId })
  const resumed = await f.ok(
    jobs + 'resume',
    command({ jobId, expectedRevision: received.revision, receiptOnly: false }),
  )
  assert.equal((await runNode(f, 'node', resumed.attemptId)).state, 'done')
  const sent = gateway.count('dispatch')
  assert.equal((await f.ok(jobs + 'read', { jobId })).state, 'succeeded')
  assert.deepEqual(await f.ok(jobs + 'delivery', { jobId }), { revision: 0, state: 'none', allowed: false })
  await f.reject(403, 'FORBIDDEN', jobs + 'deliver', edit(jobId, 0, 'reader'))
  assert.deepEqual(await list(f), [])
  assert.equal(gateway.count('dispatch'), sent)
  assert.equal(status(), 'done')
})
