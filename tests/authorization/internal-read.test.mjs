import { stockBinding } from '../platform/db03-tool-samples.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { config, packageHash, rules, toolRules } from '../../services/gateway/src/config.ts'
import { basic, browser, random, sha } from './support.mjs'
import { lookup, stack } from './stack.mjs'

// The verifier stands in for one control-plane execution. G, IAM, exchange,
// introspection and the stock service all run their real loopback HTTP paths.
async function installation(t) {
  const id = 'workbench',
    secret = random(),
    callbackSecret = random()
  const pending = new Map(),
    consumed = new Set()
  const verifier = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.headers.authorization !== basic(id, callbackSecret)) throw Error()
      const parts = []
      for await (const part of req) parts.push(part)
      const candidate = JSON.parse(Buffer.concat(parts))
      const { permitId, callId, requestHash, dispatchEpoch } = candidate
      const permit = pending.get(permitId)
      if (
        !permit ||
        permit.callId !== callId ||
        permit.requestHash !== requestHash ||
        candidate.tenant !== 'org' ||
        candidate.client !== id ||
        candidate.actor !== 'operator' ||
        candidate.action !== 'stock.read' ||
        !dispatchEpoch ||
        permit.expiresAt <= Date.now()
      )
        throw Error()
      if (req.url === '/api/gateway/dispatch-authorizations/consume') {
        if (consumed.has(permitId)) throw Error()
        consumed.add(permitId)
      } else if (req.url !== '/api/gateway/dispatch-authorizations/check') throw Error()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ permitId, callId, requestHash, dispatchEpoch, expiresAt: Date.now() + 4000 }))
    } catch {
      res.writeHead(403)
      res.end()
    }
  }).listen(0, '127.0.0.1')
  await once(verifier, 'listening')
  t.after(() => new Promise((done) => verifier.close(done)))
  const origin = 'http://127.0.0.1:' + verifier.address().port
  return {
    entry: { id, origin, secret, callbackSecret, admins: ['operator'], actions: ['stock.read'] },
    pending,
    consumed,
  }
}

async function internal(t, reuseMode, readReuseSeconds) {
  const { entry, pending, consumed } = await installation(t)
  const s = await stack(t, {
    clients: [
      {
        id: entry.id,
        name: '内部库存核对',
        secret: random(),
        redirect: entry.origin + '/callback',
        scopes: ['openid'],
      },
    ],
    logins: [entry.id],
    installations: [entry],
    identity(cfg, { resource }) {
      cfg.custody = [
        {
          id: 'inventory',
          adapter: 'exchange',
          subject: 'operator',
          application: entry.id,
          scope: 'stock.read',
          resource,
          client: 'gateway',
          mode: 'user',
          chain: sha(JSON.stringify(['sales', 'order'])),
        },
      ]
    },
    configure(cfg) {
      const defaults = config(cfg)
      cfg.exchange = { url: cfg.issuer + '/iam/v1/custody/exchange', client: cfg.downstream }
      cfg.policy = rules(defaults).map((row) =>
        row.mode === 'user' && row.action === 'stock.read'
          ? { ...row, adapter: 'exchange', digest: packageHash('exchange'), reuseMode, readReuseSeconds }
          : row,
      )
      cfg.tools = toolRules(defaults).map((row) =>
        row.mode === 'user' && row.tool === 'stock_availability' ? { ...row, enabled: true } : row,
      )
    },
  })
  const client = browser()
  const url = s.issuer + '/delegations/inventory'
  const csrf = (await client.go(url)).body.match(/name="csrf" value="([^"]+)"/)[1]
  assert.equal(
    (await client.go(url, { account: 'operator', password: s.pw, csrf, decision: 'allow' })).status,
    200,
  )
  const session = random()
  const invoke = async (occurrence) => {
    const callId = random(),
      permitId = random(),
      expiresAt = Math.floor(Date.now() / 1000) + 45
    const tool = occurrence % 2 ? 'stock_lookup' : 'stock_availability'
    const body = JSON.stringify({
      actor: 'operator',
      tenant: 'org',
      session,
      space: 'sales',
      callId,
      execution: 'order',
      step: 'stock',
      attempt: 1,
      occurrence,
      chain: 'order',
      mode: 'user',
      action: 'stock.read',
      tool,
      registration: stockBinding(tool),
      args: lookup,
      intentRef: callId,
      intentRevision: 0,
      intentExpires: 0,
      permitId,
      expiresAt,
    })
    pending.set(permitId, { callId, requestHash: sha(body), expiresAt: expiresAt * 1000 })
    try {
      const response = await fetch(s.g + '/gateway/v1/invocations', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: basic(entry.id, entry.secret) },
        redirect: 'error',
        body,
      })
      const result = await response.json()
      assert.equal(
        response.status,
        200,
        'internal read ' + occurrence + ' ' + (result.code ?? response.status),
      )
      assert.equal(result.available, 120)
      if (tool === 'stock_availability')
        assert.deepEqual(Object.keys(result).sort(), ['available', 'sku', 'unit'])
      assert.ok(consumed.has(permitId))
    } finally {
      pending.delete(permitId)
    }
  }
  const reconcile = (n, acquired) => {
    const metrics = Object.fromEntries(
      s.gdb
        .prepare("SELECT correlation,count(*) n FROM audit WHERE kind='measurement' GROUP BY correlation")
        .all()
        .map((row) => [row.correlation, row.n]),
    )
    assert.equal(consumed.size, n)
    assert.equal(s.count('dispatch'), n)
    assert.equal(
      s.gdb.prepare("SELECT count(*) n FROM calls WHERE state='finished' AND origin='internal'").get().n,
      n,
    )
    assert.equal(metrics.decision, n)
    assert.equal(metrics.internal_consume, n)
    assert.equal(metrics.warehouse_http, n)
    assert.equal(metrics.resolution, acquired)
    assert.equal(metrics.custody_http, acquired)
    assert.equal(metrics.exchange_http, acquired)
    assert.equal(metrics.hit ?? 0, n - acquired)
    assert.equal(metrics.downstream_introspection, n + acquired)
    assert.equal(metrics.evidence_hit ?? 0, 0)
    assert.equal(metrics.external_introspection ?? 0, 0)
  }
  return { invoke, reconcile }
}

