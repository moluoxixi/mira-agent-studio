import assert from 'node:assert/strict'
import test from 'node:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Gateway } from './gateway.ts'

test('Gateway binds each direction to its installation and refuses ambiguous origins or public files', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'mira-hono-enterprise-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'config.json')
  const load = (value: object) => {
    writeFileSync(file, JSON.stringify(value), { mode: 0o600 })
    return Gateway.load({
      tenants: [{ tenant: 'north' }, { tenant: 'south' }],
      environment: { MIRA_DB03_GATEWAY_CONFIG: file },
    })
  }
  const north = {
    tenant: 'north',
    clientId: 'user',
    gateway: 'https://domain.invalid',
    gatewayKey: 'a'.repeat(43),
    callbackKey: 'b'.repeat(43),
  }
  const south = {
    ...north,
    tenant: 'south',
    gateway: 'http://127.0.0.1:8123',
    gatewayKey: 'c'.repeat(43),
    callbackKey: 'd'.repeat(43),
  }
  for (const gateway of [
    'https://DOMAIN.invalid:443',
    'http://other.invalid',
    'http://127.1',
    'https://user:pass@other.invalid',
    'https://other.invalid/path',
    'https://other.invalid?query',
  ])
    assert.throws(() => load({ installations: [north, { ...south, gateway }] }))
  for (const item of [
    { tenant: 'north' },
    { gatewayKey: north.callbackKey },
    { callbackKey: north.gatewayKey },
  ])
    assert.throws(() => load({ installations: [north, { ...south, ...item }] }))
  const first = load(north).get('north')!
  const auth = (value: string) =>
    new Headers({ authorization: 'Basic ' + Buffer.from('user:' + value).toString('base64') })
  assert.ok(first.accepts(auth(north.callbackKey)))
  assert.equal(first.accepts(auth(north.gatewayKey)), false)
  assert.equal(first.accepts(auth(south.callbackKey)), false)
  const browser = auth(north.callbackKey)
  browser.set('Origin', 'https://domain.invalid')
  assert.equal(first.accepts(browser), false)
  chmodSync(file, 0o644)
  assert.throws(() => load(north))
})
