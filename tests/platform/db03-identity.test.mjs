import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { initialize, serveIdentity } from '../../services/identity/src/main.ts'
import { authority, browser, data, eventually, origin, random } from '../authorization/support.mjs'
import { db03Fixture } from './db03-fixture.mjs'

test('T01 EA13 | tenant-bound subjects, explicit switching, per-device logout and provider outage', async (t) => {
  const f = await db03Fixture(t)
  const base = await origin()
  f.env.MIRA_PLATFORM_PORT = new URL(base).port
  const providers = new Map()
  for (const company of f.config.tenants) {
    const { tenant } = company
    const subject = tenant + '-person'
    const issuer = await origin()
    const secret = random(),
      password = random()
    const secretEnv = 'IAM_' + tenant.toUpperCase()
    f.env[secretEnv] = secret
    const switches = ['tenant.switch.north', 'tenant.switch.south', 'tenant.switch.other']
    const actions = ['app.enter', 'spaces.list', 'spaces.members', ...(tenant === 'north' ? switches : [])]
    company.members.find((member) => member.actor === 'reader').permissions.push(...switches)
    const config = authority(issuer, data(t), [
      {
        id: 'workspace',
        name: 'Mira',
        secret,
        redirect: base + '/api/oidc/callback',
        scopes: ['openid'],
        logout: base + '/api/backchannel/logout',
        actionCatalog: actions,
      },
    ])
    config.tenant = tenant
    config.directory = {
      applications: [
        {
          appId: 'workspace',
          version: 1,
          actions,
          roles: [
            { id: 'reader', allow: actions },
            { id: 'restricted', deny: ['spaces.members'] },
          ],
          assignments: [
            { id: 'allow', subject, role: 'reader' },
            { id: 'restrict', subject, role: 'restricted' },
          ],
        },
      ],
    }
    await initialize(config, [
      { id: subject, name: '同名职员', password, clients: ['workspace'], actions: [] },
      { id: 'owner', name: 'owner', password: random(), clients: [], actions: ['iam.admin'] },
    ])
    const service = await serveIdentity(config)
    const provider = { subject, password, service }
    providers.set(tenant, provider)
    t.after(async () => {
      if (provider.service) await provider.service.close()
    })
    company.oidc = { issuer, origin: base, client: 'workspace', secretEnv, profile: 'C' }
    company.members.find((member) => member.actor === 'reader').subject = subject
  }
  await f.start()
  const options = (body, headers = {}) => browser().go(base + '/api/oidc', body, headers, true)
  const session = (origin) => browser().go(base + '/api/v1/session', {}, { origin }, true)
  const anonymous = await session(base)
  assert.equal(anonymous.status, 401)
  assert.deepEqual(anonymous.data, { code: 'UNAUTHENTICATED' })
  assert.equal(anonymous.headers.get('x-mira-requires-tenant'), 'true')
  assert.equal(anonymous.headers.get('cache-control'), 'no-store')
  for (const origin of [null, 'https://invalid.example']) {
    const denied = await session(origin)
    assert.equal(denied.status, 401)
    assert.equal(denied.headers.has('x-mira-requires-tenant'), false)
  }
  const changed = await options({ requiresTenant: false })
  assert.equal(changed.status, 409)
  assert.equal(changed.data.code, 'LOGIN_SCOPE_CHANGED')
  assert.equal(
    (await options({ requiresTenant: true, tenant: 'north' }, { origin: 'https://invalid.example' })).status,
    403,
  )
  assert.deepEqual((await options({ discover: true })).data, { requiresTenant: true })
  assert.equal((await options({ discover: true, tenant: 'north' })).status, 400)
  assert.equal((await options({ discover: true }, { origin: 'https://invalid.example' })).status, 403)
  const noSession = await options({ switch: true, tenant: 'south' })
  assert.equal(noSession.status, 401)
  assert.equal(noSession.headers.has('x-mira-requires-tenant'), false)
  const signIn = async (tenant) => {
    const client = browser()
    const provider = providers.get(tenant)
    const post = (path, body = {}, headers = {}) => client.go(base + '/api/' + path, body, headers, true)
    const auth = await post('oidc', { tenant, requiresTenant: true })
    assert.equal(auth.status, 200)
    const callback = await client.login(auth.data.url, provider.subject, provider.password)
    assert.equal((await client.go(callback.href)).status, 303)
    const session = await post('v1/session')
    assert.equal(session.status, 200)
    assert.equal(session.headers.has('x-mira-requires-tenant'), false)
    assert.equal(session.data.tenant, tenant)
    assert.equal(session.data.actor, 'reader')
    assert.deepEqual(
      session.data.permissions,
      tenant === 'north' ? ['spaces.list', 'tenant.switch.south'] : ['spaces.list'],
    )
    assert.equal((await post('v1/spaces/members', { spaceId: 'sales' })).status, 403)
    return Object.assign(post, { client })
  }
  const first = await signIn('north')
  const other = await signIn('south')
  const sameAccount = await signIn('north')
  const changing = await signIn('north')
  assert.equal((await other('oidc', { tenant: 'north', switch: true })).status, 403)
  assert.equal((await changing('oidc', { tenant: 'north', switch: true })).status, 403)
  assert.equal((await changing('v1/session')).status, 200)
  const nextCompany = await changing('oidc', { tenant: 'south', switch: true })
  assert.equal(nextCompany.status, 200)
  assert.equal((await changing('v1/session')).status, 401)
  const southern = providers.get('south')
  const verified = await changing.client.login(nextCompany.data.url, southern.subject, southern.password)
  assert.equal((await changing.client.go(verified.href)).status, 303)
  const switched = (await changing('v1/session')).data
  assert.equal(switched.tenant, 'south')
  assert.deepEqual(switched.permissions, ['spaces.list'])
  assert.equal(
    (
      await changing(
        'v1/session',
        {},
        {
          'X-Mira-Tenant': 'north',
          'X-Mira-User': 'reader',
          'X-Mira-Identity-Epoch': '1',
        },
      )
    ).status,
    401,
  )
  assert.equal(
    (
      await first(
        'v1/session',
        {},
        {
          'X-Mira-Tenant': 'south',
          'X-Mira-User': 'reader',
          'X-Mira-Identity-Epoch': '1',
        },
      )
    ).status,
    401,
  )
  assert.equal(
    (await first('logout', { enterprise: true }, { origin: 'https://invalid.example' })).status,
    403,
  )
  assert.equal((await first('v1/session')).status, 200)
  const ended = await first('logout', { enterprise: true })
  const issuer = f.config.tenants[0].oidc.issuer
  assert.deepEqual(ended.data, {
    local: true,
    enterprise: true,
    scope: 'application_device',
    endSessionUrl: issuer + '/session/end',
  })
  assert.equal((await first('v1/session')).status, 401)
  // The issuer must make a separate, explicit choice possible. Revoking this
  // workspace device alone doesn't end the browser's other SSO applications.
  const confirmation = await first.client.go(ended.data.endSessionUrl)
  assert.equal(confirmation.status, 200)
  const action = confirmation.body.match(/id="op.logoutForm" method="post" action="([^"]+)"/)?.[1]
  const xsrf = confirmation.body.match(/name="xsrf" value="([^"]+)"/)?.[1]
  assert.equal(new URL(action).origin, issuer)
  assert.ok(xsrf)
  const finish = await first.client.go(action, { xsrf, logout: 'yes' })
  assert.ok([302, 303].includes(finish.status))
  const next = await first('oidc', { tenant: 'north' })
  let page = await first.client.go(next.data.url)
  for (let i = 0; i < 5 && page.location; i++) page = await first.client.go(page.location)
  assert.equal(page.status, 200)
  assert.match(page.body, /name="password"/)
  assert.equal((await sameAccount('v1/session')).status, 200)
  assert.equal((await other('v1/session')).status, 200)
  await providers.get('north').service.close()
  providers.get('north').service = null
  assert.equal((await sameAccount('v1/session')).status, 503)
  assert.equal((await sameAccount('logout', { enterprise: true })).status, 503)
  assert.equal(sameAccount.client.cookies.get(base).has('mira_db03'), false)
  assert.equal((await sameAccount('v1/session')).status, 401)
  assert.equal((await other('v1/session')).status, 200)
})

