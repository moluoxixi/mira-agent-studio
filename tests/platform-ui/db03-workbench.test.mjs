import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { cpSync, readFileSync, readdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { root } from '../platform/fixture.mjs'
import { db03Fixture } from '../platform/db03-fixture.mjs'
import { agentId, allow, baseConfig, journey, readyRelease } from '../platform/db03-journey.mjs'
import { runNode } from '../platform/db03-runtime-helper.mjs'
import {
  detectPlatform,
  refreshPrincipal,
  switchSpace,
  clearPrincipal,
  principal,
  PlatformError,
} from '../../apps/web/src/utils/request/platform.ts'
import {
  readJob,
  jobFile,
  uploadJobFile,
  transcript,
  platformJobs,
  submitJob,
  progressPage,
  watchJob,
} from '../../apps/web/src/modules/workbench/tasks/client.ts'

const workbenchFiles = (dir) => [
  '/',
  '/index.html',
  '/mira.svg',
  '/site-frame.html',
  ...readdirSync(join(dir, 'assets')).map((file) => '/assets/' + file),
]
const mediaType = (path) =>
  path.endsWith('.svg')
    ? 'image/svg+xml'
    : path.endsWith('.css')
      ? 'text/css'
      : path.endsWith('js')
        ? 'text/javascript'
        : 'text/html'

test('T03/T18 | the installation serves the same production workbench, including its PDF worker', async (t) => {
  const f = await db03Fixture(t)
  const dir = 'apps/web/dist'
  const built = join(root, dir)
  const copy = join(f.dir, dir)
  cpSync(built, copy, { recursive: true })
  const files = workbenchFiles(built)
  assert.ok(files.some((file) => file.endsWith('.mjs')))
  symlinkSync(join(f.dir, 'profile.json'), join(copy, 'assets', 'not-an-asset.js'))
  await f.start()
  for (const path of files) {
    const response = await fetch(f.base + path)
    assert.equal(response.status, 200, path)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    const policy = response.headers.get('content-security-policy')
    if (path === '/site-frame.html') {
      assert.match(policy, /sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'/)
      assert.doesNotMatch(policy, /allow-same-origin/)
    } else {
      assert.match(policy, /frame-ancestors 'none'/)
      assert.doesNotMatch(policy, /script-src 'unsafe-inline'/)
    }
    const mime = mediaType(path)
    assert.equal(response.headers.get('content-type').split(';')[0], mime)
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      readFileSync(join(built, path === '/' ? 'index.html' : path)),
      path,
    )
  }
  for (const path of ['/profile.json', '/assets/not-an-asset.js', '/assets/none.css', '/index.html?bad=1'])
    assert.equal((await fetch(f.base + path)).status, 404, path)
})

test('T18/T27 | one workbench client reopens the exact answer, loses access on space change and revocation', async (t) => {
  const local = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { value: {}, configurable: true })
  t.after(() =>
    local
      ? Object.defineProperty(globalThis, 'localStorage', local)
      : Reflect.deleteProperty(globalThis, 'localStorage'),
  )
  const { searchTrace, taskTrace } = await import('../../apps/web/src/modules/management/runs/trace.ts')
  const { f, provider } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    setup: (f) => allow(f, 'reader', 'jobs', 'export'),
  })
  const route = await readyRelease(f, {
    fields: ['text', 'files'],
    config: { ...baseConfig, delivery: 'stream' },
  })
  const { basisId } = route
  const original = globalThis.fetch
  // Only replace the local browser origin and cookie with the test identity. Keep the real transport and HTTP responses.
  t.mock.method(globalThis, 'fetch', (path, init) => {
    if (typeof path !== 'string' || !path.startsWith('/api/')) return original(path, init)
    assert.equal(init.redirect, 'error')
    return original(f.base + path, {
      ...init,
      headers: { ...init.headers, Authorization: f.headers('reader').Authorization },
    })
  })
  t.after(clearPrincipal)
  assert.equal(await detectPlatform(), 'DB03')
  await refreshPrincipal('sales')
  assert.equal(principal.value.actor, 'reader')
  const body = 'sku,quantity\nMILK-01,12\n'
  const fileId = await uploadJobFile(new File([body], '台账.csv', { type: 'text/csv' }))
  const selection = (await f.ok('/api/v1/agents/available', {}, 'reader')).items.find(
    (row) => row.basisId === basisId,
  )
  const input = {
    fileIds: [fileId],
    submissionId: 'workbench',
    text: '复核门店库存',
    agentId,
    basisId,
    selection,
  }
  await assert.rejects(submitJob({ ...input, selection: { ...selection, revision: 1 } }), {
    code: 'ROUTE_CHANGED',
  })
  for (const alias of ['jobs/submit', 'agents/trial', 'agents/save', 'agents/delete'])
    await f.reject(404, 'NOT_VISIBLE', '/api/v1/' + alias, input, 'reader')
  const first = await submitJob(input)
  assert.equal(first.state, 'queued')
  assert.deepEqual(await submitJob(input), first)
  const { jobId } = first
  assert.equal((await progressPage(jobId)).lastSeq, 1)
  provider.state.parts = ['库存', '已核对🔎']
  assert.equal((await runNode(f, 'node', jobId)).state, 'done')
  const frames = []
  for await (const frame of watchJob(jobId, 1, AbortSignal.timeout(10000))) frames.push(frame)
  assert.deepEqual(
    frames.filter((x) => x.name === 'progress').map((x) => x.data.type),
    ['running', 'succeeded'],
  )
  const task = await readJob(jobId)
  assert.equal(task.channel, 'chat')
  assert.equal(task.answer.text, '库存已核对🔎')
  assert.equal((await searchTrace('job', jobId)).items[0].jobId, jobId)
  const trace = await taskTrace(jobId)
  assert.equal(trace.segments.find((row) => row.kind === 'billing').status, 'restricted')
  assert.equal(trace.segments.find((row) => row.kind === 'runtime').items.length, 1)
  assert.doesNotMatch(JSON.stringify(trace), /库存已核对|复核门店库存|MILK-01/)
  const originalFile = task.files[0]
  const signal = AbortSignal.timeout(30000)
  assert.equal(await (await jobFile(jobId, originalFile, signal)).text(), body)
  await assert.rejects(jobFile(jobId, { ...originalFile, digest: 'f'.repeat(64) }, signal), /版本/)
  const archive = await transcript(task, signal)
  assert.match(archive, /复核门店库存[\s\S]+库存已核对🔎/)
  assert.doesNotMatch(archive, /MILK-01|_id|[A-F0-9]{24}/i)
  assert.equal((await platformJobs()).length, 1)
  const hidden = (error) => error instanceof PlatformError && error.code === 'NOT_VISIBLE'
  await switchSpace('store')
  assert.deepEqual(await platformJobs(), [])
  await assert.rejects(readJob(jobId), hidden)
  await assert.rejects(taskTrace(jobId), hidden)
  await switchSpace('sales')
  assert.equal((await readJob(jobId)).answer.attemptId, first.attemptId)
  await f.ok('/api/v1/grants/revoke', { requestId: 'close', basisId, expectedRevision: route.revision })
  await assert.rejects(readJob(jobId), hidden)
  await assert.rejects(progressPage(jobId, 1), hidden)
  await assert.rejects(jobFile(jobId, originalFile, signal), hidden)
  await assert.rejects(transcript(task, signal), hidden)
})

