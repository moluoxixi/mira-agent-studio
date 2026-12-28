import test from 'node:test'
import assert from 'node:assert/strict'
import { openAliyun } from './aliyun.ts'

const account = {
  apiUrl: 'http://127.0.0.1:12345',
  apiKey: 'mira-mock-' + 'e'.repeat(32),
  clientID: 'team-5',
  account: 'mock',
  region: 'cn-test',
  templateID: 'template-aliyun',
}
const intent = { requestId: 'app1', binding: '3'.repeat(64), timeoutSeconds: 60, deadline: 61000 }
const opts = { now: () => 1000, authorize: () => true }
const ok = (body: unknown, next?: string) =>
  Response.json(body, {
    headers: { 'x-mira-mock': 'aliyun-sandbox', ...(next && { 'x-next-token': next }) },
  })
test('SA05 · one create, read-only recovery to the last page, no ambiguous or unscoped adoption', async () => {
  const traffic: string[] = []
  let request: Record<string, unknown> = {}
  const listed = () => ({
    metadata: request.metadata,
    templateID: account.templateID,
    sandboxID: 'instance',
    clientID: 'team-5',
    endAt: new Date(61000).toISOString(),
    state: 'running',
  })
  const details = () => ({
    ...listed(),
    allowInternetAccess: false,
    network: { allowPublicTraffic: false },
    lifecycle: { onTimeout: 'kill', autoResume: false },
  })
  let fault = 'empty'
  async function send(url: string, init: RequestInit) {
    const u = new URL(url)
    traffic.push(init.method + ' ' + u.pathname)
    if (init.method === 'POST') {
      request = JSON.parse(String(init.body))
      throw Error('lost reply')
    }
    if (u.pathname === '/sandboxes/instance') {
      if (fault === 'scope') return ok({ ...details(), clientID: 'team-6' })
      if (fault === 'template') return ok({ ...details(), templateID: 'other' })
      if (fault === 'incomplete') return ok({ ...details(), lifecycle: undefined })
      if (fault === 'public') return ok({ ...details(), network: { allowPublicTraffic: true } })
      if (fault === 'unknown-network') return ok({ ...details(), network: undefined })
      if (fault === 'outbound') return ok({ ...details(), allowInternetAccess: true })
      if (fault === 'resume') return ok({ ...details(), lifecycle: { onTimeout: 'kill', autoResume: true } })
      if (fault === 'drift') return ok({ ...details(), endAt: new Date(60000).toISOString() })
      return ok(details())
    }
    if (fault === 'replaced') {
      const other = { ...details(), sandboxID: 'other' }
      return ok(u.pathname === '/sandboxes/other' ? other : [other])
    }
    if (fault === 'empty') return ok([])
    if (fault === 'list-conflict') return ok([{ ...listed(), allowInternetAccess: true }])
    if (!u.searchParams.has('nextToken')) return ok([listed()], 'more')
    if (fault === 'broken') throw Error('incomplete')
    if (fault === 'error') return new Response(null, { status: 503 })
    if (fault === 'cycle') return ok([], 'more')
    if (fault === 'endless') return ok([], String(traffic.length))
    if (fault === 'duplicate') return ok([{ ...details(), sandboxID: 'second' }])
    return ok([])
  }
  const adapter = openAliyun(account, intent, { ...opts, send })
  assert.equal(await adapter.create(), undefined)
  assert.equal(request.timeout, 60)
  assert.equal(request.autoPause, false)
  assert.deepEqual(request.autoResume, { enabled: false })
  assert.equal(request.allow_internet_access, false)
  assert.deepEqual(request.network, { allowPublicTraffic: false })
  fault = ''
  assert.deepEqual(await adapter.create(), { id: 'instance', expiresAt: 61000 })
  const recovered = openAliyun(account, intent, { ...opts, send })
  assert.deepEqual(await recovered.reconcile(), { id: 'instance', expiresAt: 61000 })
  assert.equal(traffic.filter((v) => v.startsWith('POST')).length, 1)
  for (fault of [
    'duplicate',
    'broken',
    'cycle',
    'scope',
    'template',
    'incomplete',
    'public',
    'unknown-network',
    'outbound',
    'resume',
    'list-conflict',
    'drift',
    'empty',
    'error',
    'replaced',
  ])
    assert.equal(await recovered.reconcile(), undefined, fault)
  fault = 'endless'
  const start = traffic.length
  assert.equal(await recovered.reconcile(), undefined)
  assert.equal(traffic.length - start, 100)
  fault = ''
  assert.deepEqual(await recovered.reconcile(), { id: 'instance', expiresAt: 61000 })
  assert.ok(traffic.slice(1).every((v) => v.startsWith('GET ')))
  for (const apiUrl of ['https://example.invalid', 'http://localhost:2222', 'http://127.0.0.1:1234/path'])
    assert.throws(() => openAliyun({ ...account, apiUrl }, intent, opts))
})

test('SA05/08 · dynamic mount metadata is generated only from complete trusted mappings', async () => {
  const { agenticMetadata } = await import('./aliyun.ts')
  const point = { serverAddr: 'ap-1.nas.invalid:/workspace', mountDir: '/mnt/mira' }
  const storage = { userID: 65532, groupID: 65532, mountPoints: [point] }
  const vpc = { vpcId: 'vpc-a', securityGroupId: 'sg-5', vSwitchIds: ['vsw-4'] }
  const config = { storage, vpc, role: 'acs:ram::1234567890123456:role/agent' }
  assert.deepEqual(agenticMetadata(config), {
    'fc.sandbox.storage.agenticfs': JSON.stringify(storage),
    'fc.sandbox.network.vpc': JSON.stringify(vpc),
    'fc.sandbox.auth.role': config.role,
  })
  for (const bad of [
    { storage: '{}' },
    { storage: {} },
    { storage: { ...storage, readOnly: true } },
    { storage: { ...storage, enableTLS: true } },
    { storage: { ...storage, userID: -1 } },
    { storage: { userId: 1, groupID: 1, mountPoints: [point] } },
    { storage: { ...storage, mountPoints: Array(6).fill(point) } },
    { role: '' },
    { vpc: { ...vpc, vSwitchIds: [] } },
    { vpc: { ...vpc, vpcId: '' } },
  ])
    assert.throws(() => agenticMetadata({ ...config, ...bad }))
  const address = point.serverAddr.padEnd(128, 'a')
  const mapped = (serverAddr: string, mountDir = '/mnt/mira') => ({
    ...config,
    storage: { ...storage, mountPoints: [{ serverAddr, mountDir }] },
  })
  assert.doesNotThrow(() => agenticMetadata(mapped(address)))
  for (const s of [
    address + 'b',
    'ap.invalid:/../other',
    'ap.invalid:/a//b',
    'ap.invalid:/.other',
    'ap.invalid:/a%2Fb',
  ])
    assert.throws(() => agenticMetadata(mapped(s)))
  for (const dir of [
    '/dev/shm/mira',
    '/mnt/mira/..',
    '/mnt/.secret',
    '/mnt/mira/',
    '/mnt/'.padEnd(128, 'a'),
    '/mnt/'.padEnd(129, 'a'),
  ])
    assert.throws(() => agenticMetadata(mapped(address, dir)))
})