async function workspace(t, events = false) {
  const f = await db03Fixture(t)
  const issuer = await origin()
  const base = await origin()
  const secret = random()
  const password = random()
  const owner = random()
  const config = authority(issuer, data(t), [
    {
      id: 'workspace',
      name: 'Mira',
      secret,
      redirect: base + '/api/oidc/callback',
      scopes: ['openid'],
      logout: base + '/api/backchannel/logout',
    },
  ])
  config.tenant = 'north'
  if (events) {
    f.env.EVENT_KEY = random()
    config.events = [
      {
        client: 'workspace',
        target: base + '/api/enterprise/events',
        authorityEpoch: 7,
        key: f.env.EVENT_KEY,
      },
    ]
    f.config.tenants[0].identityEvents = {
      source: issuer,
      audience: 'workspace',
      epoch: 7,
      keyEnv: 'EVENT_KEY',
    }
  }
  await initialize(config, [
    { id: 'reader', name: 'reader', password, clients: ['workspace'], actions: ['app.enter', 'spaces.list'] },
    { id: 'owner', name: 'owner', password: owner, clients: [], actions: ['iam.admin'] },
    { id: 'other', name: 'other', password: random(), clients: [], actions: [] },
  ])
  if (events) {
    const withChanges = (patch) => serveIdentity({ ...config, events: [{ ...config.events[0], ...patch }] })
    for (const patch of [{ all: true }, { key: secret }, { target: issuer + '/api/enterprise/events' }])
      await assert.rejects(withChanges(patch), { name: 'ZodError' })
    for (const authorityEpoch of [6, undefined])
      await assert.rejects(withChanges({ authorityEpoch }), /registration_mismatch/)
  }
  const service = await serveIdentity(config)
  t.after(service.close)
  f.env.MIRA_PLATFORM_PORT = new URL(base).port
  f.env.CLIENT_KEY = secret
  f.config.tenants[0].oidc = {
    issuer,
    origin: base,
    client: 'workspace',
    secretEnv: 'CLIENT_KEY',
    profile: 'C',
    epoch: events ? 7 : 1,
  }
  await f.start()
  return { f, base, issuer, owner, password }
}

