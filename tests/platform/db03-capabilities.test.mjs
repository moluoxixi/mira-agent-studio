import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentId, agents, allow, journey, readyRelease } from './db03-journey.mjs'
import { onboard, form, publishInput, proposal } from '../authorization/onboarding.mjs'
import { random } from '../authorization/support.mjs'

const describe = '/api/v1/capabilities/describe'
const options = {
  capabilities: ['capabilities'],
  setup(f) {
    for (const actor of ['admin', 'reader']) allow(f, actor, 'capabilities', 'describe')
  },
}

test('T60 | Agent 发布版与获准部署分别举证，撤回部署不泄露同名其他授权', async (t) => {
  const { f } = await journey(t, options)
  const { basisId, revision, version } = await readyRelease(f, { target: 'store' })
  const ref = { kind: 'agent', id: agentId, version }
  const local = await f.ok(describe, ref)
  assert.equal(local.definition.title, '仓储复核员')
  assert.equal(local.access.path, 'local')
  await f.reject(404, 'NOT_VISIBLE', describe, ref, 'reader', 'store')
  const selected = { ...ref, basisId }
  const target = await f.ok(describe, selected, 'reader', 'store')
  assert.equal(target.access.path, 'deployment')
  assert.notEqual(local.capabilityId, target.capabilityId)
  assert.doesNotMatch(JSON.stringify(target), /prompt|你是|fields|payer|config|model/)
  await f.reject(404, 'NOT_VISIBLE', describe, selected, 'admin')
  await f.reject(404, 'NOT_VISIBLE', describe, { ...selected, id: 'other' }, 'reader', 'store')
  await f.ok('/api/v1/grants/revoke', { requestId: 'close', basisId, expectedRevision: revision })
  await f.reject(404, 'NOT_VISIBLE', describe, selected, 'reader', 'store')
  assert.deepEqual(await f.ok(describe, ref), local)
  await f.ok(agents + 'withdraw', { agentId, expectedRevision: version, requestId: 'stop' })
  await f.reject(404, 'NOT_VISIBLE', describe, ref)
  assert.equal(
    f.sql((db) => db.prepare("SELECT count(*) n FROM m_capability WHERE state='active'").get().n),
    0,
  )
})

test('T60 | 网关按原号回读，可靠事件只推进连续序号，退役与发布均不外泄受控定义', async (t) => {
  const { f, ok, calls } = await onboard(t, options)
  const receipt = await ok('publishService', publishInput(await ok('verifyTools', form())))
  const rows = () =>
    f.sql((db) =>
      db
        .prepare('SELECT sequence FROM m_capability_delivery ORDER BY sequence')
        .all()
        .map((r) => r.sequence),
    )
  assert.deepEqual(rows(), [])
  const service = { kind: 'service', id: 'branches', version: 1 }
  const tool = {
    kind: 'tool',
    id: proposal.name,
    version: proposal.routeRevision,
    serviceId: service.id,
    serviceVersion: 1,
  }
  const opened = await f.ok(describe, service, 'reader')
  assert.equal(opened.definition.digest, receipt.digest)
  assert.equal(opened.access.bind, false)
  assert.deepEqual(rows(), [1])
  const detail = await f.ok(describe, tool, 'reader')
  assert.equal(detail.access.bind, false)
  assert.equal(detail.definition.action, 'stock.read')
  assert.equal(detail.definition.effect, 'read')
  assert.deepEqual(detail.definition.fields, ['sku', 'available'])
  assert.doesNotMatch(
    JSON.stringify([opened, detail]),
    /HZ01|lot|route|parameters|connection|token|address|inventory\/|evidence/,
  )
  assert.deepEqual(rows(), [1])
  await f.reject(400, 'INVALID_REQUEST', describe, { ...tool, action: 'stock.submit' })
  await f.reject(404, 'NOT_VISIBLE', describe, { ...tool, id: 'other' }, 'reader')
  await f.reject(404, 'NOT_VISIBLE', describe, tool, 'reader', 'store')
  await ok('retireService', {
    requestId: random(),
    serviceId: service.id,
    version: 1,
    digest: receipt.digest,
  })
  await f.reject(404, 'NOT_VISIBLE', describe, tool, 'reader')
  await f.reject(404, 'NOT_VISIBLE', describe, service, 'reader')
  assert.deepEqual(rows(), [1, 2])
  assert.equal(
    f.sql((db) => db.prepare("SELECT count(*) n FROM m_capability WHERE state='revoked'").get().n),
    2,
  )
  assert.equal(calls.length, 1)
})
