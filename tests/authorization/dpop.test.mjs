import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { calculateJwkThumbprint, decodeJwt, decodeProtectedHeader, SignJWT } from 'jose'
import { stack, portalClient, continueCall, lookup, confirmed } from './stack.mjs'
import { sha, random } from './support.mjs'

async function registration() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  const jkt = await calculateJwkThumbprint(jwk)
  return {
    privateKey,
    jwk,
    jkt,
    settings: {
      gatewayDpopJkt: jkt,
      identity(cfg) {
        cfg.clients.find((c) => c.id === 'gateway').dpopJkt = jkt
      },
      gateway: { dpop: { privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), jkt } },
    },
  }
}
test('AC18 · 业务 DPoP 绑定授权码和资源，缓存同票时逐次证明，拒旧证明、错钥和降级', async (t) => {
  const profile = await registration(),
    s = await stack(t, profile.settings),
    p = await portalClient(s)
  const send = globalThis.fetch,
    observed = [],
    tokens = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const h = new Headers(init?.headers)
    if (url === s.issuer + '/token' && h.has('dpop')) tokens.push(h.get('dpop'))
    if (url === s.resource + '/stock') observed.push(init)
    return send(url, init)
  })
  const first = await continueCall(s, p, 'stock_lookup', lookup)
  assert.equal(first.result.result.structuredContent.available, 120)
  assert.equal((await p.call('stock_lookup', lookup)).result.structuredContent.available, 120)
  assert.equal(tokens.length, 1)
  assert.equal(decodeJwt(tokens[0]).htu, s.issuer + '/token')
  assert.equal(decodeJwt(tokens[0]).ath, undefined)
  assert.equal(observed.length, 2)
  const [a, b] = observed.map((r) => new Headers(r.headers))
  assert.ok(a.get('authorization').startsWith('DPoP ') && a.get('authorization') === b.get('authorization'))
  const [proof1, proof2] = [a, b].map((h) => h.get('dpop'))
  const body = decodeJwt(proof2)
  assert.notEqual(body.jti, decodeJwt(proof1).jti)
  assert.equal(body.ath, sha(a.get('authorization').slice(5)))
  assert.equal(body.htm, 'POST')
  assert.equal(body.htu, s.resource + '/stock')
  assert.equal(await calculateJwkThumbprint(decodeProtectedHeader(proof2).jwk), profile.jkt)
  const mismatch = await registration()
  const proof = (signer, payload = body) =>
    new SignJWT(payload)
      .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: signer.jwk })
      .sign(signer.privateKey)
  const replay = async (headers, expected = 401) => {
    const r = await send(s.resource + '/stock', { ...observed[1], headers })
    assert.equal(r.status, expected)
    await r.text()
  }
  await replay(b, 409)
  const replace = (k, v) => {
    const x = new Headers(b)
    x.set(k, v)
    return x
  }
  await replay(replace('dpop', proof1))
  await replay(replace('dpop', await proof(mismatch)))
  await replay(replace('authorization', 'Bearer ' + a.get('authorization').slice(5)))
  for (const patch of [{ ath: random() }, { htu: s.resource + '/receipt' }, { htm: 'DELETE' }, { iat: 1 }]) {
    await replay(replace('dpop', await proof(profile, { ...body, ...patch })))
  }
  assert.equal(s.count('dispatch'), 2)
  const item = { ...lookup, quantity: 1 }
  const write = await continueCall(s, p, 'submit_outbound', item, await confirmed(s, item))
  assert.equal(write.result.result.structuredContent.status, 'pending')
  assert.equal(s.count('applications'), 1)
  assert.equal(s.stock(), 120)
})
test('AC18 · 仓储登记的持有键与网关不符时拒绝起单和发件', async (t) => {
  const profile = await registration(),
    s = await stack(t, { ...profile.settings, gatewayDpopJkt: random() }),
    p = await portalClient(s)
  const r = await p.call('stock_lookup', lookup)
  assert.ok(r.result?.isError || (r.error && r.error.code !== -32042))
  assert.equal(s.count('dispatch'), 0)
  assert.equal(s.gdb.prepare('SELECT COUNT(*) n FROM interactions').get().n, 0)
})
