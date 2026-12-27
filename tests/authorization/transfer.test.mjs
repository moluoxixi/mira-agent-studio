import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { initialize, serveIdentity } from '../../services/identity/src/main.ts'
import { serveGateway } from '../../services/gateway/src/main.ts'
import { freeze, finish, statement } from '../../services/gateway/src/transfer.ts'
import { stack, portalClient, confirmed, continueCall, lookup, inventoryRoot } from './stack.mjs'
import { authority, origin, data, random } from './support.mjs'
const pair = () => generateKeyPairSync('ed25519')
const pem = (key) => key.publicKey.export({ type: 'spki', format: 'pem' }).toString()

async function cutover(t) {
  const reviewers = [pair(), pair()]
  const keys = reviewers.map((k, i) => ({ id: 'approver-' + i, publicKey: pem(k) }))
  const s = await stack(t, { gateway: { transferKeys: keys }, events: true })
  const next = structuredClone(s.cfg),
    newKey = pair(),
    subject = 'clerk-next',
    client = 'purchasing'
  next.issuer = await origin()
  next.subjects = [{ sub: subject, actor: 'operator' }]
  next.eventsKey = random()
  next.downstream.secret = random()
  next.login.secret = random()
  next.screen.secret = random()
  next.reconciler.secret = random()
  next.applications[0].id = client
  next.applications[0].intentKey = pem(newKey)
  const clients = structuredClone(s.config.clients)
  clients.find((c) => c.id === 'portal').id = client
  clients.find((c) => c.id === 'gateway').secret = next.downstream.secret
  clients.find((c) => c.id === 'authorize').secret = next.login.secret
  clients.find((c) => c.id === 'screenW').secret = next.screen.secret
  clients.find((c) => c.id === 'audit').secret = next.reconciler.secret
  const config = authority(next.issuer, data(t), clients)
  config.subjects = next.subjects
  config.events = [{ ...s.config.events[0], key: next.eventsKey }]
  const users = structuredClone(s.accounts)
  users[0].id = subject
  users[0].clients = users[0].clients.map((x) => (x === 'portal' ? client : x))
  await initialize(config, users)
  const iam = await serveIdentity(config)
  t.after(iam.close)
  const updated = { ...s, subject, client, issuer: next.issuer, intentKey: newKey.privateKey }
  async function moveTarget() {
    const { listen } = await import(pathToFileURL(join(inventoryRoot, 'src/server.ts')))
    await s.service.close()
    const stock = structuredClone(s.stockConfig)
    stock.enterprise.introspection = next.issuer + '/token/introspection'
    const replacement = await listen(stock)
    t.after(replacement.close)
  }
  function attest(plan, decision = 'activate') {
    return reviewers.map((key, i) => ({
      id: keys[i].id,
      signature: sign(null, Buffer.from(statement(plan, decision)), key.privateKey).toString('base64url'),
    }))
  }
  return { s, next, updated, moveTarget, attest }
}

test('AC63/64 企业切换签发者和应用标识，停写、双人核映射、原单核对与旧授权拒用', async (t) => {
  const { s, next, updated, moveTarget, attest } = await cutover(t)
  const p = await portalClient(s)
  const args = { ...lookup, quantity: 1 },
    key = random(),
    name = 'submit_outbound'
  const headers = await confirmed(s, args, key)
  const send = globalThis.fetch
  let lost = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    if (url === s.resource + '/submit' && !lost && r.ok) {
      await r.arrayBuffer()
      lost = true
      throw new TypeError('first reply lost')
    }
    return r
  })
  const first = await continueCall(s, p, name, args, headers)
  assert.equal(first.result.result.structuredContent.status, 'unknown')
  const operationId = first.result.result.structuredContent.operationId
  assert.equal(s.count('applications'), 1)
  const plan = freeze(s.cfg, next, 'handover-01')
  assert.equal(plan.operations, 1)
  assert.deepEqual(plan.subjects, [{ actor: 'operator', before: 'operator', after: 'clerk-next' }])
  assert.deepEqual(
    plan.applications.find((x) => x.actor === 'portal'),
    { actor: 'portal', before: 'portal', after: 'purchasing' },
  )
  const approvals = attest(plan)
  assert.equal((await p.rpc('ping')).status, 503)
  await assert.rejects(serveGateway(next))
  await assert.rejects(finish(s.cfg, next, 'activate', approvals.slice(0, 1)))
  await assert.rejects(finish(s.cfg, next, 'activate', [approvals[0], approvals[0]]))
  await assert.rejects(finish(s.cfg, next, 'abort', approvals))
  await assert.rejects(finish(s.cfg, next, 'activate', approvals), /target_unverified/)
  assert.equal(s.count('dispatch'), 1)
  await moveTarget()
  await assert.rejects(finish(s.cfg, next, 'abort', attest(plan, 'abort')), /target_unverified/)
  await finish(s.cfg, next, 'activate', approvals)
  await assert.rejects(finish(s.cfg, next, 'activate', approvals))
  assert.equal((await p.rpc('ping')).status, 503)
  await s.gateway.close()
  await assert.rejects(serveGateway(s.cfg))
  const current = await serveGateway(next)
  t.after(current.close)
  assert.equal((await p.rpc('ping')).status, 401)
  const q = await portalClient(updated, false, true, updated.client)
  assert.equal((await q.call(name, args, headers)).result.isError, true)
  const replay = await q.call(name, args, await confirmed(updated, args, key))
  assert.equal(replay.result.structuredContent.operationId, operationId)
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.count('applications'), 1)
  const { browser } = await import('./support.mjs')
  const warehouse = browser()
  await warehouse.go(s.w + '/console/login', { id: 'hz01', password: s.stockPassword }, {}, true)
  for (const action of ['approve', 'execute'])
    assert.equal((await warehouse.go(s.w + '/console/decide', { operationId, action }, {}, true)).status, 200)
  const receipt = await continueCall(updated, q, 'get_outbound', { operationId })
  assert.equal(receipt.result.result.structuredContent.after, 119)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM dispatches WHERE operation IS NOT NULL').get().n, 1)
  assert.equal(s.stock(), 119)
  assert.equal(s.count('dispatch'), 2)
})