// Keep the production shell on a fixed browser origin. Its only API upstream is the selected
// installation. The proxy attempts a real connection even while that process is down.
async function workbenchOrigin(t, f) {
  const get = globalThis.fetch
  const build = join(root, 'apps/web/dist')
  const assets = new Map(
    workbenchFiles(build).map((file) => [
      file,
      readFileSync(join(build, file === '/' ? 'index.html' : file)),
    ]),
  )
  const routes = []
  const server = createServer(async (req, res) => {
    const path = req.url
    if (assets.has(path)) {
      const mime = mediaType(path)
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' })
      return res.end(assets.get(path))
    }
    if (!path.startsWith('/api/')) return res.writeHead(404).end()
    const target = f.base
    const headers = new Headers(f.headers('reader'))
    headers.set('Connection', 'close')
    for (const [name, value] of Object.entries(req.headers))
      if (name.startsWith('x-mira-')) headers.set(name, value)
    const body = []
    for await (const bytes of req) body.push(bytes)
    try {
      const result = await get(target + path, {
        method: req.method,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        body: body.length ? Buffer.concat(body) : undefined,
      })
      const bytes = Buffer.from(await result.arrayBuffer())
      routes.push({ path, target, status: result.status })
      res.writeHead(result.status, { 'Content-Type': 'application/json' }).end(bytes)
    } catch (error) {
      // A malformed response or timeout must not be counted as the expected connection refusal.
      const status = error.cause?.code === 'ECONNREFUSED' ? 502 : 500
      routes.push({ path, target, status })
      res.writeHead(status, { 'Content-Type': 'text/plain' }).end('Bad Gateway')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }),
  )
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    routes,
    async verifyAssets() {
      for (const [path, expected] of assets) {
        const response = await get(origin + path, { redirect: 'error' })
        assert.equal(response.status, 200)
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected)
      }
    },
    async serve(action) {
      const paths = []
      const browser = t.mock.method(globalThis, 'fetch', (path, init) => {
        paths.push(path)
        assert.match(path, /^\/api\//)
        assert.equal(init.redirect, 'error')
        return get(origin + path, init)
      })
      const start = routes.length
      try {
        return await action()
      } finally {
        browser.mock.restore()
        assert.deepEqual(
          paths,
          routes.slice(start).map((row) => row.path),
        )
      }
    },
  }
}

