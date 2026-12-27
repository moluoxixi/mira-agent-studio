import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fixture, user } from '../platform/fixture.mjs'
import { approve, stack } from './stack.mjs'
import { origin, browser, random } from './support.mjs'

// The independent Java process can still be committing a delivery or logout
// when the test reads its evidence. Wait only for that writer, never re-send.
export function authorizationProbe(t, f) {
  const db = new DatabaseSync(f.database + '.authorization', { readOnly: true })
  t.after(() => db.close())
  db.exec('PRAGMA busy_timeout=5000')
  return db
}

export async function workspace(t, backend, options = {}) {
  const base = await origin(),
    secret = random(),
    gatewayKey = random(),
    callbackKey = random()
  const f = await fixture(t, backend)
  const s = await stack(t, {
    events: true,
    ...options,
    clients: [
      {
        id: 'workbench',
        name: 'Mira 工作台',
        secret,
        redirect: base + '/api/oidc/callback',
        logout: base + '/api/backchannel/logout',
        scopes: ['openid'],
        actionCatalog: [
          'stock.read',
          'stock.receipt',
          'stock.submit',
          'stock.cancel',
          'platform.approve',
          'platform.read',
          'platform.edit',
          'platform.run',
          'gateway.admin',
        ],
      },
    ],
    logins: ['workbench', ...(options.logins ?? [])],
    installations: [
      {
        id: 'workbench',
        origin: base,
        notify: true,
        secret: gatewayKey,
        callbackSecret: callbackKey,
        admins: ['operator', 'reviewer'],
        actions: ['stock.read', 'stock.receipt', 'stock.submit', 'stock.cancel'],
      },
    ],
    actions: ['platform.read', 'platform.edit', 'platform.run'],
  })
  const cfg = {
    origin: base,
    issuer: s.issuer,
    clientId: 'workbench',
    secret,
    tenant: 'org',
    team: 'sales',
    teamName: '门店运营',
    revision: 1,
    gateway: s.g,
    gatewayKey,
    callbackKey,
    subjects: [{ sub: 'operator', actor: 'operator' }],
  }
  await options.setup?.(f, cfg)
  f.env.MIRA_AUTHORIZATION_CONFIG = join(f.dir, 'oidc.json')
  f.env.MIRA_PLATFORM_PORT = new URL(base).port
  writeFileSync(f.env.MIRA_AUTHORIZATION_CONFIG, JSON.stringify(cfg), { mode: 0o600 })
  f.config.actors.push(user('org', 'ADMIN'))
  assert.equal(await f.start(), base)
  const b = browser()
  const post = (path, body = {}, extra = {}) => b.go(base + '/api/' + path, body, extra, true)
  const login = async () => {
    const r = await post('oidc')
    assert.equal(r.status, 200)
    const cb = await b.login(r.data.url, 'operator', s.pw)
    assert.equal(cb.pathname, '/api/oidc/callback')
    return cb.href
  }
  return { s, f, b, base, post, login, cfg }
}

export async function reviewWorkspace(t, backend, { push = false } = {}) {
  const password = random()
  const context = await workspace(t, backend, {
    push,
    subjects: [{ sub: 'reviewer', actor: 'reviewer' }],
    accounts: [
      { id: 'reviewer', name: '接入复核员', password, clients: ['workbench'], actions: ['gateway.admin'] },
    ],
    setup(f, c) {
      c.subjects.push({ actor: 'reviewer', sub: 'reviewer' })
      f.config.actors.push(user('org', 'REVIEWER', 'reviewer'))
    },
  })
  const { b, base, post, login } = context
  await b.go(await login())
  const author = (x) => post('gateway-admin', x)
  const r = browser()
  const reviewer = (x) => r.go(base + '/api/gateway-admin', x, {}, true)
  const oidc = await r.go(base + '/api/oidc', {}, {}, true)
  const cb = await r.login(oidc.data.url, 'reviewer', password)
  assert.equal((await r.go(cb.href)).status, 303)
  return { ...context, author, reviewer }
}