test('AC64 不接受无映射、别名改指或扩大范围，冻结可经双人批准退回旧配置', async (t) => {
  const { s, next, attest } = await cutover(t)
  const p = await portalClient(s)
  for (const change of [
    (candidate) => candidate.subjects.splice(0),
    (candidate) => (candidate.subjects[0].actor = 'other'),
    (candidate) => candidate.subjects.push({ sub: 'stranger', actor: 'operator' }),
    (candidate) => (candidate.applications[0].actor = 'not-the-portal'),
    (candidate) => candidate.applications[0].actions.pop(),
    (candidate) => (candidate.resource = 'https://different.invalid/v2'),
    (candidate) => (candidate.tenant = 'another'),
    (candidate) => (candidate.screen.secret = s.cfg.screen.secret),
    (candidate) => (candidate.reconciler.secret = s.cfg.reconciler.secret),
    (candidate) => (candidate.login.secret = s.cfg.downstream.secret),
    (candidate) => (candidate.applications[0].intentKey = s.cfg.applications[0].intentKey),
  ]) {
    const bad = structuredClone(next)
    change(bad)
    assert.throws(() => freeze(s.cfg, bad, 'bad-case'))
  }
  const plan = freeze(s.cfg, next, 'rehearsal')
  assert.equal((await p.rpc('ping')).status, 503)
  await finish(s.cfg, next, 'abort', attest(plan, 'abort'))
  assert.equal((await p.rpc('ping')).status, 200)
  assert.equal(s.count('dispatch'), 0)
})

test('AC64 成对主体须有受信映射，同名人员不能代替原用户办理授权', async (t) => {
  const { approve } = await import('./stack.mjs')
  const { browser } = await import('./support.mjs')
  const pw = random()
  const s = await stack(t, {
    accounts: ['pair', 'stranger'].map((id) => ({
      id,
      name: '陈敏',
      password: pw,
      clients: ['authorize', 'gateway'],
      actions: ['stock.read'],
    })),
    identity(c) {
      c.subjects = [
        { sub: 'operator', actor: 'operator' },
        { sub: 'pair', actor: 'operator' },
      ]
    },
    subjects: [{ sub: 'pair', actor: 'operator' }],
  })
  const p = await portalClient(s),
    first = await p.call('stock_lookup', lookup)
  const i = first.error.data.elicitations[0]
  const b = browser()
  const redirect = await b.go(i.url)
  const callback = await b.login(redirect.location, 'stranger', pw)
  assert.equal((await b.go(callback.href)).status, 403)
  assert.equal(s.count('dispatch'), 0)
  await approve(browser(), { ...s, pw, subject: 'pair' }, i.url)
  const result = await p.call('stock_lookup', lookup, {
    'Mira-Interaction-Ref': [i.elicitationId, 1, 2, random()].join(':'),
  })
  assert.equal(result.result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 1)
})

