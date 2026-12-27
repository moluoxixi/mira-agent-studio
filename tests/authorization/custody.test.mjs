import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { stack, portalClient, lookup, confirmed, omitCustodyAudience } from './stack.mjs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { browser, random, eventually } from './support.mjs'
import { config, rules, packageHash } from '../../services/gateway/src/config.ts'
import { serveGateway } from '../../services/gateway/src/main.ts'

async function custody(
  t,
  adapter,
  {
    merge = false,
    cache = 0,
    action = 'stock.read',
    writeReuse = false,
    reuseMode = 'C',
    narrow = false,
    hold = merge,
    quota = 1000,
    evidence = 0,
    events = false,
    maxWaiters = 64,
  } = {},
) {
  // Keep the first real custody response pending until all twenty calls are registered.
  let blocked = hold
  let release
  const barrier = new Promise((ok) => {
    release = ok
  })
  t.after(release)
  const s = await stack(t, {
    events,
    writeReuse,
    identity(cfg, { resource }) {
      cfg.custody = [
        {
          id: 'inventory',
          adapter,
          allowWriteReuse: writeReuse,
          subject: 'operator',
          application: 'portal',
          client: 'gateway',
          scope: action,
          resource,
          mode: 'portal',
          chain: 'portal',
        },
      ]
    },
    async configure(cfg) {
      const selected = rules(config(cfg))
      const r = selected.find((r) => r.mode === 'portal' && r.action === action)
      cfg[adapter] = {
        url: cfg.issuer + '/iam/v1/' + (adapter === 'enterprise' ? 'delegations' : 'custody/' + adapter),
        client: cfg.downstream,
      }
      if (hold) {
        const actual = cfg[adapter].url
        const transport = createServer(async (req, res) => {
          const parts = []
          for await (const part of req) parts.push(part)
          const response = await fetch(actual, {
            method: 'POST',
            body: Buffer.concat(parts),
            headers: { authorization: req.headers.authorization, 'content-type': 'application/json' },
          })
          if (blocked) await barrier
          res.writeHead(response.status, { 'content-type': 'application/json' })
          res.end(await response.text())
        }).listen(0, '127.0.0.1')
        await once(transport, 'listening')
        t.after(() => {
          release()
          transport.close()
        })
        cfg[adapter].url = 'http://127.0.0.1:' + transport.address().port + '/existing'
      }
      Object.assign(r, {
        adapter,
        reuseMode,
        readReuseSeconds: writeReuse ? 0 : cache,
        writeReuseSeconds: writeReuse ? cache : 0,
        coalesceReads: merge,
        digest: packageHash(adapter),
        writeReuse,
      })
      r.evidenceReuseSeconds = evidence
      cfg.maxWaiters = maxWaiters
      cfg.quota = quota
      if (narrow) {
        const { toolRules } = await import('../../services/gateway/src/config.ts')
        cfg.tools = toolRules(config(cfg))
        cfg.tools.find((x) => x.mode === 'portal' && x.tool === 'stock_availability').enabled = true
      }
      cfg.policy = selected
    },
  })
  const p = await portalClient(s),
    b = browser()
  const activate = async (decision) => {
    const url = s.issuer + '/delegations/inventory'
    const page = await b.go(url)
    assert.equal(page.status, 200)
    const csrf = page.body.match(/name="csrf" value="([^"]+)"/)[1]
    const result = await b.go(url, { account: 'operator', password: s.pw, csrf, decision })
    assert.equal(result.status, 200, result.body.slice(0, 70))
    assert.ok(!result.body.includes('access_token'))
  }
  const db = new DatabaseSync(join(s.config.folder, 'authority.sqlite'), { readOnly: true })
  t.after(() => db.close())
  const count = (k) => db.prepare('SELECT count(*) n FROM custody_log WHERE kind=?').get(k).n
  return {
    p,
    s,
    activate,
    count,
    db,
    unblock: () => {
      blocked = false
      release()
    },
  }
}
for (const adapter of ['existing', 'exchange', 'enterprise']) {
  test('按预先确认的原应用委托取票 ' + adapter, async (t) => {
    const { p, s, activate, count } = await custody(t, adapter, { cache: 60 })
    assert.equal((await p.call('stock_lookup', lookup)).result.isError, true)
    assert.equal(s.count('dispatch'), 0)
    await activate('allow')
    assert.equal(count('issue'), adapter === 'existing' ? 1 : 0)
    const result = await p.call('stock_lookup', lookup)
    assert.equal(
      result.result.structuredContent.available,
      120,
      JSON.stringify(result.result.structuredContent),
    )
    assert.equal(count('issue'), 1)
    assert.equal((await p.call('stock_lookup', { sku: 'OAT-04' })).result.structuredContent.available, 8)
    assert.equal(count('resolve'), 1)
    assert.equal(s.count('dispatch'), 2)
    await activate('deny')
    assert.equal((await p.call('stock_lookup', lookup)).result.isError, true)
    assert.equal(s.count('dispatch'), 2)
  })
}
for (const merge of [false, true])
  test('AC70 零缓存下 20 次独立读，合并=' + merge, async (t) => {
    const { p, s, activate, count, unblock } = await custody(t, 'existing', { merge })
    await activate('allow')
    const sending = Promise.all(Array.from({ length: 20 }, () => p.call('stock_lookup', lookup)))
    if (merge) {
      await eventually(
        () => s.gdb.prepare("SELECT count(*) n FROM calls WHERE state='processing'").get().n === 20,
      )
      unblock()
    }
    const replies = await sending
    assert.ok(replies.every((r) => r.result?.structuredContent?.available === 120))
    assert.equal(count('resolve'), merge ? 1 : 20)
    assert.equal(s.count('dispatch'), 20)
    assert.equal(count('issue'), 1)
    assert.equal(s.gdb.prepare("SELECT count(*) n FROM calls WHERE source='hit'").get().n, 0)
    await p.call('stock_lookup', lookup)
    assert.equal(count('resolve'), merge ? 2 : 21)
  })
