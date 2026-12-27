import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workspace } from './workbench.mjs'
import { backends, user } from '../platform/fixture.mjs'
import { basic, browser, random, sha, eventually } from './support.mjs'
import { validate, rules, packageHash } from '../../services/gateway/src/config.ts'

async function schedule(t, backend, options = {}) {
  const scheduler = { id: 'roster', key: random(), assignments: ['count', 'assisted', 'expired'] }
  const until = Math.floor(Date.now() / 1000) + 3600
  const { s, b, base, post, login, f } = await workspace(t, backend, {
    accounts: [
      {
        id: 'counter',
        name: '盘点岗',
        password: random(),
        clients: ['workbench', 'gateway'],
        actions: ['stock.read'],
      },
    ],
    positions: options.positions ?? ['counter'],
    subjects: [{ sub: 'counter', actor: 'counter' }],
    identity(cfg, { resource }) {
      cfg.custody = ['count', 'assisted', 'expired'].map((id) => ({
        id,
        mode: id === 'assisted' ? 'delegated' : 'position',
        subject: id === 'assisted' ? 'operator' : 'counter',
        client: 'gateway',
        application: 'workbench',
        adapter: 'enterprise',
        resource,
        scope: 'stock.read',
        chain: sha(JSON.stringify(['sales', id])),
        duty: {
          team: 'sales',
          position: 'counter',
          sku: 'MILK-01',
          until: id === 'expired' ? until - 4000 : until,
          ...(id === 'assisted' ? { parent: 'count' } : {}),
        },
      }))
    },
    configure(cfg) {
      cfg.installations[0].modes = ['user', 'position', 'delegated']
      cfg.enterprise = { url: cfg.issuer + '/iam/v1/delegations', client: cfg.downstream }
    },
    setup(f, cfg) {
      cfg.scheduler = scheduler
      cfg.subjects.push({ sub: 'counter', actor: 'counter' })
      f.config.actors.push(user('org', 'POSITION', 'counter', false, true))
    },
  })
  const approve = async (assignment, account, decision = 'allow', expected = 200) => {
    const url = s.issuer + '/delegations/' + assignment
    const page = await b.go(url)
    assert.equal(page.status, 200)
    assert.match(page.body, /MILK-01/)
    const csrf = page.body.match(/name="csrf" value="([^"]+)"/)[1]
    const result = await b.go(url, {
      account,
      password: account === 'owner' ? s.iamAdmin : s.accounts.find((x) => x.id === account).password,
      csrf,
      decision,
    })
    assert.equal(result.status, expected, result.body.slice(0, 80))
  }
  const auth = { origin: null, authorization: basic(scheduler.id, scheduler.key) }
  const run = (assignment, occurrence = 1, extra = {}, headers = {}) =>
    browser().go(
      base + '/api/assigned-inventory',
      { assignment, occurrence, ...extra },
      { ...auth, ...headers },
      true,
    )
  const check = async (assignment, occurrence, state) => {
    const r = await run(assignment, occurrence)
    assert.equal(r.status, 200, JSON.stringify(r.data))
    assert.equal(r.data.state, state)
    assert.doesNotMatch(r.body, /access_token|refresh_token|authorization_code|permitId|csrf/)
    if (state === 'finished') {
      assert.equal(r.data.result.sku, 'MILK-01')
      assert.equal(r.data.result.available, 120)
    } else assert.equal(r.data.result, undefined)
  }
  return { run, check, approve, s, b, login, f, base, post, auth }
}
for (const backend of backends) {
  test(backend + ' · 岗位派工、本人限时委托分别核权，撤销不回落，重派不复活旧委托', async (t) => {
    const { run, check, approve, s, b, login, f, post, auth } = await schedule(t, backend)
    await check('count', 1, 'awaiting_authorization')
    await check('assisted', 1, 'awaiting_authorization')
    await approve('count', 'operator', 'allow', 403)
    await approve('count', 'counter', 'allow', 403)
    await approve('assisted', 'owner', 'allow', 403)
    await approve('assisted', 'operator', 'allow', 403)
    await approve('expired', 'owner', 'allow', 403)
    assert.notEqual((await run('expired')).status, 200)
    await approve('count', 'owner')
    const denied = [
      run('count', 1, { sku: 'OTHER' }),
      run('count', 1, { actor: 'operator' }),
      run('count', 1, { action: 'stock.submit' }),
      run('missing'),
      run('count', 1, {}, { authorization: basic('roster', random()) }),
      run('count', 1, {}, { 'X-Mira-User': 'operator' }),
      run('count', 1, {}, { origin: s.issuer }),
    ]
    for (const r of await Promise.all(denied)) assert.notEqual(r.status, 200)
    assert.equal(s.count('dispatch'), 0)
    const parallel = await Promise.all([run('count'), run('count')])
    assert.deepEqual(
      parallel.map((x) => x.status).sort(),
      [200, 409],
      JSON.stringify(parallel.map((x) => x.data)),
    )
    assert.equal(s.count('dispatch'), 1)
    await f.start()
    assert.equal((await run('count')).status, 409)
    const cb = await login()
    assert.equal((await b.go(cb)).status, 303)
    assert.notEqual(
      (await post('assigned-inventory', { assignment: 'count', occurrence: 2 }, auth)).status,
      200,
    )
    await check('assisted', 1, 'awaiting_authorization')
    await approve('assisted', 'operator')
    await check('assisted', 1, 'finished')
    await approve('assisted', 'operator', 'deny')
    await check('assisted', 2, 'awaiting_authorization')
    await check('count', 2, 'finished')
    await approve('assisted', 'operator')
    await approve('count', 'owner', 'deny')
    await check('assisted', 2, 'awaiting_authorization')
    await check('count', 3, 'awaiting_authorization')
    await approve('count', 'owner')
    await check('assisted', 2, 'awaiting_authorization')
    await check('count', 3, 'finished')
    assert.deepEqual(
      s.wdb
        .prepare('SELECT actor FROM dispatch ORDER BY rowid')
        .all()
        .map((r) => r.actor),
      ['counter', 'operator', 'counter', 'counter'],
    )
    assert.equal(s.count('dispatch'), 4)
    assert.equal(s.stock(), 120)
    const policies = rules(s.cfg)
    assert.equal(policies.length, new Set(policies.map((r) => r.mode + ':' + r.action)).size)
    for (const mode of ['position', 'delegated']) {
      const forMode = policies.filter((x) => x.mode === mode)
      assert.deepEqual(
        forMode.map((x) => [x.action, x.adapter, x.readReuseSeconds, x.coalesceReads]),
        [['stock.read', 'enterprise', 0, false]],
      )
      for (const bad of [
        { readReuseSeconds: 20 },
        { coalesceReads: true },
        { adapter: 'oauth', digest: packageHash('oauth') },
      ])
        assert.throws(() =>
          validate(
            s.cfg,
            policies.map((x) => (x.mode === mode ? { ...x, ...bad } : x)),
          ),
        )
    }
    assert.equal(s.gdb.prepare('SELECT COUNT(*) AS n FROM interactions').get().n, 0)
  })
  test(backend + ' · 原人有仓库权限也不能绕过岗位的仓库限制', async (t) => {
    const { run, approve, s } = await schedule(t, backend, { positions: ['unrelated'] })
    await approve('count', 'owner')
    await approve('assisted', 'operator')
    for (const id of ['count', 'assisted']) assert.notEqual((await run(id)).status, 200)
    assert.equal(s.count('dispatch'), 0)
  })
}

