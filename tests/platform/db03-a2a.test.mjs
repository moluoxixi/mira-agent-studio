import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { agentId, allow, journey, readyRelease } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'
import { delivery } from './db03-events.mjs'
import { key } from './fixture.mjs'

const path = '/api/v1/a2a/'
const capabilities = ['jobs', 'collaboration', 'a2a']
const target = { application: 'partner', audience: 'mira-warehouse', subject: 'buyer', agentId, version: 1 }
const rpc = (method, params) => ({ jsonrpc: '2.0', id: randomUUID(), method, params })
function contract(f) {
  const tenant = f.config.tenants[0]
  f.env.A2A_EVENTS = key()
  tenant.a2aEvents = { keyEnv: 'A2A_EVENTS', source: 'partner', audience: target.audience, epoch: 1 }
  tenant.a2aClients = [{ ...target, actor: 'reader', space: 'sales', expiresMs: Date.now() + 3600000 }]
  allow(f, 'admin', 'a2a', 'cards bind send read cancel inspect')
  allow(f, 'reader', 'a2a', 'inbound cards')
}
const signed = (f, op, event) => delivery(f, path + op, event, { key: f.env.A2A_EVENTS, domain: 'a2a' })

test('T29 | separate signed channel, one inbound job per message, authorizations never transfer to Web', async (t) => {
  const { f } = await journey(t, { capabilities, setup: contract })
  const a = await readyRelease(f, { purpose: 'a2a' })
  const metadata = { ...target, basisId: a.basisId }
  const params = {
    metadata,
    message: { messageId: 'accept-1', role: 'ROLE_USER', parts: [{ text: '复核' }] },
  }
  const send = (input) => signed(f, 'inbound', rpc('SendMessage', input))
  await f.reject(403, 'FORBIDDEN', path + 'inbound', rpc('SendMessage', params))
  assert.equal((await send({ ...params, metadata: { ...metadata, audience: 'other' } })).status, 403)
  assert.equal((await send({ ...params, metadata: { ...metadata, version: 2 } })).status, 403)
  const first = await send(params)
  assert.equal(first.status, 200)
  const job = first.body.result.task
  assert.equal(job.status.state, 'TASK_STATE_SUBMITTED')
  assert.deepEqual((await send(params)).body.result.task, job)
  assert.equal(
    (await send({ ...params, message: { ...params.message, parts: [{ text: '异文' }] } })).status,
    409,
  )
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_execution_run').get().n),
    0,
  )
  await f.reject(404, 'NOT_VISIBLE', '/api/v1/jobs/read', { jobId: job.id }, 'reader')
  assert.equal((await runNode(f, 'node', job.id)).state, 'done')
  const found = await signed(f, 'inbound', rpc('GetTask', { metadata, id: job.id }))
  assert.equal(found.body.result.status.state, 'TASK_STATE_COMPLETED')
  assert.equal(found.body.result.artifacts[0].parts[0].text, '库存已核对')
  assert.equal((await send(params)).body.result.task.id, job.id)
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_inbound_message').get().n),
    1,
  )
  assert.equal(
    f.sql((db) => db.prepare('SELECT COUNT(*) n FROM m_job').get().n),
    1,
  )
})

async function remote(t, f) {
  const state = { count: 0, checks: 0, mode: 'sync', changed: false }
  f.env.REMOTE_A2A = key()
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + f.env.REMOTE_A2A) return res.writeHead(403).end()
    const respond = (value) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(value))
    }
    if (req.url === '/.well-known/agent-card.json') {
      state.checks++
      return respond({
        name: 'partner',
        version: '1.0.0',
        description: '外部复核',
        defaultInputModes: ['text/plain'],
        defaultOutputModes: ['text/plain'],
        supportedInterfaces: [
          {
            protocolVersion: '1.0',
            protocolBinding: 'JSONRPC',
            url: state.base + (state.changed ? '/other' : '/rpc'),
          },
        ],
        capabilities: { streaming: false, pushNotifications: false },
        skills: [],
      })
    }
    if (req.url !== '/rpc' || req.headers['a2a-version'] !== '1.0') return res.writeHead(400).end()
    let text = ''
    for await (const chunk of req) text += chunk
    const { method, id, params } = JSON.parse(text)
    const reply = (result) => respond({ jsonrpc: '2.0', id, result })
    const task = { id: 'partner-task', contextId: 'ctx', status: { state: 'TASK_STATE_WORKING' } }
    if (method === 'SendMessage') {
      state.count++
      state.last = params.message.messageId
      if (state.mode === 'lost') return res.destroy()
      if (state.mode === 'sync')
        return reply({
          message: { messageId: 'sync-answer', role: 'ROLE_AGENT', parts: [{ text: '复核通过' }] },
        })
      return reply({ task })
    }
    if (method === 'CancelTask') return res.destroy()
    if (method === 'GetTask' && params.id === task.id)
      return reply({
        ...task,
        status: { state: 'TASK_STATE_COMPLETED' },
        artifacts: [{ artifactId: 'answer', parts: [{ text: '处理完成' }] }],
      })
    return res.writeHead(400).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  state.base = 'http://127.0.0.1:' + server.address().port
  f.config.tenants[0].targets.push({
    ref: 'remote',
    kind: 'a2a',
    url: state.base,
    timeoutMs: 1200,
    keyEnv: 'REMOTE_A2A',
    unitE8: 5,
  })
  return state
}