for (const writeReuse of [false, true])
  test('AC39/69 两个网关进程与同一实际写票，允许复用=' + writeReuse, async (t) => {
    const { p, s, activate, count } = await custody(t, 'existing', {
      action: 'stock.submit',
      cache: writeReuse ? 60 : 0,
      writeReuse,
    })
    await activate('allow')
    const args = { ...lookup, quantity: 1 }
    const first = await p.call('submit_outbound', args, await confirmed(s, args))
    assert.equal(first.result.structuredContent.status, 'pending')
    await s.gateway.close()
    const g2 = await serveGateway(s.cfg)
    t.after(g2.close)
    const next = await p.call('submit_outbound', args, await confirmed(s, args))
    assert.equal(
      next.result.structuredContent[writeReuse ? 'status' : 'code'],
      writeReuse ? 'pending' : 'credential_consumed',
    )
    assert.equal(s.count('applications'), writeReuse ? 2 : 1)
    assert.equal(s.count('dispatch'), writeReuse ? 2 : 1)
    assert.equal(s.stock(), 120)
    assert.equal(count('issue'), 1)
  })

test('AC71 目标拒票在两实例共享，热缓存、保管重取同票均不能再使用', async (t) => {
  const { replica } = await import('./replica.mjs')
  const { p, s, activate, count } = await custody(t, 'existing', { cache: 60 })
  await activate('allow')
  const other = await replica(t, s)
  const read = 'stock_lookup'
  assert.equal((await other(p, read, lookup)).result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 1)
  const send = globalThis.fetch
  let rejected = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === s.resource + '/stock' && !rejected++) {
      return new Response('', {
        status: 401,
        headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' },
      })
    }
    return send(url, init)
  })
  assert.equal((await p.call(read, lookup)).result.structuredContent.code, 'target_invalid_token')
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM blocked WHERE kind='credential'").get().n, 1)
  assert.equal((await other(p, read, lookup)).result.isError, true)
  assert.equal((await other(p, read, lookup)).result.isError, true)
  assert.equal(count('issue'), 1)
  assert.equal(s.count('dispatch'), 1)
  await activate('deny')
  await activate('allow')
  assert.equal((await other(p, read, lookup)).result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 2)
  assert.equal(count('issue'), 2)
})
test('AC52 权威临时失联时拒绝发件，不能把未判定的业务票永久列入拒用名单', async (t) => {
  const { p, s, activate } = await custody(t, 'existing', { cache: 60 })
  await activate('allow')
  const call = () => p.call('stock_lookup', lookup)
  assert.equal((await call()).result.structuredContent.available, 120)
  const send = globalThis.fetch
  let fail = true
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (
      url === s.issuer + '/token/introspection' &&
      fail &&
      init.body.get('token') !== p.auth.authorization.slice(7)
    ) {
      fail = false
      return new Response('', { status: 503 })
    }
    return send(url, init)
  })
  assert.equal((await call()).result.isError, true)
  assert.equal(fail, false)
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM blocked').get().n, 0)
  assert.equal((await call()).result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 2)
})

test('AC31/34 读复用时间从取票起固定计算，窗口内命中不会延长截止点', async (t) => {
  const { p, s, activate, count } = await custody(t, 'existing', { cache: 60 })
  await activate('allow')
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const read = async () => {
    const r = await p.call('stock_lookup', lookup)
    assert.equal(r.result.structuredContent.available, 120)
  }
  await read()
  assert.equal(count('resolve'), 1)
  clock += 59000
  await read()
  assert.equal(count('resolve'), 1)
  clock += 1000
  await read()
  assert.equal(count('resolve'), 2)
  assert.equal(count('issue'), 1)
  assert.equal(s.count('dispatch'), 3)
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM calls WHERE source='hit'").get().n, 1)
})

test('AC69 两进程争用同一张未消费的写票，两张申请只能发一张，重新核准可在原号上办理另一张', async (t) => {
  const { replica } = await import('./replica.mjs')
  const { p, s, activate, count } = await custody(t, 'existing', { action: 'stock.submit' })
  await activate('allow')
  const other = await replica(t, s)
  const args = { ...lookup, quantity: 1 },
    name = 'submit_outbound'
  const headers = await Promise.all([confirmed(s, args), confirmed(s, args)])
  const results = await Promise.all([p.call(name, args, headers[0]), other(p, name, args, headers[1])])
  const blocked = results.findIndex((r) => r.result?.structuredContent?.code === 'credential_consumed')
  assert.ok(blocked >= 0)
  assert.equal(results[1 - blocked].result.structuredContent.status, 'pending')
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.count('applications'), 1)
  assert.equal(count('issue'), 1)
  const order = s.gdb.prepare("SELECT operation FROM orders WHERE status='unsent'").get()
  await activate('allow')
  const proof = await confirmed(s, args, headers[blocked]['Idempotency-Key'], 1)
  const next = await other(p, name, args, proof)
  assert.equal(next.result.structuredContent.operationId, order.operation)
  assert.equal(s.count('dispatch'), 2)
  assert.equal(count('issue'), 2)
  assert.equal(s.count('applications'), 2)
  assert.equal(s.stock(), 120)
})