for (const [mode, window, acquired] of [
  ['A', 300, 2],
  ['C', 300, 1],
  ['A', 0, 3],
  ['C', 0, 3],
]) {
  test('T08 内部两工具三次访问独立计量 ' + mode + ' 窗口=' + window, async (t) => {
    const { invoke, reconcile } = await internal(t, mode, window)
    for (let i = 1; i <= 3; i++) await invoke(i)
    reconcile(3, acquired)
  })
}

test('T08 一次执行连续 500 笔读取，每笔最终回验与仓储实收均不可省', { timeout: 240000 }, async (t) => {
  const { invoke, reconcile } = await internal(t, 'C', 300)
  for (let i = 1; i <= 500; i++) await invoke(i)
  reconcile(500, 1)
})

import { onboard, form, publishInput, onboarding } from './onboarding.mjs'
test('T57 服务资格、内部发现和原操作人权限分别核验', async (t) => {
  const { ok, f, s } = await onboard(t, { backend: 'hono' })
  const released = await ok('publishService', publishInput(await ok('verifyTools', form())))
  const address = { serviceId: released.serviceId, version: released.version }
  assert.equal((await ok('readResult', address, 'reader')).digest, released.digest)
  assert.equal((await f.call(onboarding + 'readResult', address, 'reviewer')).status, 404)
  assert.equal((await f.call(onboarding + 'readResult', { ...address, version: 2 }, 'reader')).status, 404)
  assert.equal(
    (await f.call(onboarding + 'readResult', { requestId: released.requestId }, 'reader')).status,
    404,
  )
  assert.equal((await f.call(onboarding + 'readResult', { sources: true }, 'reader')).status, 403)
  assert.equal((await f.call(onboarding + 'verifyTools', form(), 'reader')).status, 403)
  assert.equal((await f.call(onboarding + 'readResult', { after: 0 }, 'admin')).status, 400)
  const source = s.cfg.installations[0]
  const read = async (input, op = 'events', actor = 'reader') =>
    browser().go(
      s.g + '/gateway/v1/onboarding',
      {
        op,
        tenant: 'north',
        space: 'sales',
        actor,
        identityEpoch: 1,
        membershipEpoch: 1,
        session: random(),
        input,
      },
      { authorization: basic(source.id, source.secret), origin: null },
      true,
    )
  const requested = { references: [address] }
  const visible = await read(requested, 'lookup')
  assert.equal(visible.status, 200)
  assert.equal(visible.data.items[0].digest, released.digest)
  assert.equal(visible.data.items[0].tools[0].title, released.tools[0].title)
  assert.doesNotMatch(
    JSON.stringify(visible.data),
    /instructions|routeDigest|parameters|connectionId|token|address/,
  )
  assert.deepEqual((await read(requested, 'lookup', 'reviewer')).data, { items: [] })
  assert.equal((await read({ references: [address, address] }, 'lookup')).status, 400)
  assert.equal((await read({ references: [{ ...address, space: 'store' }] }, 'lookup')).status, 400)
  const initial = await read({ after: 0 })
  assert.equal(initial.status, 200)
  const { sourceEpoch, events } = initial.data
  assert.equal(events.length, 1)
  assert.equal(events[0].digest, released.digest)
  assert.deepEqual(
    events[0].tools,
    released.tools.map(({ name, title, toolVersion, definitionDigest }) => ({
      name,
      title,
      toolVersion,
      definitionDigest,
    })),
  )
  assert.deepEqual((await read({ after: 1, sourceEpoch })).data.events, [])
  assert.equal((await read({ after: 1, sourceEpoch: random() })).status, 409)
})

test('T67 业务口径只由 G 注册表出具，遵循实际发布字段范围', async (t) => {
  const { ok, f } = await onboard(t, { backend: 'hono', business: true })
  const request = form()
  const tool = request.tools[0]
  const invalid = { ...request, requestId: random(), tools: [{ ...tool, business: { costE8: 0 } }] }
  assert.equal((await f.call(onboarding + 'verifyTools', invalid)).status, 400)
  const checked = await ok('verifyTools', { ...request, tools: [{ ...tool, fields: ['sku'] }] })
  const expected = {
    object: '库存',
    grain: '门店商品',
    vocabularyRevision: 1,
    ageSeconds: 0,
    count: 2,
    pageSize: 2,
    complete: true,
    costE8: 7,
    outputs: [{ name: 'sku', unit: '编码', meaning: '商品编码' }],
  }
  assert.deepEqual(checked.tools[0].business, expected)
  const published = await ok('publishService', publishInput(checked))
  const result = await ok(
    'readResult',
    { serviceId: published.serviceId, version: published.version },
    'reader',
  )
  assert.deepEqual(result.tools[0].business, expected)
  assert.equal(result.tools[0].definitionDigest, checked.tools[0].definitionDigest)
})
