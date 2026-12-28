import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Gateway } from './gateway.ts'

function fixture(t: TestContext) {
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
  return { north, file, load }
}

test('Gateway binds each direction to its installation and refuses ambiguous origins or public files', (t) => {
  const { north, file, load } = fixture(t)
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

test('Gateway bounds replies, preserves upstream status and times out during a body', async (t) => {
  const { north, load } = fixture(t)
  const gateway = load(north).get('north')!
  const post = () => gateway.post('availability', {})
  const exact = '{}'.padEnd(1_048_576)
  let response = new Response(exact)
  const calls = t.mock.method(globalThis, 'fetch', async () => response)
  assert.deepEqual(await post(), {})
  for (const status of [400, 403, 404, 409, 429, 504, 201]) {
    response = new Response(null, { status })
    await assert.rejects(post, { status: status === 201 ? 503 : status })
  }
  for (const input of ['[', exact + ' ']) {
    response = new Response(input)
    await assert.rejects(post, { status: 502, code: 'UPSTREAM_INVALID' })
  }
  const timer = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => timer.signal)
  response = new Response(
    new ReadableStream({
      pull(controller) {
        timer.abort()
        controller.error(timer.signal.reason)
      },
    }),
  )
  await assert.rejects(post, { status: 504, code: 'UPSTREAM_TIMEOUT' })
  assert.equal(calls.mock.callCount(), 11)
})

const lookup = { op: 'lookup', input: { references: [{ serviceId: 'inventory', version: 1 }] } }
const networkError = (code: string) =>
  new TypeError('fetch failed', { cause: Object.assign(new Error(), { code }) })

test('Gateway rechecks a reset catalog read once after socket cleanup, within the same deadline', async (t) => {
  const { north, load } = fixture(t)
  const gateway = load(north).get('north')!
  const events = { op: 'events', input: { sourceEpoch: 'x'.repeat(43), after: 12 } }
  const calls: RequestInit[] = []
  let closed = false
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls.push(init)
    if (calls.length === 1) {
      setImmediate(() => {
        closed = true
      })
      throw networkError('ECONNRESET')
    }
    assert.ok(closed)
    return new Response('{}')
  })
  for (const body of [lookup, events]) {
    calls.length = 0
    closed = false
    assert.deepEqual(await gateway.post('onboarding', body), {})
    assert.equal(calls.length, 2)
    assert.ok(calls[0].signal)
    assert.equal(calls[0].signal, calls[1].signal)
    assert.equal(calls[0].body, JSON.stringify(body))
    assert.deepEqual(calls[0], calls[1])
  }
})

test('Gateway never replays commands, first synchronization, HTTP errors or interrupted bodies', async (t) => {
  const { north, load } = fixture(t)
  const gateway = load(north).get('north')!
  let send = async (): Promise<Response> => {
    throw networkError('ECONNRESET')
  }
  const calls = t.mock.method(globalThis, 'fetch', () => send())
  async function rejected(
    body: Record<string, unknown> | string,
    count: number,
    status = 503,
    path: 'onboarding' | 'invocations' = 'onboarding',
  ) {
    calls.mock.resetCalls()
    await assert.rejects(() => gateway.post(path, body), { status })
    assert.equal(calls.mock.callCount(), count)
  }
  await rejected(lookup, 2)
  await rejected({ op: 'events', input: { after: 0 } }, 1)
  await rejected({ op: 'events', input: { sourceEpoch: '', after: 0 } }, 1)
  await rejected({ op: 'publish' }, 1)
  await rejected(JSON.stringify(lookup), 1)
  await rejected(lookup, 1, 503, 'invocations')
  for (const code of ['ECONNREFUSED', 'UND_ERR_SOCKET']) {
    send = async () => {
      throw networkError(code)
    }
    await rejected(lookup, 1)
  }
  send = async () => new Response(null, { status: 503 })
  await rejected(lookup, 1)
  send = async () => new Response(new ReadableStream({ start: (c) => c.error(networkError('ECONNRESET')) }))
  await rejected(lookup, 1)
  const timer = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => timer.signal)
  send = async () => {
    timer.abort()
    throw networkError('ECONNRESET')
  }
  await rejected(lookup, 1, 504)
})