test('AC03 真实 ID Token、登录访问票、MCP 入口票和别的客户端专票均不能作为已有业务票', async (t) => {
  const { s, p, activate } = await custody(t, 'existing')
  await activate('allow')
  const { token, authorize } = await import('./support.mjs')
  const b = browser(),
    verifier = random(),
    redirect = s.g + '/identity/callback'
  const cb = await b.login(
    authorize(s.issuer, 'authorize', 'openid', null, redirect, verifier),
    'operator',
    s.pw,
  )
  const login = await token(
    s.issuer,
    {
      code: cb.searchParams.get('code'),
      code_verifier: verifier,
      redirect_uri: redirect,
      grant_type: 'authorization_code',
    },
    'authorize',
    s.cfg.login.secret,
  )
  const other = await token(
    s.issuer,
    { scope: 'stock.read', resource: s.resource, grant_type: 'client_credentials' },
    s.cfg.screen.id,
    s.cfg.screen.secret,
  )
  assert.equal(login.status, 200)
  assert.equal(other.status, 200)
  const send = globalThis.fetch
  let substituted
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    if (url === s.cfg.existing.url && substituted)
      return Response.json({ ...(await r.json()), access_token: substituted })
    return r
  })
  for (const v of [
    login.data.id_token,
    login.data.access_token,
    p.auth.authorization.slice(7),
    other.data.access_token,
  ]) {
    substituted = v
    assert.ok(v.length > 10)
    const response = await p.call('stock_lookup', lookup)
    assert.equal(response.result.isError, true)
    assert.equal(JSON.stringify(response).includes(v), false)
    assert.equal(s.count('dispatch'), 0)
  }
  const rejected = s.gdb
    .prepare("SELECT detail FROM audit WHERE kind='credential_rejected' ORDER BY seq")
    .all()
    .map((x) => x.detail)
  assert.deepEqual(rejected, [
    'existing:authority_rejected',
    'existing:invalid_token',
    'existing:invalid_token',
    'existing:credential_mismatch',
  ])
  substituted = undefined
  assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 1)
})
test('AC05/18 自省证据缺失、超范围、错主体、错受托人及持钥约束一律拒绝', async (t) => {
  const { s, p, activate } = await custody(t, 'existing')
  await activate('allow')
  const send = globalThis.fetch
  let change = {}
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    if (
      url === s.issuer + '/token/introspection' &&
      init.body.get('token') !== p.auth.authorization.slice(7)
    ) {
      return Response.json({ ...(await r.json()), ...change })
    }
    return r
  })
  for (const bad of [
    { aud: undefined },
    { iss: 'https://different.invalid' },
    { active: false },
    { actor_id: 'other' },
    { sub: 'other' },
    { sub: undefined },
    { scope: 'stock.read stock.submit' },
    { client_id: 'unauthorized' },
    { origin_client: 'another-app' },
    { cnf: { jkt: random() } },
    { cnf: { 'x5t#S256': random() } },
    { exp: Math.floor(Date.now() / 1000) + 3 },
  ]) {
    change = bad
    assert.equal((await p.call('stock_lookup', lookup)).result.isError, true)
    assert.equal(s.count('dispatch'), 0)
  }
  change = {}
  assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 1)
})

for (const group of ['single', 'abort', 'late-abort', 'replicas'])
  test('AC35/98 合并期间每个调用单独计量和取消 ' + group, async (t) => {
    const { replica } = await import('./replica.mjs')
    const { Dispatch } = await import('../../services/gateway/src/dispatch.ts')
    const { p, s, activate, count, unblock } = await custody(t, 'existing', { merge: true, cache: 60 })
    await activate('allow')
    const second = group === 'replicas' ? await replica(t, s) : null
    const actual = Dispatch.prototype.invoke
    let cancelled
    t.mock.method(Dispatch.prototype, 'invoke', function (input) {
      if (input.args.sku === 'OAT-04') cancelled = input.aborted
      return actual.call(this, input)
    })
    const controller = new AbortController()
    const item = 'stock_lookup'
    const cancelAt = group === 'abort' ? 0 : group === 'late-abort' ? 19 : -1
    const start = (index) => {
      if (cancelAt === index)
        return fetch(s.mcp, {
          method: 'POST',
          headers: { ...p.auth, 'content-type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            id: 100,
            jsonrpc: '2.0',
            method: 'tools/call',
            params: { name: item, arguments: { sku: 'OAT-04' } },
          }),
        }).catch((e) => e.name)
      return second && index % 2 ? second(p, item, lookup) : p.call(item, lookup)
    }
    const pending = [start(0)]
    if (cancelAt >= 0) await eventually(() => count('resolve') === 1)
    for (let i = 1; i < 20; i++) pending.push(start(i))
    const rows = (clause) => s.gdb.prepare('SELECT count(*) n FROM calls WHERE ' + clause).get().n
    await eventually(() => rows("state='processing'") === 20)
    if (cancelAt >= 0) {
      controller.abort()
      assert.equal(await pending[cancelAt], 'AbortError')
      await eventually(() => cancelled?.())
    }
    unblock()
    const replies = await Promise.all(pending)
    const expected = cancelAt >= 0 ? 19 : 20
    const acquired = second ? 2 : 1
    assert.equal(replies.filter((r) => r.result?.structuredContent?.available === 120).length, expected)
    assert.equal(count('resolve'), acquired)
    assert.equal(s.count('dispatch'), expected)
    assert.equal(rows("state='finished'"), expected)
    assert.equal(rows("source='hit'"), 0)
    assert.equal(
      rows("source='merged' AND state='finished'") + rows("source='existing' AND state='finished'"),
      expected,
    )
    assert.equal(rows("state='failed'"), 20 - expected)
    assert.equal(s.gdb.prepare('SELECT count(DISTINCT call) n FROM dispatches').get().n, expected)
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM external_usage').get().n, expected)
    assert.equal(count('issue'), 1)
  })