test('T01 | real authorization code, browser binding, one callback, current access and local logout', async (t) => {
  const { base, password } = await workspace(t)
  const client = browser()
  const start = (path, body = {}) => client.go(base + '/api/' + path, body, {}, true)
  assert.equal((await start('oidc', { tenant: 'north', returnTo: '//other' })).status, 400)
  assert.deepEqual((await start('oidc', { discover: true })).data, { requiresTenant: false })
  const unauthenticated = await start('v1/session')
  assert.equal(unauthenticated.headers.get('x-mira-requires-tenant'), 'false')
  const stale = await start('oidc', { tenant: 'north', requiresTenant: true })
  assert.equal(stale.status, 409)
  assert.equal(stale.data.code, 'LOGIN_SCOPE_CHANGED')
  assert.equal((await start('oidc', { requiresTenant: 'false' })).status, 400)
  const attempt = await start('oidc', { requiresTenant: false })
  const rejected = await client.login(attempt.data.url, 'reader', password, true)
  assert.equal(rejected.searchParams.get('error'), 'access_denied')
  const html = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }
  const denied = await client.go(rejected.href, undefined, html)
  assert.equal(denied.status, 303)
  assert.equal(denied.location, base + '/#login-denied')
  assert.equal((await client.go(rejected.href, undefined, html)).location, base + '/#login-failed')
  assert.equal((await client.go(rejected.href)).status, 403)
  assert.equal((await start('v1/session')).status, 401)
  const begin = await start('oidc', { tenant: 'north', returnTo: 'home' })
  assert.equal(begin.status, 200)
  const authorization = new URL(begin.data.url)
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
  const callback = await client.login(authorization.href, 'reader', password)
  assert.equal((await browser().go(callback.href)).status, 403)
  const results = await Promise.all([client.go(callback.href), client.go(callback.href)])
  assert.deepEqual(results.map((r) => r.status).sort(), [303, 403])
  assert.equal(results.find((r) => r.status === 303).location, base + '/#home')
  const session = await start('v1/session')
  assert.equal(session.status, 200)
  assert.equal(session.data.actor, 'reader')
  assert.deepEqual(session.data.permissions, ['spaces.list'])
  assert.equal((await start('v1/spaces/members', { spaceId: 'sales' })).status, 403)
  assert.equal((await start('logout')).status, 200)
  assert.equal((await start('v1/session')).status, 401)
})