for (const backend of backends) {
  test(backend + ' · AC17/65 同一发布版本分别使用本人、岗位、外部代办、应用自身和岗位限时委托', async (t) => {
    const { approve: consent, s, b, post, check, login } = await schedule(t, backend)
    const { portalClient, continueCall, lookup, approve } = await import('./stack.mjs')
    assert.equal((await b.go(await login())).status, 303)
    const id = random()
    await post('business', { op: 'prepare', action: 'stock.read', args: lookup, id })
    const pending = await post('business', { op: 'confirm', id, revision: 1 })
    await approve(b, s, pending.data.url)
    const ready = await post('business', { op: 'status', id })
    assert.equal(
      (await post('business', { op: 'continue', id, revision: ready.data.revision })).data.result.available,
      120,
    )
    await consent('count', 'owner')
    await check('count', 1, 'finished')
    const portal = await portalClient(s)
    assert.equal(
      (await continueCall(s, portal, 'stock_lookup', lookup)).result.result.structuredContent.available,
      120,
    )
    const screen = await portalClient(s, true)
    assert.equal((await screen.call('stock_lookup', lookup)).result.structuredContent.available, 120)
    for (const [tool, args] of [
      ['stock_lookup', { ...lookup, actor: 'operator' }],
      ['submit_outbound', { ...lookup, quantity: 1 }],
    ]) {
      const r = await screen.call(tool, args)
      assert.ok(r.result?.isError || r.error)
    }
    await consent('assisted', 'operator')
    await check('assisted', 1, 'finished')
    const rows = s.wdb.prepare('SELECT actor,client,duty,credential FROM dispatch ORDER BY rowid').all()
    assert.deepEqual(
      rows.map((r) => [r.actor, r.client, r.duty ? JSON.parse(r.duty).position : null]),
      [
        ['operator', 'workbench', null],
        ['counter', 'workbench', 'counter'],
        ['operator', 'portal', null],
        ['screenW', 'screenW', null],
        ['operator', 'workbench', 'counter'],
      ],
    )
    assert.equal(new Set(rows.map((r) => r.credential)).size, 5)
    const calls = s.gdb
      .prepare("SELECT source,policy,domain FROM calls WHERE state='finished' ORDER BY rowid")
      .all()
    assert.deepEqual(
      calls.map((x) => x.source),
      ['first', 'enterprise', 'first', 'machine', 'enterprise'],
    )
    assert.equal(new Set(calls.map((r) => r.domain)).size, 5)
    assert.equal(new Set(calls.map((r) => r.policy)).size, 1)
    assert.equal(s.count('applications'), 0)
  })
}