test('AC34 业务票寿命不延长委托，10:02 可命中，10:02:55 重新获取；超期入口票拒绝', async (t) => {
  const { p, s, activate, count } = await custody(t, 'existing', { cache: 300 })
  await activate('allow')
  // The application grant already has a millisecond valid_from. Freeze at the
  // actual instant to avoid moving the test clock before its own grant.
  const baseMs = Date.now()
  const base = Math.floor(baseMs / 1000)
  let elapsed = 0,
    entryLong = false
  t.mock.method(Date, 'now', () => baseMs + 1000 * elapsed)
  const send = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const res = await send(url, init)
    if (url === s.cfg.existing.url) {
      const x = await res.json()
      return Response.json({ ...x, expires: base + elapsed + 180 })
    }
    if (url === s.issuer + '/token/introspection') {
      const x = await res.json()
      if (x.active && (x.aud === s.resource || entryLong)) x.exp = x.iat + 3600
      return Response.json(x)
    }
    return res
  })
  const read = async () => {
    const result = await p.call('stock_lookup', lookup)
    assert.equal(result.error?.code, undefined)
    assert.equal(result.result.structuredContent.available, 120)
  }
  await read()
  elapsed = 120
  await read()
  assert.equal(count('resolve'), 1)
  elapsed = 175
  await read()
  assert.equal(count('resolve'), 2)
  assert.equal(s.count('dispatch'), 3)
  entryLong = true
  assert.equal((await p.rpc('tools/call', { name: 'stock_lookup', arguments: lookup })).status, 401)
  assert.equal(s.count('dispatch'), 3)
})

test('AC33 同范围中附带单据或商品限制不能被当成通用库存读票', async (t) => {
  const { s, p, activate, count } = await custody(t, 'existing', { cache: 60 })
  await activate('allow')
  const send = globalThis.fetch
  let limited = true
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    if (
      limited &&
      url === s.issuer + '/token/introspection' &&
      init.body.get('token') !== p.auth.authorization.slice(7)
    ) {
      return Response.json({
        ...(await r.json()),
        authorization_details: [{ type: 'warehouse', sku: 'MILK-01', only: 'original-order' }],
      })
    }
    return r
  })
  for (const item of [lookup, { sku: 'OAT-04' }]) {
    const r = await p.call('stock_lookup', item)
    assert.ok(r.result?.isError)
  }
  assert.equal(s.count('dispatch'), 0)
  assert.equal(count('resolve'), 2)
  limited = false
  assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.available, 120)
  assert.equal(count('resolve'), 3)
})

test('AC52 取票无权、限流、超时或签发结果未知不换包、不盲重试，恢复后仅新请求发件', async (t) => {
  const { s, p, activate, count } = await custody(t, 'enterprise')
  await activate('allow')
  let mode,
    seen = 0
  const send = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === s.cfg.enterprise.url) {
      seen++
      if (typeof mode === 'number') return new Response(null, { status: mode })
      if (mode === 'timeout') throw new DOMException('Timeout', 'TimeoutError')
      if (mode === 'dropped') {
        const grant = await send(url, init)
        assert.equal(grant.status, 200)
        await grant.text()
        throw Error('response missing')
      }
    }
    return send(url, init)
  })
  for (const failure of [403, 429, 'timeout', 'dropped']) {
    mode = failure
    const n = seen
    const r = await p.call('stock_lookup', lookup)
    assert.ok(r.result?.isError)
    assert.equal(seen, n + 1)
    assert.equal(s.count('dispatch'), 0)
    if (failure === 429) {
      const blocked = await p.call('stock_lookup', lookup)
      assert.equal(blocked.result.structuredContent.code, 'resolution_throttled')
      assert.equal(seen, n + 1)
      // Without a Retry-After header the acquisition domain backs off for one second.
      await new Promise((resolve) => setTimeout(resolve, 1050))
    }
  }
  assert.equal(count('issue'), 1)
  mode = undefined
  assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.available, 120)
  assert.equal(count('issue'), 2)
  assert.equal(s.count('dispatch'), 1)
})

