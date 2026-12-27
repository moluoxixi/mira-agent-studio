import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stack } from './stack.mjs'
import { basic, browser, random, sha, eventually, origin } from './support.mjs'
import { validate, rules, packageHash } from '../../services/gateway/src/config.ts'

async function schedule(t) {
  const secret = random()
  const base = await origin()
  const b = browser()
  const until = Math.floor(Date.now() / 1000) + 3600
  const s = await stack(t, {
    logins: ['workbench'],
    clients: [
      {
        id: 'workbench',
        secret,
        name: '测试工作台',
        redirect: base + '/api/oidc/callback',
        scopes: ['openid'],
      },
    ],
    installations: [
      {
        id: 'workbench',
        origin: base,
        secret: random(),
        callbackSecret: random(),
        admins: ['operator'],
        actions: ['stock.read'],
      },
    ],
    accounts: [
      {
        id: 'counter',
        name: '盘点岗',
        password: random(),
        clients: ['workbench', 'gateway'],
        actions: ['stock.read'],
      },
    ],
    positions: ['counter'],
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
  const run = (assignment, extra = {}, headers = {}) =>
    browser().go(
      s.issuer + '/iam/v1/assignments/resolve',
      { tenant: s.cfg.tenant, team: 'sales', assignment, ...extra },
      { origin: null, authorization: basic('workbench', secret), ...headers },
      true,
    )
  const check = async (assignment, state) => {
    const r = await run(assignment)
    assert.equal(r.status, 200)
    assert.equal(r.data.state, state)
    assert.doesNotMatch(r.body, /access_token|refresh_token|authorization_code|permitId|csrf/)
    if (state === 'authorized') {
      assert.equal(r.data.actor, assignment === 'count' ? 'counter' : 'operator')
      assert.equal(r.data.position, 'counter')
      assert.equal(r.data.sku, 'MILK-01')
      assert.ok(r.data.expiresAt > r.data.issuedAt && r.data.expiresAt <= r.data.issuedAt + 5)
      return r.data.basis
    }
    assert.deepEqual(r.data, { state: 'awaiting_authorization' })
  }
  return { run, check, approve, s }
}
test('AC17/65 岗位派工与个人委托按主体、应用、空间及期限独立核验', async (t) => {
  const { run, check, approve, s } = await schedule(t)
  await check('count', 'awaiting_authorization')
  await check('assisted', 'awaiting_authorization')
  await approve('count', 'operator', 'allow', 403)
  await approve('count', 'counter', 'allow', 403)
  await approve('assisted', 'owner', 'allow', 403)
  await approve('assisted', 'operator', 'allow', 403)
  await approve('expired', 'owner', 'allow', 403)
  assert.notEqual((await run('expired')).status, 200)
  await approve('count', 'owner')
  for (const extra of [
    { sku: 'OTHER' },
    { actor: 'operator' },
    { action: 'stock.submit' },
    { tenant: 'other' },
    { team: 'other' },
  ])
    assert.notEqual((await run('count', extra)).status, 200)
  assert.notEqual((await run('missing')).status, 200)
  assert.notEqual((await run('count', {}, { authorization: basic('workbench', random()) })).status, 200)
  assert.notEqual((await run('count', {}, { origin: s.issuer })).status, 200)
  const before = await check('count', 'authorized')
  await check('assisted', 'awaiting_authorization')
  await approve('assisted', 'operator')
  await check('assisted', 'authorized')
  await approve('assisted', 'operator', 'deny')
  await check('assisted', 'awaiting_authorization')
  await check('count', 'authorized')
  await approve('assisted', 'operator')
  await approve('count', 'owner', 'deny')
  await check('assisted', 'awaiting_authorization')
  await check('count', 'awaiting_authorization')
  await approve('count', 'owner')
  await check('assisted', 'awaiting_authorization')
  await check('count', 'authorized')
  assert.notEqual(await check('count', 'authorized'), before)
  assert.equal(s.count('dispatch'), 0)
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
test('AC22/51 · 重派期间暂时离线的个人委托不能被新派工继承，删除岗位登记拒启', async (t) => {
  const { serveIdentity } = await import('../../services/identity/src/main.ts')
  const { s, approve, check } = await schedule(t)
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
  await check('assisted', 'authorized')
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
  await check('assisted', 'awaiting_authorization')
  assert.equal(s.count('dispatch'), 0)
  await approve('assisted', 'operator')
  await check('assisted', 'authorized')
  await restored.close()
  await assert.rejects(async () => {
    const unsafe = await serveIdentity({ ...s.config, custody: [] })
    await unsafe.close()
  }, /registration_mismatch/)
})