test('AC22/51 · 重派期间暂时离线的个人委托不能被新派工继承，删除岗位登记拒启', async (t) => {
  const { serveIdentity } = await import('../../services/identity/src/main.ts')
  const { s, approve, check } = await schedule(t, 'java')
  // Replacing the issuer on the same port can leave a socket from the old
  // server in the HTTP pool. Wait on public discovery, never retry consent.
  const waitForIssuer = () =>
    eventually(async () => {
      const response = await fetch(s.issuer + '/.well-known/openid-configuration').catch(() => null)
      if (!response) return false
      assert.equal(response.status, 200)
      assert.equal((await response.json()).issuer, s.issuer)
      return true
    })
  await approve('count', 'owner')
  await approve('assisted', 'operator')
  await check('assisted', 1, 'finished')
  await s.iam.close()
  const partial = await serveIdentity({
    ...s.config,
    custody: s.config.custody.filter((c) => c.id !== 'assisted'),
  })
  t.after(partial.close)
  await waitForIssuer()
  await approve('count', 'owner', 'deny')
  await approve('count', 'owner')
  await partial.close()
  const restored = await serveIdentity(s.config)
  t.after(restored.close)
  await waitForIssuer()
  await check('assisted', 2, 'awaiting_authorization')
  assert.equal(s.count('dispatch'), 1)
  await approve('assisted', 'operator')
  await check('assisted', 2, 'finished')
  await restored.close()
  await assert.rejects(async () => {
    const unsafe = await serveIdentity({ ...s.config, custody: [] })
    await unsafe.close()
  }, /registration_mismatch/)
})
