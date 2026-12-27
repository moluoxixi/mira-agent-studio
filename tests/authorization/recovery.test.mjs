import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { stack, portalClient, confirmed, lookup, hash, continueCall } from './stack.mjs'
import { replica } from './replica.mjs'
import { random, basic } from './support.mjs'

test('AC41/77/82 仓储接单后丢响应，第二进程不补写，原应用仅凭读权限找回并查单', async (t) => {
  const s = await stack(t),
    p = await portalClient(s)
  const other = await replica(t, s)
  const args = { ...lookup, quantity: 1 },
    businessKey = random(),
    headers = await confirmed(s, args, businessKey)
  const write = 'submit_outbound',
    read = 'get_outbound'
  const query = { lookupBy: 'businessKey', businessKey, businessHash: hash('stock.submit', args) }
  let lost = 0
  const send = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    if (url === s.resource + '/submit' && r.ok) {
      await r.arrayBuffer()
      lost++
      throw new TypeError('connection reset after warehouse committed')
    }
    return r
  })
  const { result } = await continueCall(s, p, write, args, headers)
  assert.equal(result.result.structuredContent.status, 'unknown')
  assert.equal(lost, 1)
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.count('applications'), 1)
  assert.equal(s.stock(), 120)
  const retry = await other(p, write, args, headers)
  assert.equal(retry.result.structuredContent.status, 'unknown')
  const q = await portalClient(s, false, true, 'portal', 'mcp.read')
  assert.ok(
    (await q.call(write, args, headers)).result?.isError ||
      (await q.rpc('tools/list')).data.result.tools.every((x) => x.name !== write),
  )
  const unknown = await q.call(read, { ...query, businessKey: random() })
  assert.equal(unknown.result.structuredContent.code, 'not_found')
  const changed = await q.call(read, { ...query, businessHash: random() })
  assert.deepEqual(changed.result.structuredContent, unknown.result.structuredContent)
  const found = (await q.call(read, query)).result.structuredContent
  assert.equal(found.status, 'unknown')
  const operationId = found.operationId
  assert.equal(operationId, retry.result.structuredContent.operationId)
  assert.equal(s.count('dispatch'), 1)
  await s.decide(operationId, 'approve')
  await s.decide(operationId, 'execute')
  const back = await continueCall(s, q, read, { operationId })
  const receipt = back.result.result.structuredContent
  assert.equal(receipt.status, 'done')
  assert.equal(receipt.after, 119)
  assert.deepEqual((await other(q, read, query)).result.structuredContent, {
    operationId,
    status: 'done',
    revision: receipt.revision,
  })
  assert.equal((await other(q, read, { operationId })).result.structuredContent.receipt, receipt.receipt)
  assert.equal(s.count('dispatch'), 2)
  assert.equal(s.count('applications'), 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM dispatches WHERE operation IS NOT NULL').get().n, 1)
  assert.equal(s.stock(), 119)
})
test('AC41 目标拒绝写票，换入口后也不能再次使用原写，核对未找到仍保留未知态', async (t) => {
  const s = await stack(t),
    p = await portalClient(s),
    args = { ...lookup, quantity: 1 }
  const headers = await confirmed(s, args),
    send = globalThis.fetch
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === s.resource + '/submit') {
      attempts++
      return new Response('', { status: 401 })
    }
    return send(url, init)
  })
  const { result } = await continueCall(s, p, 'submit_outbound', args, headers)
  const { operationId, status } = result.result.structuredContent
  assert.equal(status, 'unknown')
  const q = await portalClient(s)
  assert.equal(
    (await q.call('submit_outbound', args, headers)).result.structuredContent.operationId,
    operationId,
  )
  assert.equal(attempts, 1)
  assert.equal(s.count('applications'), 0)
  const check = await p.b.go(
    s.g + '/gateway/v1/operations/reconcile',
    { operationId },
    { origin: null, authorization: basic('reconcile', s.cfg.reconcileKey) },
    true,
  )
  assert.notEqual(check.status, 200)
  assert.equal(
    s.gdb.prepare('SELECT status FROM orders WHERE operation=?').get(operationId).status,
    'unknown',
  )
  assert.equal(s.stock(), 120)
})
test('AC54 入口票、写票、意图签名和逐次证明不会写入业务库、审计或 MCP 结果', async (t) => {
  const s = await stack(t),
    p = await portalClient(s),
    args = { ...lookup, quantity: 1 }
  const headers = await confirmed(s, args)
  const send = globalThis.fetch
  const tokens = [
    p.auth.authorization.slice(7),
    p.auth['mcp-session-id'],
    headers['Mira-Intent-Ref'],
    s.cfg.downstream.secret,
    s.cfg.key,
    s.pw,
  ]
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === s.resource + '/submit') {
      const h = new Headers(init.headers)
      tokens.push(h.get('authorization').slice(7), h.get('x-dispatch'))
    }
    return send(url, init)
  })
  const { result } = await continueCall(s, p, 'submit_outbound', args, headers)
  assert.equal(result.result.structuredContent.status, 'pending')
  assert.equal(tokens.length, 8)
  const evidence = [Buffer.from(JSON.stringify(result))]
  for (const dir of [s.cfg.folder, s.warehouse]) {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (file.isFile()) evidence.push(readFileSync(join(dir, file.name)))
    }
  }
  assert.ok(evidence.length >= 4)
  for (const token of tokens) {
    assert.ok(token?.length >= 16)
    assert.ok(!evidence.some((bytes) => bytes.includes(token)), '业务侧意外保存了可复用凭据')
  }
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM audit WHERE kind='dispatch'").get().n, 1)
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM dispatches WHERE outcome='received'").get().n, 1)
})

