import assert from 'node:assert/strict'
import { knowledgeEndpoint, hit, key } from './fixture.mjs'
import { connectionsPath } from './db03-model-helper.mjs'

const prefix = '/api/v1/knowledge/'

export async function knowledgeSource(t, f, kind) {
  const service = await knowledgeEndpoint(t)
  const tenant = f.config.tenants[0]
  const read = ['status', 'search', 'documents', 'chunks', 'citation'].map((action) => 'knowledge.' + action)
  tenant.members[0].permissions.push(
    ...read,
    'knowledge.catalog',
    'knowledge.probe',
    'knowledge.bind',
    'knowledge.repair',
    'knowledge.disable',
  )
  tenant.members[1].permissions.push(...read)
  f.env.KNOWLEDGE_TEST_KEY = key()
  tenant.targets ??= []
  tenant.targets.push({
    ref: 'guide',
    kind,
    url: service.upstream,
    keyEnv: 'KNOWLEDGE_TEST_KEY',
    timeoutMs: 3000,
    unitE8: 3,
  })
  const source = {
    sourceId: 'guide',
    title: '企业资料',
    connectionId: 'guide',
    connectionRevision: 1,
    dataset: 'dataset',
    namespace: 'corp',
    spaces: ['sales'],
    expiresMs: Date.now() + 7200000,
    browse: kind !== 'fastgpt',
  }
  tenant.knowledgeSources = [source, { ...source, sourceId: 'other', dataset: 'other' }]
  service.setProvider(() => ({ response: hit(kind, 'dataset') }))
  return service
}

export async function bindSource(f, service, kind) {
  await f.ok(connectionsPath + 'register', {
    requestId: 'connect',
    id: 'guide',
    ref: 'guide',
    expectedRevision: 0,
  })
  await f.ok(connectionsPath + 'grant', {
    requestId: 'use',
    id: 'guide',
    version: 1,
    target: 'sales',
    purpose: 'knowledge',
    expectedRevision: 0,
    expiresMs: Date.now() + 3600000,
  })
  const probe = { requestId: 'probe', sourceId: 'guide', expectedRevision: 0 }
  const proof = await f.ok(prefix + 'probe', probe)
  assert.equal(proof.provider, kind)
  const bind = { ...probe, requestId: 'first', confirmation: proof.confirmation }
  const results = await Promise.all([
    f.call(prefix + 'bind', bind),
    f.call(prefix + 'bind', { ...bind, requestId: 'second' }),
  ])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  assert.equal(service.requests.length, 1)
}