test('AC39 撤销交易证明能力或目标变更立即关闭写复用，原证明不能跨单', async (t) => {
  const { s, p, activate } = await custody(t, 'existing', {
    cache: 60,
    action: 'stock.submit',
    writeReuse: true,
  })
  await activate('allow')
  const sent = [],
    send = globalThis.fetch
  let patch = {}
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === s.resource + '/submit') sent.push(init)
    const response = await send(url, init)
    if (url === s.resource + '/capabilities') return Response.json({ ...(await response.json()), ...patch })
    return response
  })
  const item = { ...lookup, quantity: 1 }
  const submit = async () => p.call('submit_outbound', item, await confirmed(s, item))
  assert.equal((await submit()).result.structuredContent.status, 'pending')
  for (const bad of [{ writeReuse: false }, { resource: s.resource + '-legacy' }, { gateway: 'another' }]) {
    patch = bad
    assert.equal((await submit()).result.isError, true)
  }
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM orders').get().n, 1)
  patch = {}
  assert.equal((await submit()).result.structuredContent.status, 'pending')
  assert.equal(sent.length, 2)
  const [a, b] = sent
  const ah = new Headers(a.headers),
    bh = new Headers(b.headers)
  assert.ok(ah.get('authorization') === bh.get('authorization'))
  assert.ok(ah.get('x-dispatch') !== bh.get('x-dispatch'))
  const replay = async (input) => {
    const r = await send(s.resource + '/submit', input)
    await r.text()
    return r.status
  }
  assert.equal(await replay({ ...b, headers: a.headers }), 403)
  assert.equal(await replay(a), 409)
  assert.equal(s.count('dispatch'), 2)
  assert.equal(s.count('applications'), 2)
  assert.equal(s.stock(), 120)
})
test('AC49/51 凭据在途时撤销，迟到结果不发送、不回填缓存，重授后只认新票', async (t) => {
  const { p, s, activate, count } = await custody(t, 'enterprise', { cache: 60 })
  await activate('allow')
  const send = globalThis.fetch
  let once = true
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    if (once && url === s.cfg.enterprise.url) {
      once = false
      assert.equal(r.status, 200)
      await activate('deny')
    }
    return r
  })
  assert.equal((await p.call('stock_lookup', lookup)).result.isError, true)
  assert.equal(s.count('dispatch'), 0)
  await activate('allow')
  assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.available, 120)
  assert.equal(count('issue'), 2)
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM calls WHERE source='hit'").get().n, 0)
})

test('AC15/67 交换绑定缺失、签发者或资源变化、协议不支持均不转交给其它入口', async (t) => {
  const { s, p, activate } = await custody(t, 'exchange')
  await activate('allow')
  const send = globalThis.fetch,
    exchange = 'urn:ietf:params:oauth:grant-type:token-exchange'
  let fault = '',
    requests = 0,
    stock = 0,
    other = 0
  let subject, downstream
  const entry = p.auth.authorization.slice(7)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === s.cfg.exchange.url) {
      const r = await send(url, init)
      const data = await r.json()
      subject = data.subject_token
      assert.ok(subject && subject !== entry)
      if (fault === 'no-delegate') delete data.binding.audience
      if (fault === 'no-subject') delete data.subject_token
      if (fault === 'other-application') data.binding.application = 'different'
      if (fault === 'other-destination') data.binding.resource = s.mcp
      return Response.json(data)
    }
    if (url === s.issuer + '/token') {
      if (init.body.get('grant_type') !== exchange) other++
      requests++
      assert.ok(init.body.get('subject_token') === subject)
      assert.equal(init.body.get('resource'), s.resource)
      assert.equal(init.body.get('scope'), 'stock.read')
      if (fault === 'unsupported') return Response.json({ error: 'unsupported_grant_type' }, { status: 400 })
      const r = await send(url, init)
      const pair = await r.clone().json()
      downstream = pair.access_token
      if (fault === 'no-token') return Response.json({ ...pair, access_token: undefined })
      if (fault === 'wrong-type') return Response.json({ ...pair, issued_token_type: 'urn:invalid' })
      return r
    }
    if (url === s.issuer + '/token/introspection' && init.body.get('token') !== entry) {
      const r = await send(url, init)
      const response = await r.json()
      if (fault === 'issuer') response.iss = s.g
      if (fault === 'audience') response.aud = s.mcp
      if (fault === 'no-client') delete response.client_id
      return Response.json(response)
    }
    if (url === s.resource + '/stock') {
      stock++
      assert.ok(downstream && downstream !== subject && downstream !== entry)
      assert.ok(new Headers(init.headers).get('authorization') === 'Bearer ' + downstream)
    }
    if (url === s.issuer + '/iam/v1/delegations' || url === s.issuer + '/iam/v1/custody/existing') other++
    return send(url, init)
  })
  const invalid = await p.call('stock_lookup', { ...lookup, extra: true })
  assert.equal(invalid.error?.code, -32602)
  assert.equal(subject, undefined)
  let expected = 0
  const rejected = {
    'no-delegate': 'invalid_custody_response',
    'no-subject': 'invalid_custody_response',
    'other-application': 'custody_mismatch',
    'other-destination': 'custody_mismatch',
    unsupported: 'authority_rejected',
    'no-token': 'invalid_credential_response',
    'wrong-type': 'unexpected_token_type',
    issuer: 'invalid_token',
    audience: 'invalid_token',
    'no-client': 'invalid_token',
  }
  for (fault of Object.keys(rejected)) {
    const response = await p.call('stock_lookup', lookup)
    if (!['no-delegate', 'no-subject', 'other-application', 'other-destination'].includes(fault)) expected++
    assert.equal(requests, expected, fault)
    assert.equal(response.error, undefined)
    const code = 'target_authorization_unavailable'
    assert.deepEqual(
      response.result,
      { isError: true, structuredContent: { code }, content: [{ type: 'text', text: code }] },
      fault,
    )
    const audit = s.gdb
      .prepare(
        "SELECT a.detail, c.policy FROM audit a JOIN calls c ON a.correlation=c.id WHERE a.kind='credential_rejected' ORDER BY a.seq DESC LIMIT 1",
      )
      .get()
    assert.equal(audit.policy, 1)
    assert.equal(audit.detail, 'exchange:' + rejected[fault], fault)
    assert.equal(stock, 0)
    assert.equal(s.count('dispatch'), 0)
    assert.equal(other, 0)
  }
  assert.equal(requests, 6)
  assert.equal(
    s.gdb.prepare("SELECT count(*) n FROM audit WHERE kind='credential_rejected'").get().n,
    Object.keys(rejected).length,
  )
  fault = ''
  const r = await p.call('stock_lookup', lookup)
  assert.equal(r.result.structuredContent.available, 120)
  assert.equal(requests, 7)
  assert.equal(stock, 1)
  assert.equal(other, 0)
  assert.equal(s.count('dispatch'), 1)
})