test('AC63 新旧签发方的同号通知各处理一次，旧来源的重投不能占用新水位', async (t) => {
  const { s, next, moveTarget, attest } = await cutover(t)
  const { basic } = await import('./support.mjs')
  const eventId = random(),
    occurredAt = Math.floor(Date.now() / 1000)
  const notify = async (cfg, kind = 'update') => {
    const res = await fetch(s.g + '/gateway/v1/authority/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: basic('authority', cfg.eventsKey) },
      body: JSON.stringify({
        issuer: cfg.issuer,
        tenant: cfg.tenant,
        audience: cfg.downstream.id,
        sequence: 1,
        revision: 1,
        subject: cfg.subjects[0].sub,
        target: null,
        eventId,
        kind,
        occurredAt,
      }),
    })
    await res.arrayBuffer()
    return res.status
  }
  assert.equal(await notify(s.cfg), 200)
  const plan = freeze(s.cfg, next, 'sequence-01')
  await moveTarget()
  await finish(s.cfg, next, 'activate', attest(plan))
  await s.gateway.close()
  const current = await serveGateway(next)
  t.after(current.close)
  assert.equal(await notify(s.cfg), 401)
  assert.equal(await notify(next), 200)
  assert.equal(await notify(next), 200)
  assert.equal(await notify(next, 'enable'), 409)
  for (const table of ['authority', 'previous_authority'])
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM ' + table).get().n, 1)
  assert.equal(s.count('dispatch'), 0)
})

test('T60 目录按网关原号查验，投递暂停可回读，错来源或跳号不推进水位，退役立即生效', async (t) => {
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const { readFileSync, writeFileSync } = await import('node:fs')
  const { onboard, form, publishInput } = await import('./onboarding.mjs')
  const { allow } = await import('../platform/db03-journey.mjs')
  const { f, s, ok } = await onboard(t, {
    backend: 'hono',
    capabilities: ['capabilities'],
    setup(f) {
      for (const actor of ['reader', 'reviewer']) allow(f, actor, 'capabilities', 'describe')
    },
  })
  const result = await ok('publishService', publishInput(await ok('verifyTools', form())))
  const ref = { kind: 'service', id: result.serviceId, version: result.version }
  const path = '/api/v1/capabilities/describe'
  const watermark = () => f.sql((db) => db.prepare('SELECT count(*) n FROM m_capability_delivery').get().n)
  await f.stop()
  // Alter only this test installation's delivery stream. Exact-version reads still go to G.
  let state = 'paused'
  const relay = createServer(async (req, res) => {
    assert.equal(req.url, '/gateway/v1/onboarding')
    const chunks = []
    for await (const part of req) chunks.push(part)
    const body = Buffer.concat(chunks)
    const events = JSON.parse(body).op === 'events'
    if (events && state === 'paused') {
      res.writeHead(503)
      res.end()
      return
    }
    const response = await fetch(s.g + req.url, {
      method: 'POST',
      body,
      headers: { authorization: req.headers.authorization, 'content-type': 'application/json' },
    })
    const output = await response.json()
    if (events && response.ok) {
      if (state === 'other') output.events[0].installation = 'other'
      if (state === 'gap') output.events[0].sequence++
      if (state === 'epoch') output.sourceEpoch = random()
    }
    res.writeHead(response.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(output))
  })
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  t.after(() => {
    relay.closeAllConnections()
    relay.close()
  })
  const file = f.env.MIRA_DB03_GATEWAY_CONFIG
  const config = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...config, gateway: 'http://127.0.0.1:' + relay.address().port }))
  await f.start()
  const first = await f.ok(path, ref, 'reader')
  assert.equal(first.definition.digest, result.digest)
  assert.equal(watermark(), 0)
  for (state of ['other', 'gap']) {
    await f.reject(404, 'NOT_VISIBLE', path, ref, 'reader')
    assert.equal(watermark(), 0)
  }
  state = 'ready'
  assert.deepEqual(await f.ok(path, ref, 'reader'), first)
  assert.equal(watermark(), 1)
  await f.reject(404, 'NOT_VISIBLE', path, ref, 'reviewer')
  state = 'epoch'
  await f.reject(404, 'NOT_VISIBLE', path, ref, 'reader')
  assert.equal(watermark(), 1)
  state = 'paused'
  await ok('retireService', {
    requestId: random(),
    serviceId: ref.id,
    version: ref.version,
    digest: result.digest,
  })
  await f.reject(404, 'NOT_VISIBLE', path, ref, 'reader')
  assert.equal(watermark(), 1)
  state = 'ready'
  await f.reject(404, 'NOT_VISIBLE', path, ref, 'reader')
  assert.equal(watermark(), 2)
  assert.equal(
    f.sql((db) => db.prepare("SELECT count(*) n FROM m_capability WHERE state='active'").get().n),
    0,
  )
})
