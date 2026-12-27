import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { stack, portalClient, continueCall, lookup } from './stack.mjs'
import { replica } from './replica.mjs'
import { random, data, token } from './support.mjs'
import { rules, validate } from '../../services/gateway/src/config.ts'
import { serveGateway } from '../../services/gateway/src/main.ts'

const tool = 'stock_lookup'
async function setup(t, cache = 0) {
  const path = join(data(t), 'vault.sqlite')
  const s = await stack(t, {
    identity(c) {
      c.clients.find((x) => x.id === 'gateway').refresh = true
    },
    configure(c) {
      c.sharedVault = { path, key: random(), rotateReads: true }
      c.policy = rules(c).map((r) =>
        r.mode === 'portal' && r.action === 'stock.read'
          ? { ...r, readReuseSeconds: cache, refreshSeconds: 180 }
          : r,
      )
    },
  })
  const p = await portalClient(s)
  const vault = new DatabaseSync(path, { readOnly: true })
  vault.exec('PRAGMA busy_timeout=5000')
  t.after(() => vault.close())
  const original = globalThis.fetch
  const used = [],
    grants = []
  let modify, refused
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (
      url === s.issuer + '/token' &&
      init?.body instanceof URLSearchParams &&
      init.body.get('resource') === s.resource
    ) {
      const refresh = init.body.get('refresh_token')
      if (refresh) used.push(refresh)
      const response = await original(url, init)
      if (response.ok) {
        const value = await response.clone().json()
        grants.push(value)
        if (refresh && modify) return modify(value)
      }
      return response
    }
    if (url === s.resource + '/stock' && refused) return new Response(null, { status: 401 })
    return original(url, init)
  })
  const first = await continueCall(s, p, tool, lookup)
  assert.equal(first.result.result.structuredContent.available, 120)
  assert.equal(grants.length, 1)
  assert.ok(grants[0].refresh_token)
  assert.equal(s.count('dispatch'), 1)
  const assertPrivate = () => {
    for (const file of [path, join(s.cfg.folder, 'gateway.sqlite'), join(s.warehouse, 'inventory.sqlite')]) {
      const bytes = readFileSync(file)
      for (const g of grants)
        for (const value of [g.access_token, g.refresh_token]) assert.ok(!bytes.includes(value))
    }
  }
  return {
    s,
    p,
    path,
    used,
    grants,
    vault,
    assertPrivate,
    change(fn) {
      modify = fn
    },
    refuse() {
      refused = true
    },
  }
}
test('AC36 真实轮换与重启，无缓存复原，重放旧代使整个授权族失效', async (t) => {
  const { s, p, used, grants, assertPrivate } = await setup(t, 60)
  assert.equal((await p.call(tool, lookup)).result.structuredContent.available, 120)
  assert.equal(used.length, 0)
  await s.gateway.close()
  const restarted = await serveGateway(s.cfg)
  t.after(restarted.close)
  assert.equal((await p.call(tool, lookup)).result.structuredContent.available, 120)
  assert.equal(used.length, 1)
  assert.equal(grants.length, 2)
  assert.notEqual(grants[1].refresh_token, grants[0].refresh_token)
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM calls WHERE source='refresh'").get().n, 1)
  assertPrivate()
  const replay = await token(
    s.issuer,
    { grant_type: 'refresh_token', refresh_token: grants[0].refresh_token, resource: s.resource },
    s.cfg.downstream.id,
    s.cfg.downstream.secret,
  )
  assert.notEqual(replay.status, 200)
  // The observer also counted the intentionally injected old-generation request.
  assert.equal(used.length, 2)
  await p.call(tool, lookup)
  await p.call(tool, lookup)
  assert.equal(s.count('dispatch'), 3)
  assert.equal(used.length, 2)
})
for (const fault of ['lost', 'scope', 'replay', 'late']) {
  test('AC36/71 续签隔离 ' + fault + '，旧代不得重用或写回', async (t) => {
    const { s, p, used, grants, vault, change, assertPrivate } = await setup(t)
    const row = vault.prepare('SELECT * FROM rotations').get()
    assert.ok(row)
    change((value) => {
      if (fault === 'lost') throw Error('lost response')
      if (fault === 'late') {
        const db = new DatabaseSync(join(s.cfg.folder, 'gateway.sqlite'))
        try {
          const credential = db.prepare('SELECT credential FROM dispatches').get().credential
          db.prepare("INSERT INTO blocked VALUES(?,'credential',?)").run(
            credential,
            Math.floor(Date.now() / 1000),
          )
        } finally {
          db.close()
        }
        return Response.json(value)
      }
      return Response.json({
        ...value,
        ...(fault === 'scope'
          ? { scope: 'stock.read stock.submit' }
          : { refresh_token: grants[0].refresh_token }),
      })
    })
    const failure = await p.call(tool, lookup)
    assert.ok(failure.result?.isError || failure.error)
    assert.equal(used.length, 1)
    assert.equal(s.count('dispatch'), 1)
    assert.equal(vault.prepare('SELECT count(*) n FROM rotations').get().n, 0)
    const recovered = new DatabaseSync(s.cfg.sharedVault.path)
    try {
      recovered
        .prepare('INSERT INTO rotations(domain,expires,claim,material) VALUES(?,?,?,?)')
        .run(row.domain, row.expires, row.claim, row.material)
    } finally {
      recovered.close()
    }
    await p.call(tool, lookup)
    const fresh = await p.call(tool, lookup)
    if (fault === 'lost') assert.equal(fresh.result?.structuredContent?.code, 'refresh_unknown')
    else assert.equal(fresh.error?.code, -32042)
    assert.equal(used.length, 1)
    assert.equal(s.count('dispatch'), 1)
    assertPrivate()
  })
}
test('AC36 两个网关在同一代轮换窗口只允许一个后继', async (t) => {
  const { s, p, used, change, vault } = await setup(t)
  const second = await replica(t, s)
  let release, announce
  const entered = new Promise((done) => (announce = done))
  const resume = new Promise((done) => (release = done))
  change(async (v) => {
    announce()
    await resume
    return Response.json(v)
  })
  const pending = p.call(tool, lookup)
  await Promise.race([
    entered,
    pending.then(() => {
      throw Error('rotation not reached')
    }),
  ])
  try {
    const concurrent = await second(p, tool, lookup)
    assert.ok(concurrent.error || concurrent.result?.isError)
    assert.equal(s.count('dispatch'), 1)
  } finally {
    release()
  }
  assert.equal((await pending).result.structuredContent.available, 120)
  assert.equal(used.length, 1)
  assert.equal(s.count('dispatch'), 2)
  assert.equal(vault.prepare('SELECT count(*) n FROM rotations WHERE claim IS NULL').get().n, 1)
  assert.equal((await second(p, tool, lookup)).result.structuredContent.available, 120)
  assert.equal(s.count('dispatch'), 3)
})
test('AC36 只有显式启用共享保管的门户库存读可续签，写及岗位无此能力', async (t) => {
  const { s } = await setup(t)
  for (const sharedVault of [undefined, { path: s.cfg.sharedVault.path, key: random() }])
    assert.throws(() => validate({ ...s.cfg, sharedVault }, s.cfg.policy))
  for (const r of s.cfg.policy.filter((x) => !x.refreshSeconds))
    assert.throws(() =>
      validate(
        s.cfg,
        s.cfg.policy.map((x) => (x === r ? { ...x, refreshSeconds: 90 } : x)),
      ),
    )
})