test('AC67 仅替换仓储自省得到的经办人、原应用、网关客户端或目标，逐项拒绝后才恢复', async (t) => {
  const { s, p, activate } = await custody(t, 'exchange')
  await activate('allow')
  const send = globalThis.fetch
  const inspector = 'Basic ' + Buffer.from('warehouse:' + s.stockConfig.enterprise.secret).toString('base64')
  let override = {},
    seen = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const r = await send(url, init)
    if (
      url === s.issuer + '/token/introspection' &&
      new Headers(init.headers).get('authorization') === inspector
    ) {
      const grant = await r.json()
      seen++
      return Response.json({ ...grant, ...override })
    }
    return r
  })
  for (override of [
    { actor_id: 'another' },
    { origin_client: 'unknown' },
    { client_id: 'other' },
    { aud: s.mcp },
    { sub: undefined },
  ]) {
    const r = await p.call('stock_lookup', lookup)
    assert.equal(r.result?.isError, true)
    assert.equal(s.count('dispatch'), 0)
  }
  assert.equal(seen, 5)
  override = {}
  const granted = await p.call('stock_lookup', lookup)
  assert.equal(granted.result.structuredContent.available, 120)
  assert.equal(seen, 6)
  assert.equal(s.count('dispatch'), 1)
  const accepted = s.wdb.prepare("SELECT actor,client FROM dispatch WHERE action='stock'").get()
  assert.equal(accepted.actor, 'operator')
  assert.equal(accepted.client, 'portal')
})

test('AC15/67 采购门户遇到保管绑定缺失提示排查目标授权，不提示修改商品', async (t) => {
  const { servePortal } = await import('../../services/portal/src/main.ts')
  const { data } = await import('./support.mjs')
  const { s, activate } = await custody(t, 'exchange')
  await activate('allow')
  const origin = new URL(s.portal).origin
  const portal = await servePortal({
    origin,
    issuer: s.issuer,
    mcp: s.mcp,
    application: 'portal',
    tenant: 'org',
    folder: data(t),
    signer: s.intentKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  })
  t.after(portal.close)
  const b = browser()
  const post = async (action, input = {}) => {
    const { body } = await b.go(origin + '/')
    const csrf = body.match(/name="csrf" value="([^"]+)"/)[1]
    return b.go(origin + '/', { csrf, action, ...input })
  }
  const auth = await post('login')
  const cb = await b.login(auth.location, 'operator', s.pw)
  assert.equal((await b.go(cb.href)).status, 303)
  assert.equal((await post('prepare', { type: 'stock_lookup', ...lookup })).status, 303)
  const task = (await b.go(origin + '/')).body.match(/name="task" value="([^"]+)"/)[1]
  omitCustodyAudience(t, s)
  const r = await post('confirm', { task })
  assert.equal(r.status, 503)
  assert.match(r.body, /目标业务授权暂不可用/)
  assert.match(r.body, /接入管理员/)
  assert.doesNotMatch(r.body, /请检查填写内容|subject_token|Bearer |binding/)
  assert.equal(s.count('dispatch'), 0)
})

