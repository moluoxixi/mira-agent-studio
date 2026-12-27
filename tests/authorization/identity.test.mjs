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

test('IAM-2 I8 取证契约按已登记验证方、租户、撤权水位提供，非验证客户端不可继承', async (t) => {
  const { stack } = await import('./stack.mjs')
  const s = await stack(t, { events: true })
  const endpoint = s.issuer + '/iam/v1/capabilities'
  const read = (client) => fetch(endpoint, { headers: { authorization: basic(client.id, client.secret) } })
  const response = await read(s.cfg.downstream)
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.deepEqual(
    [result.binding, result.appId, result.tenant, result.issuer],
    ['IAM-2', 'gateway', 'org', s.issuer],
  )
  assert.equal(result.evidence.introspection, 'online')
  assert.equal(result.evidence.lowRiskReadSeconds, 5)
  assert.ok(result.evidence.expiresMs > result.evidence.issuedMs)
  assert.equal((await read(s.cfg.screen)).status, 403)
  assert.equal((await fetch(endpoint)).status, 403)
  assert.ok(!JSON.stringify(result).includes(s.cfg.downstream.secret))
})

test('T49 同名角色按应用隔离，组内显式拒绝优先，过期分配失效且管理员撤销产生 I5', async (t) => {
  const issuer = await origin(),
    owner = random(),
    a = random(),
    b = random()
  const cfg = authority(issuer, data(t), [
    { id: 'alpha', name: '甲', secret: a, redirect: (await origin()) + '/cb', scopes: ['openid'] },
    { id: 'beta', name: '乙', secret: b, redirect: (await origin()) + '/cb', scopes: ['openid'] },
  ])
  cfg.events = [{ client: 'alpha', target: (await origin()) + '/events', key: random() }]
  cfg.directory = {
    subjects: [
      { id: 'buyers', kind: 'group' },
      { id: 'china', kind: 'department' },
    ],
    edges: [
      { member: 'user', parent: 'buyers' },
      { member: 'buyers', parent: 'china' },
    ],
    applications: [
      {
        appId: 'alpha',
        version: 1,
        actions: ['read', 'write', 'old'],
        roles: [
          { id: 'manager', allow: ['read', 'write'] },
          { id: 'deny', deny: ['write'] },
          { id: 'past', allow: ['old'] },
        ],
        assignments: [
          { id: 'assignment', subject: 'user', role: 'manager' },
          { id: 'restrict', subject: 'china', role: 'deny' },
          { id: 'expired', subject: 'buyers', role: 'past', until: 1 },
        ],
      },
      {
        appId: 'beta',
        version: 1,
        actions: ['approve'],
        roles: [{ id: 'manager', allow: ['approve'] }],
        assignments: [{ id: 'assignment', subject: 'user', role: 'manager' }],
      },
    ],
  }
  const users = [
    { id: 'user', name: '采购员', clients: ['alpha', 'beta'], actions: ['legacy'], password: random() },
    { id: 'admin', name: '管理员', clients: [], actions: ['iam.admin'], password: owner },
  ]
  await initialize(cfg, users)
  const service = await serveIdentity(cfg)
  t.after(service.close)
  const ui = browser()
  const access = async (appId, secret) =>
    (
      await ui.go(
        issuer + '/iam/v1/access/resolve',
        { tenant: 'org', appId, subject: 'user' },
        { authorization: basic(appId, secret) },
        true,
      )
    ).data
  const first = await access('alpha', a)
  assert.deepEqual(first.allow, ['read'])
  assert.deepEqual(first.deny, ['write'])
  assert.deepEqual((await access('beta', b)).allow, ['approve'])
  const visit = async (fields) => {
    const page = await ui.go(issuer + '/admin')
    const csrf = page.body.match(/name="csrf" value="([^"]+)"/)[1]
    return ui.go(issuer + '/admin', { csrf, ...fields })
  }
  assert.equal((await visit({ action: 'login', account: 'admin', password: owner })).status, 303)
  const revoke = {
    action: 'withdrawGrant',
    subject: 'user',
    client: 'alpha',
    grant: 'assignment',
    revision: '1',
  }
  assert.equal((await visit(revoke)).status, 303)
  assert.equal((await visit(revoke)).status, 409)
  const after = await access('alpha', a)
  assert.deepEqual(after.allow, [])
  assert.ok(after.revision > first.revision)
  assert.deepEqual((await access('beta', b)).allow, ['approve'])
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(cfg.folder + '/authority.sqlite', { readOnly: true })
  try {
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM delivery JOIN history USING(event) WHERE delivery.client='alpha' AND history.kind='revoke'",
        )
        .get().n,
      1,
    )
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    db.close()
  }
  await service.close()
  await assert.rejects(serveIdentity({ ...cfg, tenant: 'other' }), /registration_mismatch/)
  cfg.directory.edges.push({ member: 'china', parent: 'buyers' })
  const other = data(t)
  await assert.rejects(
    initialize({ ...cfg, folder: other, guard: other + '/fence.db' }, users),
    /invalid_hierarchy/,
  )
})

