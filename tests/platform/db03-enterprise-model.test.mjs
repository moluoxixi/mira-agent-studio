import assert from 'node:assert/strict'
import { test } from 'node:test'
import { db03Fixture } from './db03-fixture.mjs'
import { key } from './fixture.mjs'
import {
  businessPermissions,
  connectionsPath as connections,
  modelsPath as models,
  modelServer,
  prepareModel,
  probe,
} from './db03-model-helper.mjs'

async function configured(t, kind = 'local') {
  const f = await db03Fixture(t, { capabilities: ['model'] })
  businessPermissions(f)
  const provider = await modelServer(t, f, { kind })
  return { f, ...provider }
}

test('T04/T21 维护模型不附带凭据和试连权限，另一企业不能复用连接或设为默认', async (t) => {
  const { f, calls } = await configured(t)
  const [north, south] = f.config.tenants
  north.members.find((m) => m.actor === 'reader').permissions.push('models.list', 'models.draft')
  south.members[0].permissions.push('models.list', 'models.setDefault', 'connections.grant')
  await f.start()
  await prepareModel(f, { publish: false })
  await f.reject(
    403,
    'FORBIDDEN',
    connections + 'rotate',
    {
      id: 'inference',
      expectedRevision: 1,
      ref: 'provider-b',
      requestId: 'rotate',
    },
    'reader',
  )
  await f.reject(403, 'FORBIDDEN', models + 'probe', probe, 'reader')
  await f.reject(
    404,
    'NOT_VISIBLE',
    connections + 'grant',
    {
      id: 'inference',
      version: 1,
      expectedRevision: 0,
      purpose: 'probe',
      target: 'sales',
      expiresMs: Date.now() + 60_000,
      requestId: 'cross',
    },
    'southAdmin',
  )
  assert.equal(calls.length, 0)
  const result = await f.ok(models + 'probe', probe)
  await f.ok(models + 'publish', { ...probe, runId: result.runId })
  await f.ok(models + 'enable', probe)
  await f.reject(404, 'NOT_VISIBLE', models + 'setDefault', { ...probe, settingsRevision: 1 }, 'southAdmin')
  assert.equal((await f.ok(models + 'list', {}, 'southAdmin')).defaultModel, null)
  assert.equal(calls.length, 1)
})

test('T04/T21 缺单价或端点越界时拒绝启动，密钥改变后不能复用原试连证明', async (t) => {
  const { f, target, calls } = await configured(t, 'openai')
  const { unitE8, url } = target
  delete target.unitE8
  await f.refuseStart()
  target.unitE8 = unitE8
  target.url = url + '/other'
  await f.refuseStart()
  target.url = url
  assert.equal(calls.length, 0)
  await f.start()
  await prepareModel(f, { publish: false })
  const result = await f.ok(models + 'probe', probe)
  assert.equal(result.state, 'verified')
  await f.stop()
  f.env[target.keyEnv] = key()
  await f.start()
  await f.reject(409, 'CONNECTION_UNAVAILABLE', models + 'publish', { ...probe, runId: result.runId })
  await f.reject(409, 'CONNECTION_UNAVAILABLE', models + 'probe', { ...probe, requestId: 'new-probe' })
  assert.equal(calls.length, 1)
})

test('T21 试连超时、同号并发和重开只发生一次请求，未收用量保持预留', async (t) => {
  const { f, state, calls, target } = await configured(t, 'openai')
  target.timeoutMs = 750
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  state.pause = () => {
    entered.resolve()
    return gate.promise
  }
  await f.start()
  await prepareModel(f, { publish: false })
  try {
    const first = f.ok(models + 'probe', probe)
    await Promise.race([entered.promise, first.then(() => assert.fail('供应商未收到试连'))])
    const replay = await f.ok(models + 'probe', probe)
    assert.equal(replay.state, 'unknown')
    assert.deepEqual(await first, replay)
    assert.equal(calls.length, 1)
    await f.start()
    assert.deepEqual(await f.ok(models + 'probe', probe), replay)
    await f.reject(409, 'PROBE_REQUIRED', models + 'publish', { ...probe, runId: replay.runId })
    const balance = await f.ok('/api/v1/budget/balance')
    assert.equal(balance.spentE8, 0)
    assert.ok(balance.heldE8 > 0)
    assert.equal(calls.length, 1)
  } finally {
    gate.resolve()
  }
})
