import { backends } from './workbench.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { generateKeyPairSync } from 'node:crypto'
import { SignJWT } from 'jose'
import { authorizationProbe, workspace } from './workbench.mjs'
import { random, sha, basic } from './support.mjs'

// A test-only issuer controls individual failure responses. Its keys and
// authorization codes exist only for this test. The applications under test
// run their actual HTTP clients in separate JVM and Node processes.
async function fixture(t, backend) {
  const rsa = () => generateKeyPairSync('rsa', { modulusLength: 2048 })
  const signing = rsa(),
    other = rsa()
  const kid = random(),
    now = () => Math.floor(Date.now() / 1000)
  const key = { ...signing.publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }
  const state = { metadata: {}, claims: {}, userinfo: {}, access: {}, key, signing: signing.privateKey }
  const codes = new Map(),
    tokens = new Map(),
    hits = new Map()
  let issuer, clientSecret, redirect
  const server = createServer(async (req, res) => {
    const path = req.url
    hits.set(path, (hits.get(path) ?? 0) + 1)
    const respond = (data, status = 200) => {
      res.setHeader('content-type', 'application/json')
      res.writeHead(status)
      res.end(JSON.stringify(data))
    }
    if (path === '/.well-known/openid-configuration')
      return respond({
        issuer,
        authorization_endpoint: issuer + '/login',
        token_endpoint: issuer + '/token',
        jwks_uri: issuer + '/keys',
        userinfo_endpoint: issuer + '/info',
        code_challenge_methods_supported: ['S256'],
        ...state.metadata,
      })
    if (path === '/keys') return respond({ keys: [state.key] })
    if (path === '/info')
      return tokens.has(req.headers.authorization)
        ? respond({ sub: 'operator', ...state.userinfo })
        : respond({}, 401)
    if (req.headers.authorization !== basic('workbench', clientSecret)) return respond({}, 401)
    let body = ''
    for await (const part of req) body += part
    if (path === '/token') {
      const input = new URLSearchParams(body),
        code = input.get('code'),
        challenge = codes.get(code)
      codes.delete(code)
      if (
        !challenge ||
        input.get('redirect_uri') !== redirect ||
        input.get('grant_type') !== 'authorization_code' ||
        sha(input.get('code_verifier') ?? '') !== challenge.pkce
      )
        return respond({ error: 'invalid_grant' }, 400)
      const access = random(),
        sid = random()
      tokens.set('Bearer ' + access, sid)
      const jwt = await new SignJWT({
        iss: issuer,
        sub: 'operator',
        aud: 'workbench',
        iat: now(),
        exp: now() + 150,
        sid,
        nonce: challenge.nonce,
        ...state.claims,
      })
        .setProtectedHeader({ alg: 'RS256', kid: state.keyId ?? kid, typ: state.typ })
        .sign(state.signing)
      return respond({ token_type: 'Bearer', access_token: access, id_token: jwt })
    }
    if (path === '/iam/v1/access/resolve') {
      const p = JSON.parse(body)
      if (![...tokens.values()].includes(p.sid) || p.subject !== 'operator') return respond({}, 403)
      return respond({
        profile: 'C',
        issuer,
        subject: p.subject,
        tenant: 'north',
        appId: 'workbench',
        active: true,
        admitted: true,
        allow: ['app.enter', 'spaces.list'],
        deny: [],
        revision: 1,
        issuedAt: now(),
        expiresAt: now() + 4,
        ...state.access,
      })
    }
    respond({}, 404)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((done) => server.close(done)))
  issuer = 'http://127.0.0.1:' + server.address().port
  const { b, base, post, f, s } = await workspace(t, backend, {
    events: false,
    setup(f, cfg) {
      cfg.issuer = issuer
      clientSecret = f.env[cfg.secretEnv]
      redirect = cfg.origin + '/api/oidc/callback'
    },
  })
  const db = authorizationProbe(t, f)
  const count = () => db.prepare('SELECT count(*) n FROM m_login_session').get().n
  const start = () => post('oidc')
  async function callback(badPkce = false) {
    const r = await start()
    assert.equal(r.status, 200)
    const u = new URL(r.data.url),
      q = u.searchParams,
      code = random()
    assert.equal(u.origin, issuer)
    assert.equal(q.get('code_challenge_method'), 'S256')
    assert.equal(q.get('redirect_uri'), redirect)
    codes.set(code, { pkce: badPkce ? random() : q.get('code_challenge'), nonce: q.get('nonce') })
    return redirect + '?' + new URLSearchParams({ iss: issuer, state: q.get('state'), code })
  }
  const success = async (url) => (await b.go(url)).location === base + '/#home'
  const hit = (path) => hits.get(path) ?? 0
  const reject = async (name, badPkce = false) => {
    const cb = await callback(badPkce)
    const keys = hit('/keys')
    assert.equal(await success(cb), false, name)
    assert.equal(await success(cb), false, name + ' repeated')
    assert.ok(hit('/keys') - keys <= 1, name)
    assert.equal(count(), 0, name)
  }
  return { s, state, key, signing, other, start, post, callback, success, hit, reject, count }
}
for (const backend of backends) {
  test(backend + ' AC08/09/10/11 逐项核对受信端点、登录票、UserInfo、准入及会话数量', async (t) => {
    const { s, state, key, signing, other, start, post, callback, success, hit, reject, count } =
      await fixture(t, backend)
    for (const metadata of [
      { issuer: 'https://wrong.invalid' },
      { code_challenge_methods_supported: ['plain'] },
      ...['authorization_endpoint', 'jwks_uri', 'token_endpoint', 'userinfo_endpoint'].map((field) => ({
        [field]: s.issuer + '/other',
      })),
    ]) {
      state.metadata = metadata
      assert.notEqual((await start()).status, 200)
    }
    assert.equal(hit('/token'), 0)
    assert.equal(hit('/info'), 0)
    state.metadata = {}
    await reject('pkce', true)
    state.typ = 'logout+jwt'
    await reject('wrong token type')
    delete state.typ
    for (const [name, claims] of Object.entries({
      issuer: { iss: s.issuer },
      subject: { sub: 'different' },
      audience: { aud: 'portal' },
      nonce: { nonce: random() },
      expired: { exp: Math.floor(Date.now() / 1000) - 1 },
      early: { nbf: Math.floor(Date.now() / 1000) + 60 },
      wrongAuthorisedParty: { azp: 'portal' },
      multi: { aud: ['workbench', 'portal'], azp: 'portal' },
      missingParty: { aud: ['workbench', 'portal'] },
      emptyParty: { azp: '' },
      untrustedAdditional: { aud: ['workbench', 'unknown'], azp: 'workbench' },
      emptySession: { sid: '' },
    })) {
      state.claims = claims
      await reject(name)
    }
    state.claims = {}
    state.signing = other.privateKey
    await reject('signature')
    state.signing = signing.privateKey
    state.keyId = random()
    await reject('unrecognized key')
    delete state.keyId
    state.userinfo = { sub: 'another' }
    await reject('userinfo')
    state.userinfo = {}
    for (const access of [
      { tenant: 'other' },
      { appId: 'portal' },
      { subject: 'another' },
      { admitted: false },
      { active: false },
      { revision: 0 },
      { profile: 'B' },
    ]) {
      state.access = access
      await reject(Object.keys(access)[0])
    }
    state.access = {}
    state.claims = { aud: ['workbench'] }
    assert.equal(await success(await callback()), true, 'one registered audience')
    assert.equal(count(), 1)
    assert.equal((await post('v1/session')).data.actor, 'operator')
    assert.equal(s.count('dispatch'), 0)
  })
}

test('AC10 网关本人同意绑定登录客户端，额外受众和不符的授权方均不得通过', async (t) => {
  const { Authority } = await import('../../services/gateway/src/provider.ts')
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const kid = random(),
    nonce = random(),
    issuer = 'https://id.example',
    id = 'authorize'
  const key = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' }
  const a = new Authority(
    {
      issuer,
      login: { id },
      origin: 'https://gateway.example',
      subjects: [{ sub: 'pair', actor: 'operator' }],
    },
    { jwks_uri: issuer + '/keys' },
  )
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, issuer + '/keys')
    return Response.json({ keys: [key] })
  })
  async function check(claims) {
    const id_token = await new SignJWT({ iss: issuer, sub: 'pair', aud: id, nonce, ...claims })
      .setProtectedHeader({ kid, alg: 'RS256' })
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(privateKey)
    a.token = async () => ({ id_token })
    return a.identity(random(), random(), nonce)
  }
  for (const claims of [
    { azp: 'wrong' },
    { azp: '' },
    { aud: [id, 'untrusted'], azp: id },
    { nonce: random() },
  ])
    await assert.rejects(check(claims))
  assert.equal(await check({ aud: [id] }), 'operator')
  assert.equal(await check({ azp: id }), 'operator')
})
