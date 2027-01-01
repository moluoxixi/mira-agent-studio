import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Database, Failure, hash, type Json } from '../core/public.ts'
import { Issuer } from './issuer.ts'
import { Access, openJournal } from './public.ts'
import { AccessStore } from './store.generated.ts'

async function withIssuer(t: TestContext, profile: 'B' | 'C') {
  const dir = mkdtempSync(join(tmpdir(), 'mira-hono-issuer-'))
  let writer: Database | undefined
  const actions: { grant: Json; beforeReply?: () => void } = { grant: {} }
  const iam = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    let result
    if (request.url === '/iam/v1/access/resolve') {
      const body = JSON.parse(Buffer.concat(chunks).toString())
      assert.equal(body.sid, 'same-device')
      assert.equal(body.subject, 'account')
      actions.beforeReply?.()
      result = actions.grant
    } else if (request.url === '/iam/v1/logout') result = { ended: 'application_device' }
    else
      result = {
        issuer: host,
        code_challenge_methods_supported: ['S256'],
        authorization_endpoint: host + '/auth',
        token_endpoint: host + '/token',
        userinfo_endpoint: host + '/info',
        jwks_uri: host + '/keys',
        end_session_endpoint: 'https://elsewhere.invalid/session/end',
      }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(result))
  })
  t.after(async () => {
    try {
      await new Promise<void>((resolve) => iam.close(() => resolve()))
      writer?.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  iam.listen(0, '127.0.0.1')
  await once(iam, 'listening')
  const address = iam.address()
  assert.ok(address && typeof address === 'object')
  const host = 'http://127.0.0.1:' + address.port
  const env = {
    MIRA_PLATFORM_CONFIG: join(dir, 'profile.json'),
    MIRA_PLATFORM_DB: join(dir, 'control.sqlite'),
    MIRA_PLATFORM_ROOT: fileURLToPath(new URL('../../../../../', import.meta.url)),
    DATA: 'a'.repeat(64),
    LOCAL: 'b'.repeat(64),
  }
  writeFileSync(
    env.MIRA_PLATFORM_CONFIG,
    JSON.stringify({
      schemaVersion: 'DB03',
      dialect: 'sqlite',
      installationId: 'test',
      keyEnv: 'DATA',
      capabilities: ['access'],
      rehearsal: true,
      tenants: [
        {
          tenant: 'north',
          oidc: {
            issuer: host,
            origin: host,
            client: 'workspace',
            secretEnv: 'LOCAL',
            profile,
            roleMap: { staff: ['app.enter', 'spaces.list', 'spaces.members'] },
          },
          members: [{ actor: 'person', subject: 'account', permissions: ['spaces.list', 'spaces.members'] }],
        },
      ],
    }),
  )
  const db = (writer = Database.open(openJournal, env))
  const access = new Access(db)
  const issuer = new Issuer(db.config, db.config.tenants[0])
  const now = Math.floor(Date.now() / 1000)
  actions.grant = {
    subject: 'account',
    appId: 'workspace',
    tenant: 'north',
    issuer: host,
    profile,
    issuedAt: now,
    expiresAt: now + 60,
    revision: 7,
    admitted: true,
    active: true,
    roles: ['unknown', 'staff'],
    allow: ['app.enter', 'spaces.list', 'spaces.members'],
    deny: ['spaces.members'],
  }
  return { db, access, issuer, actions, now }
}

test('T01 · role mapping denies unknown, stale, incomplete and misdirected grants', async (t) => {
  const { issuer, actions, now } = await withIssuer(t, 'B')
  const accepted = actions.grant
  const resolve = () => issuer.rights('account', 'same-device', 7)
  assert.equal((await resolve()).grants, 'spaces.list')
  for (const changes of [
    { roles: ['unknown'] },
    { complete: false },
    { parts: 2 },
    { next: 'more' },
    { expiresAt: now },
    { appId: 'other' },
    { issuer: 'https://elsewhere.invalid' },
    { revision: 6 },
  ]) {
    actions.grant = { ...accepted, ...changes }
    await assert.rejects(resolve(), (e) => e instanceof Failure && e.status === 403)
  }
  assert.equal(await issuer.logout('account', 'same-device'), undefined)
})

test('T01 · a queued operation refreshes only its own live session and never revives a logout', async (t) => {
  const { db, access, actions } = await withIssuer(t, 'C')
  const actor = db.transaction(() => {
    const id = Database.id()
    const binding = new AccessStore(db).identityBinding({ tenantId: 'north' })!
    const epoch = new AccessStore(db).accessCurrent({ tenantId: 'north', memberId: 'person' })!.identity_epoch
    const ref = access.store('north', 'oidc.sid', { sid: 'same-device' })
    new AccessStore(db).identityLogin({
      tenantId: 'north',
      memberId: 'person',
      sessionId: id,
      bindingId: binding.binding_id,
      identityEpoch: epoch,
      tokenHash: hash('test'),
      sidHash: hash('same-device'),
      expiresMs: Date.now() + 60000,
      sidRef: ref,
      granted: 'spaces.members',
      rightsUntil: 1,
      rightsRev: 1,
    })
    return { tenant: 'north', actor: 'person', space: null, sessionId: id, identityEpoch: epoch, node: false }
  })
  const current = () => db.transaction(() => [...access.permissions(actor)])
  assert.throws(current, Failure)
  await access.refreshPrincipal(actor)
  assert.deepEqual(current(), ['spaces.list'])
  const position = () => db.transaction(() => db.checkpoint().recovery_point)
  const refreshed = position()
  await access.refreshPrincipal(actor)
  assert.equal(position(), refreshed)
  actions.grant.expiresAt = Number(actions.grant.expiresAt) + 1
  await access.refreshPrincipal(actor)
  assert.equal(position(), refreshed + 1)
  await assert.rejects(access.refreshPrincipal({ ...actor, sessionId: 'another-session' }), Failure)
  actions.beforeReply = () =>
    db.deny(() =>
      new AccessStore(db).identityLogout({
        revokedMs: Date.now(),
        tenantId: 'north',
        tokenHash: hash('test'),
      }),
    )
  await assert.rejects(access.refreshPrincipal(actor), Failure)
  actions.beforeReply = undefined
  await assert.rejects(access.refreshPrincipal(actor), Failure)
  assert.throws(current, Failure)
})
