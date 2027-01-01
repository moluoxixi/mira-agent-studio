// Run with an isolated npm prefix containing the version from Aliyun's SDK guide.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { startSandboxMock } from './mock.mjs'

const prefix = process.argv[2]
assert.ok(prefix, 'Pass a local test prefix with e2b@2.51.0 installed')
const pkg = resolve(prefix, 'node_modules/e2b/package.json')
assert.equal(JSON.parse(readFileSync(pkg)).version, '2.51.0')
for (const name of Object.keys(process.env))
  if (/^E2B_|^(?:HTTPS?|ALL)_PROXY$/i.test(name)) delete process.env[name]
const { Sandbox } = createRequire(pkg)('e2b')
const mock = await startSandboxMock()
const config = {
  apiKey: mock.keys[0],
  domain: 'sandbox.invalid',
  apiUrl: mock.apiUrl,
  sandboxUrl: mock.apiUrl,
  requestTimeoutMs: 3500,
  debug: false,
}
const volumeMounts = { '/mnt/work': 'mira-session' }
const metadata = { run: 'same-attempt', team: '仓储' }
const path = '/mnt/work/session'
const create = () =>
  Sandbox.create('code-interpreter-v1', {
    ...config,
    volumeMounts,
    timeoutMs: 60000,
    metadata,
    lifecycle: { onTimeout: 'pause', autoResume: false },
    allowInternetAccess: false,
  })
try {
  const a = await create()
  assert.ok(await a.isRunning())
  assert.equal((await a.getInfo()).allowInternetAccess, false)
  assert.equal((await a.getInfo()).volumeMounts[0].path, '/mnt/work')
  await a.files.write(path, 'original-session')
  await a.files.write('/tmp/local', 'transient')
  assert.equal(await a.files.read(path), 'original-session')
  await assert.rejects(a.files.write('/tmp/metadata', 's', { metadata: { a: 'unsupported' } }))
  await a.setTimeout(100000)
  assert.equal(await a.pause(), true)
  assert.equal((await a.getInfo()).state, 'paused')
  await assert.rejects(Sandbox.connect(a.sandboxId, { ...config, onResume: 'reboot' }))
  const b = await Sandbox.connect(a.sandboxId, { ...config, timeoutMs: 80000 })
  assert.equal(b.sandboxId, a.sandboxId)
  assert.equal(await b.files.read('/tmp/local'), 'transient')
  const c = await create()
  assert.notEqual(c.sandboxId, b.sandboxId)
  const paginator = Sandbox.list({ ...config, query: { metadata, state: ['running'] }, limit: 1 })
  const ids = []
  while (paginator.hasNext) {
    const page = await paginator.nextItems()
    assert.ok(page.length === 1 && ids.length < 2)
    ids.push(page[0].sandboxId)
  }
  assert.deepEqual(new Set(ids), new Set([a.sandboxId, c.sandboxId]))
  assert.equal(await b.kill(), true)
  assert.equal(await b.isRunning(), false)
  await assert.rejects(b.files.read(path))
  await assert.rejects(c.files.read('/tmp/local'))
  assert.equal(await c.files.read(path), 'original-session')
  await c.files.write(path, Uint8Array.from([0, 2, 255]).buffer, { useOctetStream: true })
  assert.deepEqual(Array.from(await c.files.read(path, { format: 'bytes' })), [0, 2, 255])
  await c.kill()
  // Cold create after all earlier sandboxes are gone.
  const rebuilt = await create()
  assert.deepEqual(Array.from(await rebuilt.files.read(path, { format: 'bytes' })), [0, 2, 255])
  await rebuilt.kill()
  console.log('e2b@2.51.0 本地模拟验证通过。实际云端与执行器未启用。')
} finally {
  await mock.close()
}
