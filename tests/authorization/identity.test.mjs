import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { authority, origin, random, data, authorize, token, basic, browser } from './support.mjs'
import { serveIdentity, initialize } from '../../services/identity/src/main.ts'

test('OIDC 登录与 MCP、仓储资源分离，PKCE、回调、刷新和撤销', async (t) => {
  const issuer = await origin()
  const redirect = (await origin()) + '/callback'
  const resource = (await origin()) + '/mcp'
  const secret = random(),
    pw = random(),
    admin = random()
  const config = authority(issuer, data(t), [
    { id: 'web', name: '工作台', redirect, secret, scopes: ['openid'] },
    { id: 'portal', name: '采购门户', redirect, resource, scopes: ['mcp.read'], refresh: true },
    { id: 'gateway', name: '网关', secret, inspect: [resource], scopes: [] },
    { id: 'screen', name: '看板', secret, machine: true, resource, scopes: ['mcp.read'] },
  ])
  await initialize(config, [
    { id: 'user', name: '用户', password: pw, clients: ['web', 'portal'], actions: ['stock.read'] },
    { id: 'admin', name: '管理员', password: admin, clients: [], actions: ['iam.admin'] },
  ])
  const service = await serveIdentity(config)
  t.after(() => service.close())
  const b = browser()
  const md = (await b.go(issuer + '/.well-known/openid-configuration')).data
  assert.equal(md.issuer, issuer)
  assert.deepEqual(md.code_challenge_methods_supported, ['S256'])
  assert.equal((await b.go(issuer + '/.well-known/oauth-authorization-server')).data.issuer, issuer)
  const verifier = random()
  const url = authorize(issuer, 'web', 'openid', null, redirect, verifier)
  const returned = await b.login(url, 'user', pw)
  const fields = {
    grant_type: 'authorization_code',
    redirect_uri: redirect,
    code: returned.searchParams.get('code'),
    code_verifier: verifier,
  }
  const result = await token(issuer, fields, 'web', secret)
  assert.equal(result.status, 200, JSON.stringify([result.data?.error, result.data?.error_description]))
  const keys = createLocalJWKSet((await b.go(md.jwks_uri)).data)
  const { payload } = await jwtVerify(result.data.id_token, keys, { issuer, audience: 'web' })
  assert.equal(payload.sub, 'user')
  assert.equal(payload.nonce, new URL(url).searchParams.get('nonce'))
  const info = await b.go(md.userinfo_endpoint, undefined, {
    authorization: 'Bearer ' + result.data.access_token,
  })
  assert.equal(info.data.sub, 'user')
  assert.equal((await token(issuer, fields, 'web', secret)).status, 400)
  const portal = authorize(issuer, 'portal', 'mcp.read', resource, redirect, verifier)
  assert.equal((await b.go(portal.replace('&resource=' + encodeURIComponent(resource), ''))).status, 400)
  const approved = await b.login(portal, 'user', pw)
  const exchange = { ...fields, resource, code: approved.searchParams.get('code') }
  const noResource = await token(issuer, { ...fields, code: exchange.code }, 'portal')
  assert.equal(noResource.status, 400)
  const pair = await Promise.all([token(issuer, exchange, 'portal'), token(issuer, exchange, 'portal')])
  assert.equal(
    pair.filter((x) => x.status === 200).length,
    1,
    JSON.stringify([
      approved.searchParams.get('error'),
      approved.searchParams.get('error_description'),
      pair.map((x) => [x.data?.error, x.data?.error_description]),
    ]),
  )
  const approved2 = await b.login(portal, 'user', pw)
  const issued = (await token(issuer, { ...exchange, code: approved2.searchParams.get('code') }, 'portal'))
    .data
  assert.ok(issued.refresh_token)
  const inspect = async (value) =>
    (await b.go(md.introspection_endpoint, { token: value }, { authorization: basic('gateway', secret) }))
      .data
  const verified = await inspect(issued.access_token)
  assert.equal(verified.active, true)
  assert.equal(verified.aud, resource)
  assert.equal(verified.tenant, 'org')
  assert.equal(verified.sub, 'user')
  assert.equal((await inspect(result.data.access_token)).active, false)
  const renew = { grant_type: 'refresh_token', resource, refresh_token: issued.refresh_token }
  const newer = await token(issuer, renew, 'portal')
  assert.equal(newer.status, 200)
  assert.notEqual(newer.data.refresh_token, issued.refresh_token)
  assert.equal((await token(issuer, renew, 'portal')).status, 400)
  assert.equal((await inspect(newer.data.access_token)).active, false)
  const machine = await token(
    issuer,
    { grant_type: 'client_credentials', scope: 'mcp.read', resource },
    'screen',
    secret,
  )
  assert.equal((await inspect(machine.data.access_token)).client_id, 'screen')
})

