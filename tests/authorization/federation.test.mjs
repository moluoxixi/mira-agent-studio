import { backends } from './workbench.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { authorize, authority, basic, browser, data, origin, random, token } from './support.mjs'
import { initialize, serveIdentity } from '../../services/identity/src/main.ts'
import { workspace } from './workbench.mjs'
import { stack } from './stack.mjs'

async function federation(t) {
  const upstream = await origin(),
    secret = random(),
    password = random(),
    root = random(),
    app = await origin(),
    external = app + '/callback'
  async function identity(cfg) {
    const original = authority(upstream, data(t), [
      { id: 'enterprise', name: '企业应用', secret, redirect: external, scopes: ['openid'] },
      {
        id: 'broker',
        name: '统一权限系统',
        secret,
        redirect: cfg.issuer + '/federation/callback',
        scopes: ['openid'],
      },
    ])
    original.tenant = cfg.tenant
    await initialize(original, [
      {
        id: 'employee',
        name: '同名账号',
        password,
        clients: ['enterprise', 'broker'],
        actions: ['platform.read'],
      },
      { id: 'unmapped', name: '同名账号', password, clients: ['broker'], actions: ['platform.read'] },
      { id: 'owner', name: '管理', password: root, clients: [], actions: ['iam.admin'] },
    ])
    const server = await serveIdentity(original)
    t.after(server.close)
    cfg.federation = {
      issuer: upstream,
      client: 'broker',
      secret,
      mappings: [{ sub: 'employee', account: 'operator', revision: 1 }],
    }
  }
  const m = browser()
  async function change(body) {
    const address = upstream + '/admin'
    const csrf = (await m.go(address)).body.match(/name="csrf" value="([^"]+)"/)[1]
    assert.equal((await m.go(address, { csrf, ...body })).status, 303)
  }
  async function disable() {
    await change({ action: 'login', account: 'owner', password: root })
    await change({ action: 'disable', subject: 'employee' })
  }
  async function handoff(b, start, subject = 'employee') {
    const cb = await b.login(start, subject, password)
    assert.equal(cb.pathname, '/federation/callback')
    return cb.href
  }
  return { identity, handoff, disable, password, upstream, secret, external, change }
}
for (const backend of backends) {
  test(backend + ' · AC44 联合登录只信新签发者，未映射、换浏览器、重放、停用均阻断', async (t) => {
    const x = await federation(t)
    const { s, b, post } = await workspace(t, backend, { identity: x.identity })
    const start = async () => (await post('oidc')).data.url
    const copy = await x.handoff(b, await start(), 'unmapped')
    assert.equal((await b.go(copy)).status, 403)
    const other = browser()
    const cb = await x.handoff(other, await start())
    assert.equal((await b.go(cb)).status, 403)
    assert.equal((await post('v1/session')).status, 401)
    const clean = browser()
    const done = await x.handoff(clean, await start())
    const final = await clean.login(done, 'not-used', 'not-used')
    assert.equal((await clean.go(done)).status, 403)
    assert.equal(final.searchParams.get('iss'), s.issuer)
    assert.equal(final.pathname, '/api/oidc/callback')
    assert.equal((await b.go(final.href)).location?.split('#').at(-1), 'home')
    assert.equal((await post('v1/session')).data.actor, 'operator')
    await x.disable()
    assert.equal((await post('v1/session')).data?.actor, undefined)
    assert.notEqual((await post('v1/enterprise/catalog')).status, 200)
    assert.equal(s.count('dispatch'), 0)
  })
}
test('AC44 · 原签发、联合签发有独立账户与签名，联合端复验上游资格并拒已停用主体的待兑码', async (t) => {
  const x = await federation(t)
  const callback = (await origin()) + '/cb',
    key = random()
  const s = await stack(t, {
    identity: x.identity,
    clients: [{ id: 'second', name: '第二应用', secret: key, redirect: callback, scopes: ['openid'] }],
    logins: ['second'],
  })
  const b = browser(),
    verifier = random()
  const direct = await b.login(
    authorize(x.upstream, 'enterprise', 'openid', null, x.external, verifier),
    'employee',
    x.password,
  )
  const fields = (u, redirect_uri) => ({
    grant_type: 'authorization_code',
    redirect_uri,
    code: u.searchParams.get('code'),
    code_verifier: verifier,
  })
  const original = await token(x.upstream, fields(direct, x.external), 'enterprise', x.secret)
  assert.equal(original.status, 200)
  const keys = async (issuer) => createLocalJWKSet((await b.go(issuer + '/jwks')).data)
  assert.equal(
    (
      await jwtVerify(original.data.id_token, await keys(x.upstream), {
        issuer: x.upstream,
        audience: 'enterprise',
      })
    ).payload.sub,
    'employee',
  )
  const a = authorize(s.issuer, 'second', 'openid', null, callback, verifier)
  const federated = async () => {
    const browser2 = browser(),
      cb = await x.handoff(browser2, a)
    return browser2.login(cb, 'unused', 'unused')
  }
  const down = await token(s.issuer, fields(await federated(), callback), 'second', key)
  assert.equal(down.status, 200)
  const trusted = await keys(s.issuer)
  assert.equal(
    (await jwtVerify(down.data.id_token, trusted, { issuer: s.issuer, audience: 'second' })).payload.sub,
    'operator',
  )
  await assert.rejects(jwtVerify(original.data.id_token, trusted, { issuer: s.issuer, audience: 'second' }))
  const md = (await b.go(s.issuer + '/.well-known/openid-configuration')).data
  const who = () =>
    b.go(md.userinfo_endpoint, undefined, { authorization: 'Bearer ' + down.data.access_token })
  assert.equal((await who()).data.sub, 'operator')
  const unspent = fields(await federated(), callback)
  await x.disable()
  assert.notEqual((await token(s.issuer, unspent, 'second', key)).status, 200)
  assert.notEqual((await who()).status, 200)
  await x.change({ action: 'enable', subject: 'employee' })
  assert.notEqual((await who()).status, 200)
  const grant = await b.go(
    s.issuer + '/iam/v1/access/resolve',
    { tenant: 'org', appId: 'second', subject: 'operator' },
    { authorization: basic('second', key), origin: null },
    true,
  )
  assert.notEqual(grant.data?.admitted, true)
})