test('T49 多个登录应用共享人员时，不给未声明动作清单的应用推断权限', async (t) => {
  const issuer = await origin(),
    secret = random()
  const clients = await Promise.all(
    ['alpha', 'beta'].map(async (id) => ({
      id,
      name: id,
      secret,
      redirect: (await origin()) + '/cb',
      scopes: ['openid'],
    })),
  )
  const cfg = authority(issuer, data(t), clients)
  const users = [
    {
      id: 'user',
      name: '采购员',
      clients: ['alpha', 'beta'],
      actions: ['approve', 'read'],
      password: random(),
    },
    { id: 'admin', name: '管理员', clients: [], actions: ['iam.admin'], password: random() },
  ]
  await initialize(cfg, users)
  const service = await serveIdentity(cfg)
  t.after(service.close)
  for (const appId of ['alpha', 'beta']) {
    const access = await browser().go(
      issuer + '/iam/v1/access/resolve',
      { tenant: 'org', appId, subject: 'user' },
      { authorization: basic(appId, secret) },
      true,
    )
    assert.equal(access.status, 200)
    assert.deepEqual(access.data.allow, [])
  }
})

test('AI07 · 管理员按账号翻页，只取本页人员、分配和可恢复应用，操作后复核原页', async (t) => {
  const issuer = await origin()
  const cfg = authority(issuer, data(t), [
    { id: 'app', name: '仓库', secret: random(), redirect: (await origin()) + '/cb', scopes: ['openid'] },
  ])
  cfg.directory = {
    applications: [
      {
        appId: 'app',
        version: 1,
        actions: ['read'],
        roles: [{ id: 'viewer', allow: ['read'] }],
        assignments: [{ id: 'last', subject: 'p20', role: 'viewer' }],
      },
    ],
  }
  const password = random()
  await initialize(cfg, [
    { id: 'admin', name: '管理员', password, clients: [], actions: ['iam.admin'] },
    ...Array.from({ length: 21 }, (_, i) => {
      const id = 'p' + String(21 - i).padStart(2, '0')
      return { id, name: '职员' + id, password: random(), clients: ['app'], actions: [] }
    }),
  ])
  const service = await serveIdentity(cfg)
  t.after(service.close)
  const ui = browser()
  const first = issuer + '/admin'
  const next = first + '?after=p19'
  const submit = async (url, fields) => {
    const { body } = await ui.go(url)
    return ui.go(url, { csrf: body.match(/name="csrf" value="([^"]+)"/)[1], ...fields })
  }
  assert.doesNotMatch((await ui.go(next)).body, /职员/)
  assert.equal((await submit(first, { action: 'login', account: 'admin', password })).status, 303)
  const one = await ui.go(first)
  assert.equal(one.status, 200)
  assert.equal(one.body.match(/职员/g)?.length, 19)
  assert.match(one.body, /href="\/admin\?after=p19"/)
  assert.ok(one.body.indexOf('下一页') < one.body.indexOf('职员p01'))
  assert.ok(one.body.lastIndexOf('下一页') > one.body.indexOf('职员p19'))
  assert.doesNotMatch(one.body, /职员p20|撤销 app 的角色 viewer/)
  const two = await ui.go(next)
  assert.deepEqual(two.body.match(/职员p\d+/g), ['职员p20', '职员p21'])
  assert.match(two.body, /撤销 app 的角色 viewer/)
  assert.doesNotMatch(two.body, /下一页/)
  const revoke = { subject: 'p20', client: 'app', action: 'revoke' }
  assert.equal((await submit(next, revoke)).location, next)
  assert.doesNotMatch((await ui.go(first)).body, /恢复 仓库 准入/)
  const revoked = (await ui.go(next)).body
  assert.match(revoked, /恢复 仓库 准入/)
  assert.doesNotMatch(revoked, /<select name="client"><\/select>/)
  assert.equal((await submit(next, { ...revoke, action: 'restore' })).location, next)
  assert.doesNotMatch((await ui.go(next)).body, /恢复 仓库 准入/)
  assert.equal((await submit(next, { ...revoke, action: 'restore' })).status, 409)
  for (const bad of ['?after=x&after=y', '?after=%22', '?after=', '?before=p20']) {
    assert.equal((await ui.go(first + bad)).status, 400)
  }
  assert.match((await ui.go(first + '?after=p21')).body, /返回首页/)
  assert.equal((await submit(next, { action: 'exit' })).location, first)
  assert.doesNotMatch((await ui.go(next)).body, /职员/)
})