test('两台设备按 sid 退出，管理员撤准入，旧库或丢失水位拒绝启动', async (t) => {
  const { copyFileSync, renameSync } = await import('node:fs')
  const issuer = await origin(),
    app = await origin(),
    folder = data(t)
  const secret = random(),
    admin = random(),
    password = random(),
    redirect = app + '/callback'
  const config = authority(issuer, folder, [
    { id: 'web', name: '工作台', secret, redirect, scopes: ['openid'], logout: app + '/logout' },
  ])
  await initialize(config, [
    { id: 'user', password, name: '甲', actions: ['stock.read'], clients: ['web'] },
    { id: 'owner', password: admin, name: '管理员', actions: ['iam.admin'], clients: [] },
  ])
  const service = await serveIdentity(config)
  t.after(service.close)
  const login = async () => {
    const v = random(),
      b = browser()
    const url = authorize(issuer, 'web', 'openid', null, redirect, v)
    const code = (await b.login(url, 'user', password)).searchParams.get('code')
    const grant = await token(
      issuer,
      { code, code_verifier: v, redirect_uri: redirect, grant_type: 'authorization_code' },
      'web',
      secret,
    )
    const keys = createLocalJWKSet((await b.go(issuer + '/jwks')).data)
    const { payload } = await jwtVerify(grant.data.id_token, keys, { issuer, audience: 'web' })
    assert.ok(payload.sid)
    return payload.sid
  }
  const a = await login(),
    b = await login()
  assert.notEqual(a, b)
  const client = browser()
  const ask = (path, sid) =>
    client.go(
      issuer + '/iam/v1/' + path,
      { subject: 'user', appId: 'web', sid, tenant: 'org' },
      { authorization: basic('web', secret) },
      true,
    )
  assert.equal((await ask('access/resolve', a)).data.admitted, true)
  copyFileSync(folder + '/authority.sqlite', folder + '/old')
  assert.equal((await ask('logout', a)).status, 200)
  assert.equal((await ask('access/resolve', a)).data.admitted, false)
  assert.equal((await ask('access/resolve', b)).data.admitted, true)
  const visit = async (form = {}) => {
    const login = await client.go(issuer + '/admin')
    const csrf = login.body.match(/name="csrf" value="([^"]+)"/)[1]
    return client.go(issuer + '/admin', { csrf, ...form })
  }
  assert.equal((await visit({ action: 'login', account: 'owner', password: admin })).status, 303)
  assert.equal((await visit({ action: 'disable', subject: 'user' })).status, 303)
  assert.equal((await ask('access/resolve', b)).data.admitted, false)
  await service.close()
  copyFileSync(folder + '/old', folder + '/authority.sqlite')
  await assert.rejects(serveIdentity(config), /recovery_required/)
  renameSync(config.guard, config.guard + '.disconnected')
  await assert.rejects(serveIdentity(config), /recovery_required/)
})