for (const [reuseMode, cache, acquired] of [
  ['A', 300, 2],
  ['C', 300, 1],
  ['C', 0, 3],
]) {
  test('AC93 独立开放两个工具，串行窗口 ' + reuseMode + ' ' + cache, async (t) => {
    const { s, p, activate, count } = await custody(t, 'existing', { narrow: true, reuseMode, cache })
    await activate('allow')
    for (const name of ['stock_lookup', 'stock_availability', 'stock_lookup']) {
      const result = (await p.call(name, lookup)).result.structuredContent
      assert.equal(result.available, 120)
      if (name === 'stock_availability')
        assert.deepEqual(Object.keys(result).sort(), ['available', 'sku', 'unit'])
    }
    assert.equal(count('resolve'), acquired)
    assert.equal(s.count('dispatch'), 3)
    assert.equal(s.gdb.prepare("SELECT count(*) n FROM calls WHERE source='hit'").get().n, 3 - acquired)
  })
}
for (const [reuseMode, merge, acquired] of [
  ['A', true, 2],
  ['A', false, 20],
  ['C', true, 1],
  ['C', false, 20],
]) {
  for (const cache of [0, 60])
    test('AC97 两种工具并发冷读 ' + reuseMode + ' 合并=' + merge + ' 窗口=' + cache, async (t) => {
      const { s, p, activate, count } = await custody(t, 'exchange', {
        narrow: true,
        reuseMode,
        cache,
        merge,
        hold: false,
      })
      await activate('allow')
      // Keep all cold readers at the adapter entry. The test barrier must
      // not consume the operational timeout of a real HTTP request.
      const { adapters } = await import('../../services/gateway/src/adapters.ts')
      const exchange = adapters.exchange
      const { promise: cold, resolve: release } = Promise.withResolvers()
      let started = 0
      t.mock.method(adapters, 'exchange', async (input) => {
        started++
        await cold
        return exchange(input)
      })
      const calls = Array.from({ length: 20 }, (_, i) =>
        p.call(i % 2 ? 'stock_lookup' : 'stock_availability', lookup),
      )
      const responses = Promise.allSettled(calls)
      try {
        await eventually(
          () =>
            s.gdb.prepare("SELECT count(*) n FROM calls WHERE state='processing'").get().n === 20 &&
            started === acquired,
        )
        assert.equal(count('resolve'), 0)
      } finally {
        release()
      }
      for (const response of await responses) {
        if (response.status === 'rejected') throw response.reason
        const result = response.value
        assert.equal(
          result.result?.structuredContent?.available,
          120,
          result.result?.structuredContent?.code ?? result.error?.code?.toString(),
        )
      }
      assert.equal(count('resolve'), acquired)
      assert.equal(count('issue'), acquired)
      assert.equal(s.count('dispatch'), 20)
      assert.equal(s.gdb.prepare("SELECT count(*) n FROM calls WHERE source='merged'").get().n, 20 - acquired)
      assert.equal(s.gdb.prepare("SELECT count(*) n FROM calls WHERE source='hit'").get().n, 0)
      assert.equal(s.gdb.prepare('SELECT count(*) n FROM external_usage WHERE sent IS NOT NULL').get().n, 20)
      assert.equal(
        s.gdb
          .prepare("SELECT count(*) n FROM audit WHERE kind='measurement' AND correlation='decision'")
          .get().n,
        20,
      )
      assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.available, 120)
      assert.equal(s.count('dispatch'), 21)
      assert.equal(count('resolve'), acquired + Number(cache === 0))
      assert.equal(count('issue'), acquired + Number(cache === 0))
      assert.equal(
        s.gdb.prepare("SELECT count(*) n FROM calls WHERE source='hit'").get().n,
        Number(cache > 0),
      )
    })
}
test('AC134 获取首票前先占外部额度，未发送时释放，已发送不退回', async (t) => {
  const { s, p, activate, count, unblock } = await custody(t, 'existing', { hold: true, quota: 1 })
  await activate('allow')
  const first = p.call('stock_lookup', lookup)
  await eventually(() => count('resolve') === 1)
  assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.code, 'quota_exhausted')
  assert.equal(count('resolve'), 1)
  unblock()
  assert.equal((await first).result.structuredContent.available, 120)
  assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.code, 'quota_exhausted')
  assert.equal(s.count('dispatch'), 1)
})

for (const events of [true, false])
  test('AC105/127 低风险证据复用仅限 I8 有效预算，逐笔仍访问仓储，撤权投递=' + events, async (t) => {
    const { p, s, activate } = await custody(t, 'existing', { cache: 300, evidence: 5, events })
    await activate('allow')
    for (let i = 0; i < 3; i++)
      assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.available, 120)
    const metrics = Object.fromEntries(
      s.gdb
        .prepare("SELECT correlation,count(*) n FROM audit WHERE kind='measurement' GROUP BY correlation")
        .all()
        .map((x) => [x.correlation, x.n]),
    )
    assert.equal(s.count('dispatch'), 3)
    assert.equal(metrics.decision, 3)
    assert.equal(metrics.resolution, 1)
    assert.equal(metrics.hit, 2)
    assert.equal(metrics.evidence_hit ?? 0, events ? 2 : 0)
    assert.equal(metrics.downstream_introspection, events ? 2 : 4)
    assert.ok(metrics.external_introspection >= 3)
  })

