import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildManifest, webOutput, hash } from '../../scripts/fingerprint.ts'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { onboard, form, publishInput, proposal, onboarding } from '../authorization/onboarding.mjs'
import { random } from '../authorization/support.mjs'
import { root } from './fixture.mjs'

function builds() {
  const digest = (path) =>
    createHash('sha256')
      .update(JSON.stringify(buildManifest(path)))
      .digest('hex')
  return {
    java: hash(process.env.MIRA_TEST_JAVA_JAR || join(root, 'apps/api-java/target/mira-api-java.jar')),
    hono: digest(join(root, 'apps/api-hono/dist')),
    web: digest(webOutput()),
    gateway: digest(join(root, 'services/gateway/src')),
  }
}
test('T57 AI08 固定构建新增门店查询，断发布响应按原号恢复，控制面离线仍能独立读', async (t) => {
  const baseline = builds()
  const { f, s, ok, calls, external } = await onboard(t, { cut: true })
  const sources = await ok('readResult', { sources: true })
  assert.equal(sources.connections.length, 1)
  assert.doesNotMatch(JSON.stringify(sources), /secret|127\.0\.0\.1|client_id/)
  const input = form()
  const verified = await ok('verifyTools', input)
  assert.equal(verified.state, 'verified', JSON.stringify(verified.checks))
  assert.equal(calls.length, 1)
  assert.deepEqual(await ok('verifyTools', input), verified)
  assert.equal(calls.length, 1)
  const publish = publishInput(verified)
  assert.equal((await f.call(onboarding + 'publishService', publish)).status, 503)
  await f.start()
  const published = await ok('readResult', { requestId: publish.requestId })
  assert.equal(published.state, 'published')
  assert.equal(published.version, 1)
  assert.equal(published.address, s.g + '/api/mcp/t/north/svc-branches/v1')
  assert.deepEqual(published.connection, { type: 'streamable-http', url: published.address })
  assert.doesNotMatch(JSON.stringify(published), /secret|Bearer|access.token|private/)
  assert.deepEqual(await ok('publishService', publish), published)
  const candidate = await ok('readResult', {}, 'reader')
  assert.equal(candidate.items[0].tools[0].name, 'store_inventory_list')
  assert.deepEqual((await ok('readResult', {}, 'reviewer')).items, [])
  assert.equal(
    (await f.call(onboarding + 'readResult', { requestId: publish.requestId }, 'reader')).status,
    404,
  )
  assert.equal((await f.call(onboarding + 'publishService', publish, 'reviewer')).status, 403)
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM onboarding_services').get().n, 1)
  await f.stop()
  const { rpc, init, address } = await external()
  assert.equal(init.status, 200)
  assert.equal((await rpc('tools/list')).data.result.tools[0].name, proposal.name)
  assert.equal((await rpc('tools/list', {}, s.mcp)).status, 401)
  assert.equal((await external(1)).init.status, 403)
  const read = await rpc('tools/call', { name: proposal.name, arguments: { store: 'NB02' } })
  assert.deepEqual(read.data.result.structuredContent, { rows: [{ sku: 'MILK-01', available: 64 }] })
  assert.ok(!read.body.includes('private'))
  assert.equal(calls.length, 2)
  const discovery = await fetch(s.g + '/.well-known/oauth-protected-resource' + new URL(address).pathname)
  assert.equal((await discovery.json()).resource, address)
  await f.start()
  const next = await ok('verifyTools', {
    ...form({ ...proposal, name: 'fresh_items', operation: 'fresh', path: '/fresh' }),
    serviceId: 'fresh',
  })
  assert.equal((await ok('publishService', publishInput(next))).version, 1)
  assert.equal(calls.at(-1).path, '/inventory/fresh')
  assert.deepEqual(builds(), baseline)
  t.diagnostic('AI08 构建摘要 ' + JSON.stringify(baseline))
})

test('T57 限定受信连接、操作后果、参数和字段；不合格项不发请求，退役不改写旧版', async (t) => {
  const { f, s, ok, calls, external, wrongRow } = await onboard(t)
  const before = await f.call(onboarding + 'publishService', {
    requestId: random(),
    verifiedRequestId: random(),
    digest: random(),
    expectedRevision: 0,
    selected: ['store_inventory_list'],
  })
  assert.equal(before.status, 409)
  for (const change of [
    { path: '/other' },
    { method: 'POST' },
    { routeRevision: 4 },
    { fields: ['lot'] },
    { operation: 'write', path: '/deduct' },
    { operation: 'opaque', path: '/proprietary' },
    { sample: { store: 'elsewhere' } },
    { parameters: ['branch'] },
  ]) {
    const bad = await ok('verifyTools', form({ ...proposal, ...change }))
    assert.equal(bad.state, 'blocked')
    const input = { ...publishInput(bad), selected: [proposal.name] }
    assert.equal((await f.call(onboarding + 'publishService', input)).status, 409)
  }
  assert.equal(calls.length, 0)
  const review = await ok('verifyTools', form())
  const published = await ok('publishService', publishInput(review))
  const { rpc } = await external()
  for (const args of [
    { store: 'elsewhere' },
    { store: 'HZ01', actor: 'other' },
    { store: 'NB02', url: 'https://example.invalid' },
  ])
    assert.equal((await rpc('tools/call', { name: proposal.name, arguments: args })).data.error.code, -32602)
  assert.equal(calls.length, 1)
  wrongRow()
  assert.equal((await rpc('tools/call', { name: proposal.name, arguments: { store: 'NB02' } })).status, 403)
  const retired = await ok('retireService', {
    requestId: random(),
    serviceId: 'branches',
    version: 1,
    digest: published.digest,
  })
  assert.equal(retired.state, 'retired')
  assert.equal((await rpc('tools/list')).status, 404)
  assert.equal((await ok('readResult', { requestId: published.requestId })).state, 'retired')
  assert.equal(s.gdb.prepare('SELECT count(*) n FROM onboarding_services').get().n, 1)
  const events = s.gdb.prepare('SELECT * FROM onboarding_events ORDER BY sequence').all()
  assert.deepEqual(
    events.map((e) => [e.sequence, e.state]),
    [
      [1, 'published'],
      [2, 'retired'],
    ],
  )
  assert.equal(events[0].source_epoch, events[1].source_epoch)
  assert.equal(events[0].digest, events[1].digest)
  assert.doesNotMatch(events[0].tools, /HZ01|sku|path|authorization/)
})