test('AC43/45/83 两个登记应用和个人找回。错误授权与跨客户端换码不发票，找回结束刷新族', async (t) => {
  const issuer = await origin(),
    folder = data(t),
    endpoint = await origin(),
    resource = (await origin()) + '/mcp'
  const key = random(),
    pw = random(),
    owner = random(),
    updated = random(),
    redirect = endpoint + '/callback'
  const conf = authority(issuer, folder, [
    ...['portal', 'other'].map((id) => ({
      id,
      name: id,
      redirect,
      resource,
      scopes: ['mcp.read'],
      refresh: true,
    })),
    { id: 'gateway', name: '网关', secret: key, inspect: [resource], scopes: [] },
    { id: 'work', name: '独立应用', secret: random(), redirect, scopes: ['openid'] },
  ])
  await initialize(conf, [
    {
      id: 'user',
      name: '入职人员',
      password: pw,
      active: false,
      clients: ['work', 'portal', 'other'],
      actions: ['stock.read'],
    },
    { id: 'admin', name: '管理', password: owner, clients: [], actions: ['iam.admin'] },
  ])
  const service = await serveIdentity(conf)
  t.after(service.close)
  const manager = browser()
  async function act(form) {
    const csrf = (await manager.go(issuer + '/admin')).body.match(/name="csrf" value="([^"]+)"/)[1]
    assert.equal((await manager.go(issuer + '/admin', { csrf, ...form })).status, 303)
  }
  await act({ action: 'login', account: 'admin', password: owner })
  await act({ action: 'enable', subject: 'user' })
  const verifier = random(),
    auth = authorize(issuer, 'portal', 'mcp.read', resource, redirect, verifier)
  for (const wrong of [
    { redirect_uri: endpoint + '/not-registered' },
    { scope: 'mcp.write' },
    { code_challenge: '' },
    { code_challenge_method: 'plain' },
  ]) {
    const u = new URL(auth)
    for (const [k, v] of Object.entries(wrong)) u.searchParams.set(k, v)
    const r = await browser().go(u.href)
    assert.equal(r.status, 400)
    assert.equal(r.location, undefined)
  }
  const denied = await browser().login(auth, 'user', pw, true)
  assert.equal(denied.searchParams.get('code'), null)
  assert.equal(denied.searchParams.get('error'), 'access_denied')
  async function fields() {
    const cb = await browser().login(auth, 'user', pw)
    return {
      grant_type: 'authorization_code',
      resource,
      code: cb.searchParams.get('code'),
      redirect_uri: redirect,
      code_verifier: verifier,
    }
  }
  for (const [client, wrong] of [
    ['other', {}],
    ['portal', { redirect_uri: endpoint + '/bad' }],
    ['portal', { code_verifier: random() }],
  ]) {
    const bad = await token(issuer, { ...(await fields()), ...wrong }, client)
    assert.notEqual(bad.status, 200)
    assert.ok(!bad.data.access_token)
  }
  async function grant() {
    const r = await token(issuer, await fields(), 'portal')
    assert.equal(r.status, 200)
    return r.data
  }
  const grants = await Promise.all([grant(), grant()])
  const check = async (tokenValue) =>
    (
      await manager.go(
        issuer + '/token/introspection',
        { token: tokenValue },
        { authorization: basic('gateway', key) },
      )
    ).data.active
  for (const g of grants) assert.equal(await check(g.access_token), true)
  await act({ action: 'recover', subject: 'user', replacement: updated })
  for (const g of grants) {
    assert.equal(await check(g.access_token), false)
    assert.notEqual(
      (
        await token(
          issuer,
          { grant_type: 'refresh_token', resource, refresh_token: g.refresh_token },
          'portal',
        )
      ).status,
      200,
    )
  }
  const client = conf.clients.at(-1)
  const cb = await browser().login(
    authorize(issuer, 'work', 'openid', null, redirect, verifier),
    'user',
    updated,
  )
  const login = await token(
    issuer,
    {
      grant_type: 'authorization_code',
      code_verifier: verifier,
      code: cb.searchParams.get('code'),
      redirect_uri: redirect,
    },
    'work',
    client.secret,
  )
  assert.equal(login.status, 200)
  assert.ok(login.data.id_token)
})