test('AC71 仓储明确拒票后热缓存和同一授权族均停止，不自动换票重发', async (t) => {
  const { s, p, used, refuse, assertPrivate } = await setup(t, 60)
  refuse()
  const r = await p.call(tool, lookup)
  assert.ok(r.error || r.result?.isError)
  assert.equal(s.gdb.prepare("SELECT count(*) n FROM blocked WHERE kind='rotation'").get().n, 1)
  const second = await replica(t, s)
  const blocked = await second(p, tool, lookup)
  assert.ok(blocked.error || blocked.result?.isError)
  assert.equal((await second(p, tool, lookup)).error.code, -32042)
  await p.call(tool, lookup)
  assert.equal(used.length, 0)
  assert.equal(s.count('dispatch'), 1)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM dispatches').get().n, 2)
  assertPrivate()
})

test('AC36/38 仓储客户端可续签库存读时，申请出库仍只签发一次性写票', async (t) => {
  const { s, p, grants } = await setup(t)
  const { confirmed } = await import('./stack.mjs')
  const item = { ...lookup, quantity: 1 }
  const submit = await continueCall(s, p, 'submit_outbound', item, await confirmed(s, item))
  assert.equal(submit.result.result.structuredContent.status, 'pending')
  assert.equal(grants.length, 2)
  assert.equal(typeof grants[1].refresh_token, 'undefined')
  assert.equal(s.count('applications'), 1)
  assert.equal(s.stock(), 120)
})

for (const cache of [0, 60])
  test('AC121 同一代二十笔并发刷新只有一次换票，无额外补授权，窗口 ' + cache, async (t) => {
    const { eventually } = await import('./support.mjs')
    const { s, p, used, change } = await setup(t, cache)
    await s.gateway.close()
    const restarted = await serveGateway(s.cfg)
    t.after(restarted.close)
    let release
    const barrier = new Promise((ok) => {
      release = ok
    })
    t.after(release)
    change(async (value) => {
      await barrier
      return Response.json(value)
    })
    const batch = Promise.all(Array.from({ length: 20 }, () => p.call(tool, lookup)))
    await eventually(
      () =>
        used.length === 1 &&
        s.gdb.prepare("SELECT count(*) n FROM calls WHERE state='processing'").get().n === 20,
    )
    release()
    const results = await batch
    assert.equal(used.length, 1)
    const expected = cache ? 20 : 1
    assert.equal(results.filter((x) => x.result?.structuredContent?.available === 120).length, expected)
    assert.equal(
      results.filter((x) => x.result?.structuredContent?.code === 'refresh_busy').length,
      20 - expected,
    )
    assert.equal(s.count('dispatch'), expected + 1)
    assert.equal(s.gdb.prepare('SELECT count(*) n FROM interactions').get().n, 1)
  })