async function bindPartner(t) {
  let server
  const { f } = await journey(t, {
    capabilities,
    async setup(f) {
      contract(f)
      allow(f, 'reviewer', 'a2a', 'cards read')
      server = await remote(t, f)
    },
  })
  const connection = '/api/v1/connections/'
  const link = { id: 'other', version: 1 }
  await f.ok(connection + 'register', { requestId: 'new', id: link.id, ref: 'remote', expectedRevision: 0 })
  await f.ok(connection + 'grant', {
    requestId: 'grant',
    ...link,
    target: 'sales',
    purpose: 'a2a',
    expiresMs: Date.now() + 600000,
    expectedRevision: 0,
  })
  const preview = await f.ok(path + 'inspect', link)
  const binding = { ...link, requestId: 'bind', expectedRevision: 0, digest: preview.digest }
  const { cardId } = await f.ok(path + 'bind', binding)
  return { f, server, cardId, binding }
}

test('T29 | 查名片绑定回执不查远端、不补绑，原授权失效后不再显示回执', async (t) => {
  const { f, server, cardId, binding } = await bindPartner(t)
  const original = { ...binding, lookupOnly: true }
  const checks = server.checks
  assert.equal(checks, 2)
  await f.reject(409, 'DELIVERY_UNKNOWN', path + 'bind', { ...original, requestId: 'missing' })
  await f.reject(400, 'INVALID_REQUEST', path + 'bind', { ...binding, lookupOnly: false })
  await f.reject(409, 'SUBMISSION_CONFLICT', path + 'bind', { ...original, digest: 'e'.repeat(64) })
  assert.deepEqual(await f.ok(path + 'bind', original), { cardId, digest: binding.digest })
  assert.equal((await f.ok(path + 'cards')).remote.length, 1)
  await f.ok('/api/v1/connections/revoke', {
    id: binding.id,
    version: binding.version,
    purpose: 'a2a',
    target: 'sales',
    requestId: 'revoke',
    expectedRevision: 1,
  })
  await f.reject(403, 'FORBIDDEN', path + 'bind', original)
  assert.equal(server.checks, checks)
  assert.equal(server.count, 0)
})

test('T29 | pending messages after the first 100 remain discoverable without another send', async (t) => {
  const { f, server, cardId } = await bindPartner(t)
  server.mode = 'lost'
  for (let i = 0; i < 101; i++) {
    const receipt = await f.ok(path + 'send', {
      requestId: 'job-' + i,
      messageId: 'm-' + i,
      cardId,
      text: '逐笔核对 ' + i,
    })
    assert.equal(receipt.state, 'unknown')
  }
  await f.stop()
  f.sql((db) => db.prepare("UPDATE m_delegation SET created_ms=12345 WHERE kind='remote'").run(), false)
  await f.start()
  const page = await f.ok(path + 'cards', {})
  assert.equal(page.history.length, 100)
  const last = page.history.at(-1)
  assert.deepEqual(page.next, { createdMs: 12345, delegationId: last.delegationId, pending: true })
  const rest = await f.ok(path + 'cards', page.next)
  assert.equal(rest.history.length, 1)
  assert.equal(rest.next, undefined)
  assert.equal(new Set([...page.history, ...rest.history].map((row) => row.delegationId)).size, 101)
  const original = rest.history[0]
  const lookup = { cardId, messageId: original.messageId }
  assert.deepEqual((await f.ok(path + 'cards', lookup)).history, [original])
  assert.deepEqual(await f.ok(path + 'read', { delegationId: original.delegationId }), original)
  assert.deepEqual((await f.ok(path + 'cards', { ...lookup, cardId: 'other' })).history, [])
  assert.deepEqual((await f.ok(path + 'cards', lookup, 'admin', 'store')).history, [])
  assert.deepEqual((await f.ok(path + 'cards', lookup, 'reviewer')).history, [])
  await f.reject(403, 'FORBIDDEN', path + 'cards', lookup, 'reader')
  await f.reject(403, 'FORBIDDEN', path + 'cards', page.next, 'reader')
  await f.reject(400, 'INVALID_REQUEST', path + 'cards', { ...page.next, ...lookup })
  await f.reject(400, 'INVALID_REQUEST', path + 'cards', { ...page.next, pending: 1 })
  await f.reject(400, 'INVALID_REQUEST', path + 'cards', { messageId: lookup.messageId })
  assert.equal(server.count, 101)
})