test('AC42/79 查单不能用错商品、缺少正式凭据或库存变化不符的结果结案', async (t) => {
  const s = await stack(t),
    p = await portalClient(s),
    args = { ...lookup, quantity: 1 }
  const write = await continueCall(s, p, 'submit_outbound', args, await confirmed(s, args))
  const operationId = write.result.result.structuredContent.operationId
  await s.decide(operationId, 'approve')
  await s.decide(operationId, 'execute')
  const send = globalThis.fetch
  let alter = { sku: 'OAT-04' }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    return url === s.resource + '/receipt' ? Response.json({ ...(await r.json()), ...alter }) : r
  })
  const first = await continueCall(s, p, 'get_outbound', { operationId })
  assert.equal(first.result.result.isError, true)
  for (const invalid of [{ receipt: undefined }, { after: 100 }, { application: random() }]) {
    alter = invalid
    assert.equal((await p.call('get_outbound', { operationId })).result.isError, true)
    assert.equal(s.gdb.prepare('SELECT status FROM orders').get().status, 'pending')
  }
  alter = {}
  const result = (await p.call('get_outbound', { operationId })).result.structuredContent
  assert.equal(result.status, 'done')
  assert.equal(result.after, 119)
  assert.equal(s.count('applications'), 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM receipts').get().n, 2)
})

test('AC42 库存不足时保留正式拒绝回执，核对前后库存相同', async (t) => {
  const s = await stack(t),
    p = await portalClient(s),
    args = { sku: 'OAT-04', quantity: 10 }
  const write = await continueCall(s, p, 'submit_outbound', args, await confirmed(s, args))
  const operationId = write.result.result.structuredContent.operationId
  await s.decide(operationId, 'approve')
  const result = await s.decide(operationId, 'execute')
  assert.equal(result.status, 'denied')
  const check = await continueCall(s, p, 'get_outbound', { operationId })
  const fact = check.result.result.structuredContent
  assert.equal(fact.status, 'denied')
  assert.equal(fact.receipt, result.receipt)
  assert.equal(fact.before, 8)
  assert.equal(fact.after, 8)
})
test('AC41/42 撤单响应丢失按撤单编号核对，原申请同样显示已撤销', async (t) => {
  const s = await stack(t),
    p = await portalClient(s),
    args = { ...lookup, quantity: 1 }
  const write = await continueCall(s, p, 'submit_outbound', args, await confirmed(s, args))
  const original = write.result.result.structuredContent.operationId
  const send = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    if (url === s.resource + '/cancel' && r.ok) {
      await r.arrayBuffer()
      throw new Error('lost cancellation')
    }
    return r
  })
  const headers = await confirmed(s, { original }, undefined, 0, 'stock.cancel')
  const result = await continueCall(s, p, 'cancel_outbound', { original }, headers)
  const { operationId, status } = result.result.result.structuredContent
  assert.equal(status, 'unknown')
  assert.equal(s.count('cancellations'), 1)
  const check = await continueCall(s, p, 'get_outbound', { operationId })
  assert.equal(check.result.result.structuredContent.status, 'cancelled')
  assert.equal(check.result.result.structuredContent.original, original)
  assert.equal(
    (await p.call('get_outbound', { operationId: original })).result.structuredContent.status,
    'cancelled',
  )
  assert.equal(s.count('dispatch'), 3)
  assert.equal(s.stock(), 120)
})