test('T49/T01 | issuer pushes I5 directly, retries a lost acknowledgement and cannot restore old memberships', async (t) => {
  const { f, base, issuer, owner, password } = await workspace(t, true)
  const admin = browser()
  const change = async (form) => {
    const url = issuer + '/admin'
    const csrf = (await admin.go(url)).body.match(/name="csrf" value="([^"]+)"/)[1]
    assert.equal((await admin.go(url, { csrf, ...form })).status, 303)
  }
  const login = async () => {
    const client = browser()
    const begin = await client.go(base + '/api/oidc', { tenant: 'north' }, {}, true)
    const callback = await client.login(begin.data.url, 'reader', password)
    assert.equal((await client.go(callback.href)).status, 303)
    return () => client.go(base + '/api/v1/session', {}, {}, true)
  }
  const before = await login()
  assert.equal((await before()).data.space, 'sales')
  await change({ action: 'login', account: 'owner', password: owner })
  const sent = []
  let restarted
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const response = await original(url, init)
    if (url === base + '/api/enterprise/events') {
      sent.push({ status: response.status, body: init.body, nonce: init.headers['X-Mira-Nonce'] })
      if (sent.length === 1) {
        await response.body.cancel()
        restarted = f.start()
        await restarted
        throw Error('lost I5 acknowledgement')
      }
      if (sent.length === 2) {
        const ack = await response.json()
        return Response.json({ ...ack, revision: ack.revision + 1 })
      }
    }
    return response
  })
  await change({ action: 'disable', subject: 'other' })
  await change({ action: 'revoke', subject: 'reader', client: 'workspace' })
  await eventually(() => !!restarted)
  assert.equal(await restarted, base)
  await eventually(() => sent.length >= 3)
  assert.deepEqual(
    sent.map((row) => row.status),
    [200, 200, 200],
  )
  assert.equal(sent[0].body, sent[1].body)
  assert.equal(sent[1].body, sent[2].body)
  assert.equal(new Set(sent.map((row) => row.nonce)).size, 3)
  assert.equal((await before()).status, 401)
  await f.reject(403, 'FORBIDDEN', '/api/v1/session', {}, 'reader')
  assert.equal((await f.ok('/api/v1/session', {}, 'southReader')).space, 'sales')
  await change({ action: 'logout', subject: 'reader' })
  await change({ action: 'restore', subject: 'reader', client: 'workspace' })
  await eventually(() => sent.length >= 4)
  assert.equal(sent[3].status, 200)
  assert.equal((await before()).status, 401)
  const restored = await login()
  assert.equal((await restored()).data.space, 'sales')
  await change({ action: 'disable', subject: 'reader' })
  await eventually(() => sent.length >= 5)
  assert.equal(sent[4].status, 200)
  assert.equal((await restored()).status, 401)
  await f.reject(403, 'FORBIDDEN', '/api/v1/session', {}, 'reader')
  const audit = await f.ok('/api/v1/audit/list')
  assert.equal(audit.items.filter((row) => row.action === 'identity.application').length, 2)
  assert.equal(audit.items.filter((row) => row.action === 'identity.identity').length, 1)
  await change({ action: 'enable', subject: 'reader' })
  await eventually(() => sent.length >= 6)
  assert.equal(sent[5].status, 200)
  assert.equal((await restored()).status, 401)
  const after = await login()
  assert.equal((await after()).data.space, null)
  await f.reject(403, 'FORBIDDEN', '/api/v1/session', {}, 'reader', 'sales')
})

test('T01/T32 | I5 proof, deny before acknowledgement, gap freeze, no recovery of roles', async (t) => {
  const f = await db03Fixture(t)
  f.env.EVENT_KEY = random()
  f.config.tenants[0].identityEvents = {
    source: 'unbound',
    audience: 'workspace',
    keyEnv: 'EVENT_KEY',
    epoch: 1,
  }
  await f.start()
  const path = '/api/enterprise/events'
  const event = {
    contractVersion: 'iam/2',
    eventId: 'disable-1',
    requestId: 'i5-1',
    idempotencyKey: 'disable-1',
    sequence: 1,
    revision: 7,
    subject: { issuer: 'unbound', id: 'reader' },
    type: 'disable',
    scope: 'identity',
    authorityEpoch: 1,
    tenantId: 'north',
    appId: 'workspace',
    occurredAt: new Date().toISOString(),
    payload: {},
    payloadHash: createHash('sha256').update('{}').digest('hex'),
  }
  const { delivery } = await import('./db03-events.mjs')
  assert.equal((await delivery(f, path, event, { key: random() })).status, 403)
  assert.equal((await delivery(f, path, { ...event, appId: 'wrong' })).status, 403)
  assert.equal((await f.ok('/api/v1/session', {}, 'reader')).space, 'sales')
  assert.equal((await delivery(f, path, event)).status, 200)
  assert.equal((await delivery(f, path, event)).status, 200)
  assert.equal((await delivery(f, path, { ...event, revision: 8 })).status, 409)
  await f.reject(403, 'FORBIDDEN', '/api/v1/session', {}, 'reader')
  const recover = {
    ...event,
    eventId: 'recover-3',
    idempotencyKey: 'recover-3',
    sequence: 3,
    revision: 9,
    type: 'recover',
  }
  assert.equal((await delivery(f, path, recover)).status, 409)
  await f.reject(403, 'FORBIDDEN', '/api/v1/session')
  const gap = { ...event, eventId: 'disable-2', idempotencyKey: 'disable-2', sequence: 2, revision: 8 }
  assert.equal((await delivery(f, path, gap)).status, 200)
  assert.equal((await delivery(f, path, recover)).status, 200)
  assert.equal((await f.ok('/api/v1/session', {}, 'reader')).space, null)
  await f.stop()
  await f.start()
  await f.reject(403, 'FORBIDDEN', '/api/v1/session', {}, 'reader', 'sales')
  const change = async (sequence, revision, scope, type) => {
    const id = 'change-' + sequence
    const result = await delivery(f, path, {
      ...event,
      type,
      scope,
      revision,
      sequence,
      eventId: id,
      idempotencyKey: id,
    })
    assert.equal(result.status, 200)
  }
  await change(4, 10, 'application', 'disable')
  await change(5, 10, 'identity', 'disable')
  await change(6, 11, 'identity', 'recover')
  await f.reject(403, 'FORBIDDEN', '/api/v1/session', {}, 'reader')
  await change(7, 11, 'application', 'recover')
  assert.equal((await f.ok('/api/v1/session', {}, 'reader')).space, null)
})