test('T29 | remote message, async polling, unresolved cancellation, original-target pin, zero local slots', async (t) => {
  const { f, server, cardId } = await bindPartner(t)
  const first = { requestId: 'external', cardId, messageId: 'remote-1', text: '本次只查一项' }
  const receipt = await f.ok(path + 'send', first)
  assert.equal(receipt.result, '复核通过')
  assert.deepEqual(await f.ok(path + 'send', first), receipt)
  await f.reject(409, 'SUBMISSION_CONFLICT', path + 'send', { ...first, text: '另一项' })
  assert.equal(server.count, 1)
  server.mode = 'async'
  const second = await f.ok(path + 'send', { ...first, requestId: 'external2', messageId: 'remote-2' })
  assert.equal(second.state, 'working')
  const prior = { delegationId: second.delegationId }
  const cancelled = await f.ok(path + 'cancel', {
    ...prior,
    requestId: 'stop',
    expectedRevision: second.revision,
  })
  assert.equal(cancelled.state, 'cancel_pending')
  await f.stop()
  await f.start()
  const done = await f.ok(path + 'read', prior)
  assert.equal(done.state, 'done')
  assert.equal(done.result, '处理完成')
  assert.equal(server.count, 2)
  server.mode = 'lost'
  const lost = { ...first, requestId: 'lost', messageId: 'lost-1' }
  const unknown = await f.ok(path + 'send', lost)
  assert.equal(unknown.state, 'unknown')
  assert.equal((await f.ok(path + 'send', lost)).state, 'unknown')
  assert.equal(server.count, 3)
  await f.start()
  const pending = (await f.ok(path + 'cards', {})).history.filter((item) => item.state === 'unknown')
  assert.deepEqual(
    pending.map((item) => item.messageId),
    ['lost-1'],
  )
  await f.reject(409, 'A2A_PENDING_MESSAGE', path + 'send', {
    ...lost,
    requestId: 'after-refresh',
    messageId: 'fresh-id',
  })
  assert.equal(server.count, 3)
  const late = {
    application: target.application,
    audience: target.audience,
    space: 'sales',
    cardId,
    delegationId: unknown.delegationId,
    messageId: lost.messageId,
    task: {
      id: 'new-task',
      contextId: 'late',
      status: { state: 'TASK_STATE_COMPLETED' },
      artifacts: [{ artifactId: 'proof', parts: [{ text: '迟到的确认' }] }],
    },
  }
  assert.equal((await signed(f, 'callback', { ...late, messageId: 'other' })).status, 403)
  assert.equal((await signed(f, 'callback', late)).status, 200)
  const original = (await f.ok(path + 'cards', { cardId, messageId: lost.messageId })).history
  assert.equal(original.length, 1)
  assert.equal(original[0].state, 'done')
  assert.equal(original[0].result, undefined)
  assert.equal((await f.ok(path + 'read', { delegationId: unknown.delegationId })).result, '迟到的确认')
  assert.equal(
    (
      await signed(f, 'callback', {
        ...late,
        task: { ...late.task, status: { state: 'TASK_STATE_CANCELED' } },
      })
    ).status,
    409,
  )
  assert.equal((await f.ok(path + 'send', lost)).state, 'done')
  assert.equal(server.count, 3)
  server.changed = true
  await f.reject(409, 'A2A_CARD_CHANGED', path + 'send', {
    ...first,
    requestId: 'no',
    messageId: 'new-message',
  })
  assert.equal(server.count, 3)
  for (const table of ['m_runtime_instance', 'm_job_lease', 'm_workspace', 'm_release_intent', 'm_job']) {
    assert.equal(
      f.sql((db) => db.prepare('SELECT COUNT(*) n FROM ' + table).get().n),
      0,
    )
  }
})