test('AC38 两笔独立意图按原单绑定不同写票，读票与前一单的证明不能写入', async (t) => {
  const s = await stack(t),
    p = await portalClient(s)
  const args = { ...lookup, quantity: 1 },
    tool = 'submit_outbound'
  const send = globalThis.fetch,
    writes = []
  let read
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (url === s.resource + '/submit') writes.push(init)
    if (url === s.resource + '/stock') read = new Headers(init.headers).get('authorization')
    return send(url, init)
  })
  const submit = async (headers) => {
    const { result } = await continueCall(s, p, tool, args, headers)
    const order = result.result.structuredContent
    assert.equal(order.status, 'pending')
    return order.operationId
  }
  const first = await confirmed(s, args),
    second = await confirmed(s, args)
  const a = await submit(first),
    b = await submit(second)
  assert.notEqual(a, b)
  assert.equal(writes.length, 2)
  const records = s.gdb
    .prepare(
      `
    SELECT d.operation, d.credential, d.exclusive, i.ref, o.business
    FROM dispatches d JOIN orders o ON o.operation=d.operation
    JOIN intents i ON i.operation=o.operation WHERE d.outcome='received' ORDER BY d.rowid`,
    )
    .all()
  assert.deepEqual(
    records.map((r) => r.operation),
    [a, b],
  )
  assert.deepEqual(
    records.map((r) => r.business),
    [first['Idempotency-Key'], second['Idempotency-Key']],
  )
  assert.equal(new Set(records.map((r) => r.ref)).size, 2)
  assert.equal(new Set(records.map((r) => r.credential)).size, 2)
  assert.ok(records.every((r) => r.exclusive === 1))
  const accepted = s.wdb
    .prepare("SELECT credential FROM dispatch WHERE action='submit' AND exclusive=1 ORDER BY rowid")
    .all()
  assert.deepEqual(
    accepted.map((x) => x.credential),
    records.map((x) => x.credential),
  )
  const changed = { ...args, quantity: 2 }
  assert.equal(
    (await p.call(tool, changed, await confirmed(s, changed, first['Idempotency-Key']))).result
      .structuredContent.code,
    'business_conflict',
  )
  const unconfirmed = await portalClient(s, false, true, 'portal', 'mcp.read')
  assert.equal(
    (await unconfirmed.call(tool, args, await confirmed(s, args))).result.structuredContent.code,
    'not_authorized',
  )
  const readResult = await continueCall(s, unconfirmed, 'stock_lookup', lookup)
  assert.equal(readResult.result.result.structuredContent.available, 120)
  assert.ok(read)
  const forged = async (name, value) => {
    const headers = new Headers(writes[1].headers)
    headers.set(name, value)
    const r = await send(s.resource + '/submit', { ...writes[1], headers })
    await r.arrayBuffer()
    assert.equal(r.status, 403)
  }
  await forged('x-dispatch', new Headers(writes[0].headers).get('x-dispatch'))
  await forged('authorization', read)
  assert.equal(writes.length, 2)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM intents').get().n, 2)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 2)
  assert.equal(s.count('dispatch'), 3)
  assert.equal(s.count('applications'), 2)
  assert.equal(s.stock(), 120)
})