test('T32 | revocation survives witness outage, grants require independent preservation and backup', async (t) => {
  const f = await db03Fixture(t)
  const { renameSync } = await import('node:fs')
  const { DatabaseSync } = await import('node:sqlite')
  const { delivery } = await import('./db03-events.mjs')
  f.env.EVENT_KEY = random()
  f.config.tenants[0].identityEvents = {
    source: 'unbound',
    audience: 'workspace',
    keyEnv: 'EVENT_KEY',
    epoch: 1,
  }
  await f.start()
  const path = '/api/enterprise/events'
  const event = {
    contractVersion: 'iam/2',
    eventId: 'disable',
    requestId: 'i5',
    idempotencyKey: 'disable',
    sequence: 1,
    revision: 1,
    subject: { issuer: 'unbound', id: 'reader' },
    type: 'disable',
    scope: 'identity',
    authorityEpoch: 1,
    tenantId: 'north',
    appId: 'workspace',
    occurredAt: new Date().toISOString(),
    payload: {},
    payloadHash: createHash('sha256').update('{}').digest('hex'),
  }
  const witness = f.database + '.witness'
  renameSync(witness, witness + '.off')
  assert.equal((await delivery(f, path, event)).status, 503)
  assert.equal(
    f.sql((db) =>
      db.prepare("SELECT active FROM m_member WHERE tenant_id='north' AND member_id='reader'").get(),
    ).active,
    0,
  )
  renameSync(witness + '.off', witness)
  await f.stop()
  await f.start()
  assert.equal((await delivery(f, path, event)).status, 200)
  assert.equal(
    f.sql((db) =>
      db.prepare("SELECT COUNT(*) AS n FROM m_audit_event WHERE action='identity.identity'").get(),
    ).n,
    1,
  )
  const recovery = {
    ...event,
    sequence: 2,
    revision: 2,
    eventId: 'recover',
    idempotencyKey: 'recover',
    type: 'recover',
  }
  for (const kind of ['preservation', 'backup']) {
    const db = new DatabaseSync(witness)
    try {
      const row = db.prepare('SELECT * FROM m_witness_guard WHERE kind=?').get(kind)
      db.prepare('UPDATE m_witness_guard SET valid_until=0 WHERE kind=?').run(kind)
      assert.equal((await delivery(f, path, recovery)).status, 503)
      await f.reject(503, 'CAPABILITY_UNAVAILABLE', '/api/v1/spaces/create', {
        requestId: 'blocked',
        owner: 'admin',
        name: '未开放',
      })
      db.prepare('UPDATE m_witness_guard SET valid_until=? WHERE kind=?').run(row.valid_until, kind)
    } finally {
      db.close()
    }
  }
  assert.equal((await delivery(f, path, recovery)).status, 200)
  const proof = new DatabaseSync(witness)
  try {
    const row = proof.prepare('SELECT * FROM m_witness_entry ORDER BY position LIMIT 1').get()
    assert.ok(proof.prepare('SELECT MAX(position) AS tip FROM m_witness_entry').get().tip > row.position)
    const insert = proof.prepare(
      'INSERT INTO m_witness_entry(installation_id,position,chain_hash) VALUES(?,?,?)',
    )
    insert.run('other-installation', row.position, row.chain_hash)
    await f.ok('/api/v1/session')
    proof
      .prepare('DELETE FROM m_witness_entry WHERE installation_id=? AND position=?')
      .run(row.installation_id, row.position)
    await f.reject(503, 'CAPABILITY_UNAVAILABLE', '/api/v1/session', {})
    insert.run(row.installation_id, row.position, row.chain_hash)
    await f.ok('/api/v1/session')
  } finally {
    proof.close()
  }
})