for (const overlapping of [false, true])
  test('AC98 全部等待者退出，迟到的旧材料不能供下一笔复用，跨轮在途=' + overlapping, async (t) => {
    const { Dispatch } = await import('../../services/gateway/src/dispatch.ts')
    const { p, s, activate, count, unblock } = await custody(t, 'exchange', { cache: 300, merge: true })
    await activate('allow')
    const active = []
    const actual = Dispatch.prototype.invoke
    t.mock.method(Dispatch.prototype, 'invoke', function (input) {
      active.push(input.aborted)
      return actual.call(this, input)
    })
    const controller = new AbortController()
    const calls = Array.from({ length: 20 }, (_, index) =>
      fetch(s.mcp, {
        method: 'POST',
        signal: controller.signal,
        headers: { ...p.auth, 'content-type': 'application/json' },
        body: JSON.stringify({
          id: index + 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { name: 'stock_lookup', arguments: lookup },
        }),
      }).catch((e) => e.name),
    )
    await eventually(() => active.length === 20 && count('resolve') === 1)
    controller.abort()
    assert.ok((await Promise.all(calls)).every((v) => v === 'AbortError'))
    await eventually(() => active.every((cancelled) => cancelled()))
    const failed = () => s.gdb.prepare("SELECT COUNT(*) n FROM calls WHERE state='failed'").get().n
    if (!overlapping) {
      unblock()
      await eventually(() => failed() === 20)
      assert.equal(count('issue'), 0)
      assert.equal(s.count('dispatch'), 0)
      assert.equal(s.gdb.prepare('SELECT COUNT(*) n FROM external_usage').get().n, 0)
    }
    const next = p.call('stock_lookup', lookup)
    await eventually(() => count('resolve') === 2)
    unblock()
    assert.equal((await next).result.structuredContent.available, 120)
    await eventually(() => failed() === 20)
    assert.equal(s.count('dispatch'), 1)
    assert.equal(count('issue'), 1)
    assert.equal(s.gdb.prepare("SELECT count(*) n FROM calls WHERE source='hit'").get().n, 0)
    assert.equal(s.gdb.prepare('SELECT COUNT(*) n FROM external_usage').get().n, 1)
  })
test('AC99 单键等待名额有界，超限不另取票，正常请求继续', async (t) => {
  const { s, p, activate, count, unblock } = await custody(t, 'existing', { merge: true, maxWaiters: 1 })
  await activate('allow')
  const first = p.call('stock_lookup', lookup)
  await eventually(() => count('resolve') === 1)
  const second = await p.call('stock_lookup', lookup)
  assert.equal(second.result.structuredContent.code, 'resolution_busy')
  unblock()
  assert.equal((await first).result.structuredContent.available, 120)
  assert.equal(count('resolve'), 1)
  assert.equal(s.count('dispatch'), 1)
})

test('AC134 在途预留跨 UTC 日界，两实例争当日最后一次发送', async (t) => {
  const { replica } = await import('./replica.mjs')
  const { s, p, activate, count, unblock } = await custody(t, 'existing', { hold: true, quota: 1 })
  const other = await replica(t, s)
  await activate('allow')
  const before = p.call('stock_lookup', lookup)
  await eventually(() => count('resolve') === 1)
  const db = new DatabaseSync(join(s.cfg.folder, 'gateway.sqlite'))
  try {
    // Only the previous day's pending reservation changes. The send transaction
    // has to use the actual UTC day even while the other process holds its slot.
    assert.equal(db.prepare('UPDATE external_usage SET day=day-1 WHERE sent IS NULL').run().changes, 1)
  } finally {
    db.close()
  }
  const today = other(p, 'stock_lookup', lookup)
  await eventually(() => count('resolve') === 2)
  unblock()
  assert.equal((await before).result.structuredContent.code, 'quota_exhausted')
  assert.equal((await today).result.structuredContent.available, 120)
  const used = s.gdb.prepare('SELECT day,sent FROM external_usage').all()
  assert.equal(used.length, 1)
  assert.equal(used[0].day, Math.floor(used[0].sent / 86400000))
  assert.equal(s.count('dispatch'), 1)
})

test('AC124 限流按获取域退避，恢复后只试探一笔且每位调用方独立发送', async (t) => {
  const { s, p, activate, count } = await custody(t, 'existing', { merge: true, hold: false })
  await activate('allow')
  const send = globalThis.fetch
  let requests = 0
  let release
  let barrier = new Promise((ok) => {
    release = ok
  })
  t.after(() => release())
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === s.cfg.existing.url) {
      requests++
      await barrier
      if (requests === 1) return new Response(null, { status: 429, headers: { 'retry-after': '2' } })
    }
    return send(url, init)
  })
  const batch = () => Promise.all(Array.from({ length: 20 }, () => p.call('stock_lookup', lookup)))
  const full = () => s.gdb.prepare("SELECT count(*) n FROM calls WHERE state='processing'").get().n === 20
  const throttled = batch()
  await eventually(full)
  release()
  assert.ok((await throttled).every((x) => x.result.structuredContent.code === 'resolution_throttled'))
  assert.ok((await batch()).every((x) => x.result.structuredContent.code === 'resolution_throttled'))
  assert.equal(requests, 1)
  assert.equal(s.count('dispatch'), 0)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM external_usage').get().n, 0)
  await new Promise((ok) => setTimeout(ok, 2100))
  barrier = new Promise((ok) => {
    release = ok
  })
  const recovered = batch()
  await eventually(full)
  release()
  assert.ok((await recovered).every((x) => x.result.structuredContent.available === 120))
  assert.equal(requests, 2)
  assert.equal(count('resolve'), 1)
  assert.equal(s.count('dispatch'), 20)
})