test('AC77 门户未收到原号，意图过期后仅读找回，同人异应用、异人和权威失联不披露', async (t) => {
  const { origin } = await import('./support.mjs')
  const password = random(),
    redirect = (await origin()) + '/callback'
  const s = await stack(t, {
    subjects: [{ sub: 'other', actor: 'other' }],
    accounts: [
      { id: 'other', name: '另一经办人', password, clients: ['portal'], actions: ['stock.receipt'] },
    ],
    logins: ['second'],
    identity(cfg, { mcp }) {
      cfg.clients.push({ id: 'second', name: '异地采购', redirect, resource: mcp, scopes: ['mcp.read'] })
    },
    configure(cfg) {
      cfg.applications.push({
        id: 'second',
        actor: 'second',
        name: '异地采购',
        redirect,
        mode: 'portal',
        actions: ['stock.receipt'],
      })
    },
  })
  const p = await portalClient(s)
  const args = { ...lookup, quantity: 1 },
    businessKey = random()
  const query = { lookupBy: 'businessKey', businessKey, businessHash: hash('stock.submit', args) }
  const send = globalThis.fetch
  let offline = false,
    lost = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (offline && url === s.issuer + '/token/introspection') throw new TypeError('authority offline')
    const r = await send(url, init)
    if (url === s.mcp && new Headers(init.headers).has('mira-interaction-ref') && !lost) {
      await r.arrayBuffer()
      lost++
      throw new TypeError('portal did not receive the submission response')
    }
    return r
  })
  const headers = await confirmed(s, args, businessKey)
  await assert.rejects(continueCall(s, p, 'submit_outbound', args, headers), /portal did not receive/)
  assert.equal(lost, 1)
  assert.equal(s.count('applications'), 1)
  const db = new DatabaseSync(join(s.cfg.folder, 'gateway.sqlite'))
  try {
    assert.equal(db.prepare('UPDATE intents SET expires=1').run().changes, 1)
  } finally {
    db.close()
  }

  const reader = (who, client = 'portal') => portalClient(who, false, true, client, 'mcp.read')
  const q = await reader(s),
    person = await reader({ ...s, subject: 'other', pw: password }),
    app = await reader({ ...s, portal: redirect }, 'second')
  const read = 'get_outbound'
  assert.equal(
    (await q.call('submit_outbound', args, headers)).result.structuredContent.code,
    'not_authorized',
  )
  const missing = (await q.call(read, { ...query, businessKey: random() })).result.structuredContent
  assert.deepEqual(missing, { code: 'not_found' })
  for (const other of [person, app])
    assert.deepEqual((await other.call(read, query)).result.structuredContent, missing)
  assert.deepEqual(
    (await q.call(read, { ...query, businessHash: random() })).result.structuredContent,
    missing,
  )
  offline = true
  const blocked = await q.rpc('tools/call', { name: read, arguments: query })
  assert.equal(blocked.status, 503)
  assert.ok(!blocked.body.includes('operationId') && !blocked.body.includes('not_found'))
  offline = false
  const { operationId, status } = (await q.call(read, query)).result.structuredContent
  assert.equal(status, 'pending')
  assert.equal(operationId, s.gdb.prepare('SELECT operation FROM orders').get().operation)
  assert.equal(s.count('dispatch'), 1)
  await s.decide(operationId, 'approve')
  await s.decide(operationId, 'execute')
  const back = await continueCall(s, q, read, { operationId })
  const fact = back.result.result.structuredContent
  assert.equal(fact.status, 'done')
  assert.deepEqual((await q.call(read, query)).result.structuredContent, {
    operationId,
    status: 'done',
    revision: fact.revision,
  })
  assert.equal((await q.call(read, { operationId })).result.structuredContent.receipt, fact.receipt)
  assert.equal(s.count('dispatch'), 2)
  assert.deepEqual(
    s.wdb
      .prepare('SELECT action FROM dispatch ORDER BY rowid')
      .all()
      .map((x) => x.action),
    ['submit', 'receipt'],
  )
  assert.equal(s.count('applications'), 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM intents').get().n, 1)
  assert.equal(s.stock(), 119)
})