test('BA03/T18 | an API outage leaves the static workbench usable, never reroutes and restores only the original job', async (t) => {
  const { f, provider } = await journey(t, { capabilities: ['jobs'] })
  const { basisId } = await readyRelease(f)
  const selection = (await f.ok('/api/v1/agents/available', {}, 'reader')).items.find(
    (item) => item.basisId === basisId,
  )
  const input = { agentId, basisId, selection, submissionId: 'before-outage', text: '汇总本周记录' }
  const site = await workbenchOrigin(t, f)
  t.after(clearPrincipal)
  await site.serve(async () => {
    assert.equal(await detectPlatform(), 'DB03')
    await refreshPrincipal('sales')
  })
  const first = await site.serve(() => submitJob(input))
  assert.equal((await runNode(f, 'node', first.jobId)).state, 'done')
  const task = await site.serve(() => readJob(first.jobId))
  assert.equal(task.state, 'succeeded')
  const ledger = () =>
    f.sql((db) => ({
      records: [
        'm_submission',
        'm_job',
        'm_job_attempt',
        'm_execution_run',
        'm_metered_call',
        'm_invoice_line',
      ].map((table) => db.prepare('SELECT COUNT(*) AS n FROM ' + table + " WHERE tenant_id='north'").get().n),
      spending: db.prepare("SELECT spent_e8,held_e8 FROM m_budget_ledger WHERE tenant_id='north'").get(),
      calls: provider.calls.length,
    }))
  const original = ledger()
  assert.deepEqual(original.records.slice(0, 4), [1, 1, 1, 1])
  assert.ok(original.spending.spent_e8 > 0)
  const target = f.base
  await f.stop()
  await site.verifyAssets()
  const from = site.routes.length
  const interrupted = (error) =>
    error instanceof PlatformError && error.status === 502 && error.code === 'BAD_RESPONSE'
  await site.serve(async () => {
    await assert.rejects(detectPlatform(), interrupted)
    await assert.rejects(readJob(first.jobId), interrupted)
    await assert.rejects(submitJob({ ...input, submissionId: 'during-outage' }), interrupted)
  })
  assert.deepEqual(
    site.routes.slice(from),
    ['/api/v1/profile', '/api/v1/jobs/read', '/api/jobs'].map((path) => ({ path, target, status: 502 })),
  )
  assert.deepEqual(ledger(), original)
  await f.start()
  await site.verifyAssets()
  await site.serve(async () => {
    assert.equal(await detectPlatform(), 'DB03')
    await refreshPrincipal('sales')
    assert.deepEqual(await readJob(first.jobId), task)
    assert.deepEqual(await submitJob(input), first)
    assert.deepEqual(
      (await platformJobs()).map((row) => row.jobId),
      [first.jobId],
    )
  })
  assert.ok(site.routes.slice(from + 3).every((row) => row.target === f.base && row.status === 200))
  assert.deepEqual(ledger(), original)
  t.diagnostic(f.backend + ' · ' + site.routes.map((row) => row.path + '=' + row.status).join(' '))
})
