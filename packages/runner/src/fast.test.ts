import test from 'node:test'
import assert from 'node:assert/strict'
import { fastRequest } from './fast.ts'

const template = {
  version: '1.3.0',
  requestId: 'mira-run-15',
  timeoutSeconds: 1200,
  saveReserveSeconds: 60,
  idleDestroySeconds: 0,
  network: 'deny',
  templateId: 'mira-codex-v2',
}
test('SA02 · Fast 1.3.0 template and image requests reject unsupported fields before allocation', () => {
  const { templateId, ...common } = template
  const image = { ...common, image: 'mirror.invalid/mira@sha256:' + 'b'.repeat(64) }
  assert.deepEqual(fastRequest(template), {
    templateId,
    timeout: 1200,
    metadata: { 'mira-request': 'mira-run-15' },
    networkPolicy: { defaultAction: 'deny', egress: [] },
  })
  const launch = fastRequest(image)
  assert.ok('image' in launch)
  assert.deepEqual(launch.image, { uri: image.image })
  for (const base of [template, image]) {
    for (const invalid of [
      { volumes: [] },
      { secureAccess: true },
      { lifecycle: {} },
      { renewalPolicy: {} },
      { idlePolicy: {} },
      { timeoutSeconds: undefined },
      { timeoutSeconds: 59 },
      { timeoutSeconds: Infinity },
      { idleDestroySeconds: 1 },
      { saveReserveSeconds: 1200 },
      { network: 'allow' },
      { requestId: 'bad label' },
      { version: '1.2.0' },
    ])
      assert.throws(() => fastRequest({ ...base, ...invalid }))
  }
  assert.throws(() => fastRequest({ ...image, templateId }))
  assert.throws(() => fastRequest({ ...image, image: 'local:latest' }))
})

test('SA01/03/19/22 · lost replies are reconciled by request and UID, readiness requires the current endpoint', async () => {
  const { openFast } = await import('./fast.ts')
  let creates = 0,
    deletes = 0
  const found = {
    requestId: template.requestId,
    id: 'sandbox-1',
    uid: 'k8s-uid-1',
    epoch: 2,
    allocatedAt: 1000,
    expiresAt: 1200000,
    runtimeReady: true,
    dataPlaneReady: true,
    endpoint: 'https://trusted.invalid/sandbox-1',
    stopped: false,
  }
  let listed = [found]
  const fast = openFast(
    {
      origin: 'https://trusted.invalid',
      create: async () => {
        creates++
        throw Error('reply lost')
      },
      list: async () => listed,
      delete: async (_id, uid) => {
        assert.equal(uid, found.uid)
        deletes++
      },
    },
    () => 3000,
  )
  const intent = {
    request: fastRequest(template),
    epoch: 2,
    origin: 'https://trusted.invalid',
    saveReserveSeconds: 60,
    deadline: 1200000,
  }
  const instance = await fast.allocate(intent)
  assert.equal(instance?.uid, found.uid)
  await fast.allocate(intent)
  assert.equal(creates, 1)
  for (const mismatch of [
    { epoch: 1 },
    { stopped: true },
    { dataPlaneReady: false },
    { runtimeReady: false },
    { endpoint: 'https://trusted.invalid/elsewhere' },
    { allocatedAt: 3100 },
    { allocatedAt: -1 },
    { expiresAt: 1200001 },
    { expiresAt: 2999 },
  ]) {
    listed = [{ ...found, ...mismatch }]
    assert.equal(await fast.reconcile(intent), undefined)
  }
  listed = [found, { ...found, uid: 'k8s-uid-2' }]
  assert.equal(await fast.reconcile(intent), undefined)
  for (const replacement of [
    { ...found, uid: 'k8s-uid-2' },
    { ...found, id: 'sandbox-2', endpoint: 'https://trusted.invalid/sandbox-2' },
  ]) {
    listed = [replacement]
    assert.equal(await fast.reconcile(intent), undefined)
    assert.equal(await fast.stop(intent, replacement), false)
    assert.equal(await fast.stop(intent, found), false)
  }
  assert.equal(deletes, 0)
  listed = [found]
  assert.equal(await fast.stop(intent, found), false)
  listed = [{ ...found, stopped: true, dataPlaneReady: false, runtimeReady: false }]
  assert.equal(await fast.stop(intent, found), true)
  assert.equal(deletes, 1)
})

test('SA01–04 · the adapter rejects a substituted endpoint and mutated wire request before allocation', async () => {
  const { openFast } = await import('./fast.ts')
  const events: string[] = []
  const gateway = {
    origin: 'https://trusted.invalid',
    async create() {
      events.push('create')
    },
    async list() {
      events.push('list')
      return []
    },
    async delete() {
      events.push('delete')
    },
  }
  const intent = {
    origin: gateway.origin,
    request: fastRequest(template),
    epoch: 2,
    deadline: 1200000,
    saveReserveSeconds: 60,
  }
  for (const invalid of [
    { origin: 'https://other.invalid' },
    { origin: 'http://trusted.invalid' },
    { deadline: 61000 },
    { request: { ...intent.request, secureAccess: true } },
    { request: { ...intent.request, networkPolicy: { defaultAction: 'allow', egress: [] } } },
  ]) {
    await assert.rejects(openFast(gateway, () => 1000).allocate({ ...intent, ...invalid }))
  }
  assert.equal(events.length, 0)
  const recovered = openFast(gateway, () => 1000)
  assert.equal(await recovered.reconcile(intent), undefined)
  assert.equal(await recovered.allocate(intent), undefined)
  await assert.rejects(recovered.allocate({ ...intent, epoch: 3 }))
  assert.deepEqual(events, ['list', 'list'])
  const full = openFast(
    {
      ...gateway,
      async create() {
        events.push('full')
        throw Error('no capacity')
      },
    },
    () => 1000,
  )
  assert.equal(await full.allocate(intent), undefined)
  assert.equal(await full.allocate(intent), undefined)
  assert.deepEqual(events.slice(-3), ['full', 'list', 'list'])
})
