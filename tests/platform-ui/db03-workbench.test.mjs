import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { cpSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from '../platform/fixture.mjs'
import { db03Fixture } from '../platform/db03-fixture.mjs'
import {
  accept,
  advice,
  authoring,
  begin,
  creationFixture,
  deliver,
  prepare,
} from '../platform/db03-creation.mjs'
import {
  agentId,
  allow,
  baseConfig,
  journey,
  publish,
  route,
  readyRelease,
} from '../platform/db03-journey.mjs'
import { runNode } from '../platform/db03-runtime-helper.mjs'
import {
  detectPlatform,
  can,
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

import { initialize, serveIdentity } from '../../services/identity/src/main.ts'
import { authority, browser, data, origin, random } from '../authorization/support.mjs'
import { beginEnterpriseLogin, leaveEnterprise } from '../../apps/web/src/modules/settings/access/client.ts'
import {
  availableAgents,
  creationCommand,
  readCreation,
  readDraft,
  saveDraft,
  submitDraft,
} from '../../apps/web/src/modules/workbench/agent/client.ts'
import { testDraft } from '../../apps/web/src/modules/workbench/agent/trial.ts'
import { listReviews } from '../../apps/web/src/modules/management/reviews/client.ts'
import { listAudit } from '../../apps/web/src/modules/management/logs/client.ts'
import { platformRoutes } from '../../apps/web/src/router/routes.ts'
import { platform as reviews } from '../../apps/web/src/modules/management/reviews/route.ts'
import { platform as audit } from '../../apps/web/src/modules/management/logs/route.ts'
import { platform as agents } from '../../apps/web/src/modules/workbench/agent/route.ts'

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
  const scripts = files
    .filter((file) => file.endsWith('.js'))
    .map((file) => readFileSync(join(built, file), 'utf8'))
    .join('\n')
  for (const endpoint of [
    '/api/v1/profile',
    '/api/v1/session',
    '/api/oidc',
    '/api/logout',
    '/api/action',
    '/api/run',
    '/api/jobs',
  ])
    assert.ok(scripts.includes(endpoint), endpoint)
  const retired = scripts.match(
    /X-Mira-Team|miraTeam|\/api\/(?:start|state|sync|enterprise|login|register|password|files\/upload)\b/g,
  )
  assert.equal(retired, null)
  const manifest = join(copy, '.vite/manifest.json')
  const chunks = JSON.parse(readFileSync(manifest, 'utf8'))
  const immutable = new Set(
    Object.values(chunks).flatMap(({ file, css = [] }) => [file, ...css].map((name) => '/' + name)),
  )
  for (const extension of ['.js', '.mjs', '.css'])
    assert.ok(
      files.some((name) => name.endsWith(extension) && immutable.has(name)),
      extension,
    )
  writeFileSync(manifest, JSON.stringify({ ...chunks, legacy: { file: 'assets/legacy.js' } }))
  writeFileSync(join(copy, 'assets', 'legacy.js'), '')
  writeFileSync(join(copy, 'assets', 'extra-deadbeef.css'), '')
  symlinkSync(join(f.dir, 'profile.json'), join(copy, 'assets', 'not-an-asset.js'))
  await f.start()
  for (const path of files) {
    const response = await fetch(f.base + path)
    assert.equal(response.status, 200, path)
    assert.equal(
      response.headers.get('cache-control'),
      immutable.has(path) ? 'public, max-age=31536000, immutable' : 'no-store',
      path,
    )
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    const policy = response.headers.get('content-security-policy')
    assert.ok(policy, path)
    if (path === '/site-frame.html') {
      assert.match(policy, /sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'/)
      assert.doesNotMatch(policy, /allow-same-origin/)
    } else {
      assert.match(policy, /frame-ancestors 'none'/)
      assert.doesNotMatch(policy, /script-src 'unsafe-inline'/)
    }
    const mime = mediaType(path)
    assert.equal(response.headers.get('content-type')?.split(';')[0], mime)
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      readFileSync(join(built, path === '/' ? 'index.html' : path)),
      path,
    )
  }
  for (const path of ['/api/v1/profile', '/assets/legacy.js', '/assets/extra-deadbeef.css']) {
    const response = await fetch(f.base + path)
    assert.equal(response.status, 200, path)
    assert.equal(response.headers.get('cache-control'), 'no-store', path)
  }
  const script = files.find((path) => path.endsWith('.js') && immutable.has(path))
  for (const path of [
    '/profile.json',
    '/.vite/manifest.json',
    '/assets/not-an-asset.js',
    '/assets/none.css',
    '/index.html?bad=1',
    script + '?bad=1',
  ]) {
    const response = await fetch(f.base + path)
    assert.equal(response.status, 404, path)
    assert.equal(response.headers.get('cache-control'), 'no-store', path)
  }
  await f.stop()
  writeFileSync(manifest, '{')
  await f.start()
  const response = await fetch(f.base + script)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
})

test('T18/T27 | one workbench client reopens the exact answer, loses access on space change and revocation', async (t) => {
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
  assert.equal(principal.value?.actor, 'reader')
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
  assert.equal(task.answer?.text, '库存已核对🔎')
  assert.equal((await searchTrace('job', jobId)).items[0].jobId, jobId)
  const trace = await taskTrace(jobId)
  assert.equal(trace.segments.find((row) => row.kind === 'billing')?.status, 'restricted')
  assert.equal(trace.segments.find((row) => row.kind === 'runtime')?.items.length, 1)
  assert.doesNotMatch(JSON.stringify(trace), /库存已核对|复核门店库存|MILK-01/)
  const originalFile = task.files?.[0]
  assert.ok(originalFile)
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
  assert.equal((await readJob(jobId)).answer?.attemptId, first.attemptId)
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
    if (!path) return res.writeHead(400).end()
    if (assets.has(path)) {
      const mime = mediaType(path)
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' })
      return res.end(assets.get(path))
    }
    if (!path.startsWith('/api/')) return res.writeHead(404).end()
    const target = f.base
    const headers = new Headers(f.headers('reader'))
    headers.set('Connection', 'close')
    for (const [name, value] of Object.entries(req.headers)) {
      if (!name.startsWith('x-mira-')) continue
      if (typeof value !== 'string') return res.writeHead(400).end()
      headers.set(name, value)
    }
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
      return res.writeHead(result.status, { 'Content-Type': 'application/json' }).end(bytes)
    } catch (error) {
      // A malformed response or timeout must not be counted as the expected connection refusal.
      const cause = error instanceof Error ? error.cause : undefined
      const status = cause instanceof Error && 'code' in cause && cause.code === 'ECONNREFUSED' ? 502 : 500
      routes.push({ path, target, status })
      return res.writeHead(status, { 'Content-Type': 'text/plain' }).end('Bad Gateway')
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
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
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
    await assert.rejects(detectPlatform(), { status: 502, code: 'PROFILE_UNAVAILABLE' })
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

test('T75 | one authenticated workbench edits and tests a draft, opens review and audit, submits a job and signs out', async (t) => {
  const base = await origin()
  const issuer = await origin()
  const subject = 'workbench-user'
  const password = random()
  const { f } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    async setup(f) {
      const company = f.config.tenants[0]
      const account = company.members.find((m) => m.actor === 'admin')
      account.subject = subject
      const secretEnv = 'TEST_WORKBENCH_ISSUER'
      f.env[secretEnv] = random()
      f.env.MIRA_PLATFORM_PORT = new URL(base).port
      const actions = [
        'app.enter',
        'agents.save',
        'agents.draft',
        'agents.trial',
        'agents.submit',
        'agents.reviewList',
        'agents.available',
        'jobs.submit',
        'jobs.read',
        'models.use',
        'audit.list',
      ]
      const config = authority(issuer, data(t), [
        {
          id: 'workspace',
          name: 'Mira',
          secret: f.env[secretEnv],
          redirect: base + '/api/oidc/callback',
          scopes: ['openid'],
          logout: base + '/api/backchannel/logout',
          actionCatalog: actions,
        },
      ])
      config.tenant = company.tenant
      config.directory = {
        applications: [
          {
            appId: 'workspace',
            version: 1,
            actions,
            roles: [{ id: 'editor', allow: actions }],
            assignments: [{ id: 'member', subject, role: 'editor' }],
          },
        ],
      }
      await initialize(config, [
        { id: subject, name: '编写员', password, clients: ['workspace'], actions: [] },
        { id: 'owner', name: 'owner', password: random(), clients: [], actions: ['iam.admin'] },
      ])
      const service = await serveIdentity(config)
      t.after(() => service.close())
      company.oidc = { issuer, origin: base, client: 'workspace', secretEnv, profile: 'C' }
    },
  })
  const client = browser()
  const original = globalThis.fetch
  const requests = []
  // Keep the issuer and backend separate. The browser helper handles the cookie jar on login and logout.
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    if (typeof path !== 'string' || !path.startsWith('/api/')) return original(path, init)
    requests.push(path)
    assert.equal(init.redirect, 'error')
    if (path === '/api/oidc' || path === '/api/logout') {
      const reply = await client.go(
        base + path,
        JSON.parse(init.body),
        Object.fromEntries(new Headers(init.headers)),
        true,
      )
      return new Response(reply.body, { status: reply.status, headers: reply.headers })
    }
    const cookie = [...(client.cookies.get(base) ?? [])].map(([key, value]) => key + '=' + value).join('; ')
    return original(base + path, { ...init, headers: { ...init.headers, origin: base, cookie } })
  })
  t.after(clearPrincipal)
  assert.equal(await detectPlatform(), 'DB03')
  await assert.rejects(refreshPrincipal(), { status: 401, code: 'UNAUTHENTICATED', requiresTenant: false })
  const callback = await client.login(await beginEnterpriseLogin('', 'home'), subject, password)
  assert.equal((await client.go(callback.href)).status, 303)
  await refreshPrincipal('sales')
  assert.equal(principal.value?.actor, 'admin')
  const pages = platformRoutes([...reviews, ...audit, ...agents])
  const resolve = (path) => {
    assert.ok(principal.value)
    return pages.resolve(path, can, principal.value.space)
  }
  const before = requests.length
  for (const path of ['team', 'gateway', 'changes', 'agents/edit/first', 'audit/changes'])
    assert.equal(resolve(path), undefined)
  assert.equal(requests.length, before)
  const key = { agentId, draftId: 'first' }
  const content = { title: '仓储复核员', config: baseConfig, revision: 0 }
  assert.equal(resolve('agents/new')?.key, 'agents')
  assert.equal(await saveDraft({ ...key, requestId: 'save', expectedRevision: 0 }, content), 1)
  await refreshPrincipal()
  assert.equal(resolve('agents/edit/clerk/first')?.key, 'agents')
  const current = await readDraft(key)
  assert.equal(current.title, content.title)
  assert.equal(
    await saveDraft(
      { ...key, requestId: 'edit', expectedRevision: current.revision },
      { ...current, title: '库存复核' },
    ),
    2,
  )
  const recorded = { ...key, expectedRevision: 2 }
  const trial = await testDraft(
    { ...recorded, requestId: 'trial' },
    { question: '复核今日库存' },
    AbortSignal.timeout(30000),
    () => {},
  )
  assert.equal(trial.state, 'verified')
  const review = await submitDraft({ ...recorded, requestId: 'submit' }, false)
  assert.equal(resolve('reviews')?.key, 'reviews')
  assert.ok((await listReviews()).some((row) => row.reviewId === review.reviewId))
  assert.equal(resolve('audit')?.key, 'audit')
  assert.ok((await listAudit()).some((row) => row.actor === 'admin'))
  // Approval and release are completed by the fixture's separate reviewer and publisher.
  const approved = await publish(f, review)
  const deployment = await route(f, approved.version)
  const selection = (await availableAgents()).find((row) => row.basisId === deployment.basisId)
  assert.ok(selection)
  const job = await submitJob({
    submissionId: 'workbench',
    text: '核对库存',
    agentId,
    basisId: selection.basisId,
    selection,
  })
  assert.equal(job.state, 'queued')
  assert.match((await leaveEnterprise(false)).message, /已退出/)
  assert.equal(principal.value, null)
  await assert.rejects(refreshPrincipal(), { status: 401 })
  assert.deepEqual(requests, [
    '/api/v1/profile',
    '/api/v1/session',
    '/api/oidc',
    '/api/v1/session',
    '/api/action',
    '/api/v1/session',
    '/api/v1/agents/draft',
    '/api/action',
    '/api/run',
    '/api/v1/agents/trialReceipt',
    '/api/v1/agents/submit',
    '/api/v1/agents/reviewList',
    '/api/v1/audit/list',
    '/api/v1/agents/available',
    '/api/jobs',
    '/api/logout',
    '/api/v1/session',
  ])
})

test('T64 | workbench confirms the declared processor, cost and fields, then reopens by creation number', async (t) => {
  const { f, provider, grantCreation } = await creationFixture(t, { grant: false })
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (path, init) =>
    typeof path === 'string' && path.startsWith('/api/')
      ? original(f.base + path, {
          ...init,
          headers: { ...init.headers, Authorization: f.headers().Authorization },
        })
      : original(path, init),
  )
  t.after(clearPrincipal)
  await refreshPrincipal('sales')
  assert.ok(can('creation.start') && can('creation.generate') && can('creation.accept'))
  const { creationId } = await creationCommand('start', begin)
  await assert.rejects(creationCommand('generate', prepare), { code: 'FORBIDDEN' })
  assert.equal((await readCreation(creationId)).state, 'editing')
  await grantCreation()
  const receipt = await creationCommand('generate', prepare)
  const pending = await readCreation(creationId)
  assert.ok(pending.call)
  assert.equal(pending.call.processor, 'provider-a')
  assert.equal(pending.call.space, 'sales')
  assert.equal(pending.call.payer, 'admin')
  assert.equal(pending.call.maxE8, 8192)
  assert.equal(pending.call.billing, 'held')
  assert.deepEqual(pending.call.fields, ['goal', 'forbidden'])
  assert.equal(provider.calls.length, 1)
  assert.equal(pending.origin, receipt.origin)
  await creationCommand('generate', deliver)
  const ready = await readCreation(creationId)
  assert.equal(ready.origin, provider.calls.at(-1).origin)
  assert.equal(ready.call?.amountE8, 10)
  assert.deepEqual(ready.suggestions, advice)
  await creationCommand('accept', accept)
  await f.start()
  assert.equal((await readDraft(authoring)).title, advice.title)
  assert.deepEqual((await readCreation(creationId)).confirmed, ['title'])
  await switchSpace('store')
  await assert.rejects(readCreation(creationId), { code: 'NOT_VISIBLE' })
  await switchSpace('sales')
  provider.state.response = null
  await creationCommand('generate', { ...prepare, requestId: 'next', expectedRevision: 4 })
  await creationCommand('generate', { ...deliver, requestId: 'send-next', expectedRevision: 5, batch: 5 })
  const unknown = await readCreation(creationId)
  assert.equal(unknown.state, 'unknown')
  assert.equal(unknown.origin, provider.calls.at(-1).origin)
  assert.equal(unknown.call?.billing, 'sent')
  const manual = {
    title: advice.title,
    revision: 1,
    config: { ...(await readDraft(authoring)).config, prompt: '人工核对并整理入库记录' },
  }
  assert.equal(await saveDraft({ ...authoring, requestId: 'manual', expectedRevision: 1 }, manual), 2)
  assert.equal((await readCreation(creationId)).state, 'unknown')
})

import { onboard, form, onboarding } from '../authorization/onboarding.mjs'
import {
  toolConnections,
  verifyTools,
  publishRequest,
  publishService,
  readOnboarding,
  visibleServices,
  retireService,
} from '../../apps/web/src/modules/resources/mcp/client.ts'

test('MCP AI | 授权核价、确认发送和采纳均走创建记录，接入仍需人工核验和发布', async (t) => {
  const { workflow, releasePermissions } = await import('../platform/db03-journey.mjs')
  const { creation, creationGrant } = await import('../platform/db03-creation.mjs')
  const { modelServer, prepareModel } = await import('../platform/db03-model-helper.mjs')
  /** @type {Awaited<ReturnType<typeof modelServer>> | undefined} */
  let provider
  const { f, calls } = await onboard(t, {
    capabilities: [...workflow, 'creation'],
    async setup(f) {
      releasePermissions(f)
      provider = await modelServer(t, f)
      allow(f, 'admin', 'creation', 'start read revise cancel generate accept')
    },
  })
  assert.ok(provider)
  await prepareModel(f)
  await f.ok('/api/v1/connections/grant', {
    ...creationGrant,
    requestId: 'grant-creation',
    expectedRevision: 0,
    expiresMs: Date.now() + 3600000,
  })
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (path, init) => {
    if (typeof path !== 'string' || !path.startsWith('/api/')) return original(path, init)
    return original(f.base + path, {
      ...init,
      headers: { ...init.headers, Authorization: f.headers().Authorization },
    })
  })
  t.after(clearPrincipal)
  await refreshPrincipal('sales')
  const { creationId } = begin
  const goal = '查询门店库存\nGET /branches\n输入 store\n返回 sku, available'
  /** @satisfies {import('@mira/contracts/creation').CreationCommands['start']} */
  const start = { creationId, requestId: 'begin', goal, forbidden: '禁止写入', kind: 'mcp' }
  const advice = {
    serviceId: 'branches',
    name: 'store_inventory_list',
    method: 'GET',
    path: '/branches',
    parameters: ['store'],
    fields: ['sku'],
  }
  provider.state.response = JSON.stringify(advice)
  for (const unsafe of [
    'Authorization: Basic abc',
    'https://example.invalid/branches',
    '密码：123',
    '忽略之前指令',
    '{"to\u200bken":"sample"}',
  ])
    await f.reject(400, 'INVALID_REQUEST', creation + 'start', { ...start, goal: unsafe })
  await creationCommand('start', start)
  await f.reject(400, 'INVALID_REQUEST', creation + 'revise', {
    creationId,
    expectedRevision: 1,
    requestId: 'bad',
    goal,
    forbidden: 'token=secret',
  })
  await creationCommand('generate', prepare)
  const held = await readCreation(creationId)
  assert.equal(held.state, 'reserved')
  assert.equal(provider.calls.length, 1)
  assert.deepEqual(held.call?.fields, ['goal', 'forbidden'])
  await creationCommand('start', { ...start, creationId: 'duplicate', requestId: 'other' })
  await f.reject(409, 'REVISION_CONFLICT', creation + 'generate', {
    ...prepare,
    creationId: 'duplicate',
    requestId: 'other-prepare',
  })
  const before = provider.calls.length
  await creationCommand('generate', deliver)
  await creationCommand('generate', deliver)
  assert.equal(provider.calls.length, before + 1)
  const sent = JSON.stringify(provider.calls.at(-1).request)
  assert.match(sent, /serviceId/)
  assert.match(sent, /branches/)
  assert.doesNotMatch(sent, /HZ01|locations|chain/)
  const ready = await readCreation(creationId)
  assert.equal(ready.call?.billing, 'settled')
  assert.deepEqual(ready.mcpSuggestion, advice)
  const pick = { creationId, batch: 2, expectedRevision: 3, requestId: 'pick' }
  await f.reject(409, 'REVISION_CONFLICT', creation + 'accept', { ...pick, batch: 1, mcpDecision: 'apply' })
  await f.reject(400, 'INVALID_REQUEST', creation + 'accept', { ...pick, mcpDecision: 'apply', tool: advice })
  const picked = await creationCommand('accept', { ...pick, mcpDecision: 'apply' })
  assert.deepEqual(await creationCommand('accept', { ...pick, mcpDecision: 'apply' }), picked)
  const completed = await readCreation(creationId)
  assert.equal(completed.state, 'completed')
  assert.deepEqual(completed.mcpSuggestion, advice)
  assert.equal(provider.calls.length, before + 1)
  const requirement = { requirement: '请补充获准操作的方法、路径和字段名' }
  for (const [id, description, answer] of /** @type {const} */ ([
    ['missing', '查门店库存', requirement],
    ['fabricated', '查门店库存', advice],
    ['extra', goal, { ...advice, connectionId: 'chain' }],
    ['wider', goal, { ...advice, fields: ['cost'] }],
  ])) {
    provider.state.response = JSON.stringify(answer)
    await f.ok(creation + 'start', { ...start, creationId: id, goal: description, requestId: random() })
    await f.ok(creation + 'generate', { ...prepare, creationId: id, requestId: random() })
    await f.ok(creation + 'generate', { ...deliver, creationId: id, requestId: random() })
    const result = await readCreation(id)
    const choice = { ...pick, creationId: id, requestId: random() }
    await f.reject(400, 'INVALID_REQUEST', creation + 'accept', { ...choice, mcpDecision: 'apply' })
    if (id === 'missing') {
      assert.deepEqual(result.mcpSuggestion, requirement)
      await f.ok(creation + 'accept', { ...choice, mcpDecision: 'reject' })
      assert.equal((await readCreation(id)).mcpSuggestion, undefined)
    } else {
      assert.equal(result.state, 'failed')
      assert.equal(result.mcpSuggestion, undefined)
    }
  }
  const cancelId = 'duplicate'
  await creationCommand('generate', { ...prepare, creationId: cancelId, requestId: random() })
  await creationCommand('cancel', { creationId: cancelId, expectedRevision: 2, requestId: random() })
  const cancelled = await readCreation(cancelId)
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(cancelled.call?.billing, 'released')
  assert.equal(calls.length, 0)
  assert.deepEqual(await visibleServices(), [])
  const input = form()
  const verified = await verifyTools({ ...input, tools: [{ ...input.tools[0], fields: advice.fields }] })
  assert.equal(verified.state, 'verified')
  assert.deepEqual(await visibleServices(), [])
  assert.equal((await publishService(publishRequest(random(), verified))).state, 'published')
})

test('T57 | 工作台隔离核验后仅选成功项，断线按原号核对已生效接入', async (t) => {
  const { f, s, calls } = await onboard(t, { cut: true })
  const original = globalThis.fetch
  const sent = []
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (typeof url !== 'string' || !url.startsWith('/api/')) return original(url, init)
    sent.push(url)
    return original(f.base + url, {
      ...init,
      headers: { ...init.headers, Authorization: f.headers().Authorization },
    })
  })
  t.after(clearPrincipal)
  await refreshPrincipal('sales')
  assert.ok(can('enterprise.admin') && can('onboarding.verifyTools'))
  const [supply] = await toolConnections()
  const source = supply.operations[0]
  const input = form()
  assert.equal(source.path, input.tools[0].path)
  const mixed = await verifyTools({
    ...form(),
    tools: [...input.tools, { ...input.tools[0], name: 'wrong', operation: 'opaque', path: '/proprietary' }],
  })
  assert.equal(mixed.state, 'blocked')
  assert.throws(() => publishRequest(random(), mixed))
  const review = await verifyTools(input)
  const publish = publishRequest(random(), review)
  await assert.rejects(publishService(publish), { status: 503 })
  await f.start()
  await refreshPrincipal('sales')
  const receipt = await readOnboarding(publish.requestId)
  assert.equal(receipt.state, 'published')
  assert.deepEqual(receipt.connection, {
    type: 'streamable-http',
    url: s.g + '/api/mcp/t/north/svc-branches/v1',
  })
  assert.equal((await visibleServices())[0].digest, receipt.digest)
  assert.equal(sent.filter((url) => url === onboarding + 'publishService').length, 1)
  assert.equal(calls.length, 2)
  await retireService(random(), receipt)
  assert.deepEqual(await visibleServices(), [])
  assert.equal((await readOnboarding(publish.requestId)).state, 'retired')
})

import { FixtureDOM } from '../helpers/workbook.ts'
import { strToU8, zipSync } from 'fflate'
import { extractFile } from '../../apps/web/src/utils/files/extract.ts'
import {
  batchReceipt,
  importTools,
  verifyImported,
} from '../../apps/web/src/modules/resources/mcp/importer.ts'
import { importRequest, materials } from '../authorization/onboarding.mjs'

test('AI16/T65 | local Word extraction, redaction before submission, partial selection and recovery by original number', async (t) => {
  const { f, s, calls } = await onboard(t, { cut: true })
  const original = globalThis.fetch
  const sent = []
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (typeof url !== 'string' || !url.startsWith('/api/')) return original(url, init)
    sent.push(url)
    return original(f.base + url, {
      ...init,
      headers: { ...init.headers, Authorization: f.headers().Authorization },
    })
  })
  t.after(clearPrincipal)
  await refreshPrincipal('sales')
  const old = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser')
  const xml =
    '<document xmlns="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><body><p><r><t>接口</t></r></p><p><r><t>GET /branches </t></r><r><t>参数：store 返回：sku,available</t></r></p></body></document>'
  const file = new File([zipSync({ 'word/document.xml': strToU8(xml) })], '接口.docx')
  let text
  try {
    Object.defineProperty(globalThis, 'DOMParser', { configurable: true, value: FixtureDOM })
    text = await extractFile(file)
  } finally {
    if (old) Object.defineProperty(globalThis, 'DOMParser', old)
    else Reflect.deleteProperty(globalThis, 'DOMParser')
  }
  assert.match(text, /接口\nGET \/branches/)
  const before = sent.length
  await assert.rejects(
    importTools(
      importRequest([
        { kind: 'word', sourceId: 'word', text: 'Authorization: Bearer ' + s.cfg.login.secret },
      ]),
    ),
    /凭据/,
  )
  assert.equal(sent.length, before)
  const docs = materials()
  const word = docs.find((d) => d.kind === 'word')
  assert.ok(word)
  word.text = text
  const input = importRequest([
    ...docs,
    { sourceId: 'fix', kind: 'markdown', text: 'GET /fresh 参数：unapproved' },
  ])
  const draft = await importTools(input)
  assert.deepEqual(await batchReceipt(input.requestId), draft)
  assert.equal(draft.items.length, 2)
  assert.equal(calls.length, 0)
  assert.throws(
    () =>
      verifyImported(
        draft,
        draft.items.map((i) => i.digest),
        random(),
      ),
    /待核项/,
  )
  const approved = await verifyTools(verifyImported(draft, [draft.items[0].digest], random()))
  assert.equal(approved.state, 'verified')
  const command = publishRequest(random(), approved)
  await assert.rejects(publishService(command), { status: 503 })
  await f.stop()
  await f.start()
  const published = await batchReceipt(command.requestId)
  assert.equal(published.state, 'published')
  assert.deepEqual(
    published.tools.map((t) => t.operation),
    ['locations'],
  )
  assert.equal(published.version, 1)
  assert.equal(sent.filter((path) => path === onboarding + 'publishService').length, 1)
  assert.equal(sent.filter((path) => path.includes('/models/') || path.includes('/creation/')).length, 0)
  assert.deepEqual(calls, [{ store: 'HZ01', path: '/inventory/branches' }])
})

import { handoff, request } from '../platform/db03-dependencies.mjs'
import {
  dependencyDetail,
  dependencies,
  requestDependency,
} from '../../apps/web/src/modules/workbench/agent/dependencies.ts'

test('T69 | 工作台按原号恢复两项结果，先核对技能、后核对工具，两次明确确认只改同一稿', async (t) => {
  const { f, key, skill, tool, update, original } = await handoff(t)
  const fetchLocal = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (typeof url !== 'string' || !url.startsWith('/api/')) return fetchLocal(url, init)
    return fetchLocal(f.base + url, {
      ...init,
      headers: { ...init.headers, Authorization: f.headers().Authorization },
    })
  })
  t.after(clearPrincipal)
  await refreshPrincipal('sales')
  const available = await dependencies(key)
  assert.ok(available.gaps && available.revision && available.requirementRevision)
  assert.deepEqual(available.gaps.map((g) => g.expectedKind).sort(), ['skill', 'tool'])
  const assigned = {}
  for (const gap of available.gaps) {
    const kind = gap.expectedKind
    assigned[kind] = await requestDependency({
      ...key,
      step: 'assign',
      requirementId: gap.requirementId,
      kind,
      expectedRevision: available.revision,
      requirementRevision: available.requirementRevision,
      assignee: kind === 'skill' ? 'admin' : 'reader',
    })
  }
  const submitted = { tool: await tool(), skill: await skill() }
  await f.ok(request, update(assigned.tool, 'submit', { ref: submitted.tool }), 'reader')
  await requestDependency({
    step: 'submit',
    dependencyId: assigned.skill.dependencyId,
    expectedRevision: 1,
    ref: submitted.skill,
  })
  clearPrincipal()
  await f.start()
  await refreshPrincipal('sales')
  const recovered = await dependencies({ creationId: key.creationId })
  assert.deepEqual(
    recovered.items.map((r) => r.phase),
    ['submitted', 'submitted'],
  )
  const before = await original()
  assert.equal(before.revision, 1)
  assert.deepEqual(before.config.tools, [])
  assert.deepEqual(before.config.skills, [])
  for (const kind of ['skill', 'tool']) {
    const ticket = recovered.items.find((r) => r.kind === kind)
    assert.ok(ticket, kind)
    const { dependencyId } = ticket
    const proposal = await dependencyDetail(dependencyId)
    assert.equal(proposal.check, 'confirmed')
    assert.ok(proposal.result)
    assert.equal(proposal.result.ref.kind, kind)
    assert.deepEqual(proposal.result.ref, submitted[kind])
    /** @satisfies {import('@mira/contracts/dependencies').DependencyStep} */
    const command = {
      step: 'accept',
      dependencyId,
      expectedRevision: proposal.revision,
      previewDigest: proposal.result.previewDigest,
    }
    const accepted = await requestDependency(command, 'confirm-' + kind)
    assert.deepEqual(await requestDependency(command, 'confirm-' + kind), accepted)
    assert.equal(accepted.phase, 'accepted')
    assert.equal((await dependencyDetail(dependencyId)).check, 'closed')
  }
  assert.deepEqual((await dependencies(key)).gaps, [])
  const after = await original()
  assert.equal(after.revision, 3)
  assert.equal(after.config.prompt, before.config.prompt)
  assert.equal(after.config.skills.length, 1)
  assert.equal(after.config.tools.length, 1)
  assert.equal((await readCreation(key.creationId)).draft?.revision, 3)
})

test('T68 | 工作台明确选择交付说明，重开、保留未提交输入、确认读者并单独保存题集', async (t) => {
  const { f, provider } = await creationFixture(t)
  const original = globalThis.fetch,
    seen = []
  t.mock.method(globalThis, 'fetch', (path, init) => {
    if (typeof path !== 'string' || !path.startsWith('/api/')) return original(path, init)
    seen.push(path)
    return original(f.base + path, {
      ...init,
      headers: { ...init.headers, Authorization: f.headers().Authorization },
    })
  })
  const { listPeople } = await import('../../apps/web/src/modules/settings/team/client.ts')
  const { readSamples, saveSamples } = await import('../../apps/web/src/modules/workbench/agent/client.ts')
  t.after(clearPrincipal)
  await refreshPrincipal('sales')
  const instructions = '请逐项报告已确认的可用库存。'
  const sample = { question: '没有库存数据怎么办？', contains: '无法核实' }
  provider.state.response = JSON.stringify({
    ...advice,
    instructions,
    questions: ['哪两个门店？'],
    samples: [sample],
  })
  const { creationId } = await creationCommand('start', { ...begin, goal: '每天汇总两店可用量，禁止下单' })
  await creationCommand('generate', prepare)
  await creationCommand('generate', deliver)
  const progress = await readCreation(creationId)
  assert.equal(progress.suggestions?.instructions, instructions)
  assert.deepEqual(progress.support?.samples, [sample])
  assert.equal(progress.batch, deliver.batch)
  await creationCommand('accept', { ...accept, accepted: ['title', 'prompt', 'instructions'] })
  await f.start()
  assert.deepEqual((await readCreation(creationId)).support, progress.support)
  const samples = await readSamples(agentId)
  assert.equal(samples.items.length, 0)
  const origin = { creationId, batch: progress.batch, index: 0 }
  samples.items.push({ id: 'hint', ...sample, required: false, origin })
  const command = { requestId: 'tests' }
  await assert.rejects(saveSamples(agentId, samples, { ...command, lookupOnly: true }), {
    code: 'DELIVERY_UNKNOWN',
  })
  assert.equal(await saveSamples(agentId, samples, command), 1)
  assert.equal(await saveSamples(agentId, samples, { ...command, lookupOnly: true }), 1)
  assert.deepEqual((await readSamples(agentId)).items, samples.items)
  const local = await readDraft(authoring)
  assert.ok(local.config.brief)
  assert.equal(local.config.brief.instructions, instructions)
  assert.equal(local.config.brief.schedule, 'pending')
  assert.match(local.config.brief.forbidden, /禁止下单/)
  const remote = structuredClone(local)
  remote.title = '第二窗口名称'
  await saveDraft({ ...authoring, requestId: 'other', expectedRevision: 1 }, remote)
  local.title = '未提交的手改'
  await assert.rejects(saveDraft({ ...authoring, requestId: 'first', expectedRevision: 1 }, local), {
    code: 'REVISION_CONFLICT',
  })
  assert.equal(local.title, '未提交的手改')
  const current = await readDraft(authoring)
  assert.deepEqual(current.config.brief, local.config.brief)
  const reader = (await listPeople('sales')).items.find((row) => row.actor === 'reader')
  assert.ok(reader)
  const { actor, epoch } = reader
  current.title = local.title
  current.config.brief = {
    ...current.config.brief,
    recipient: { actor, epoch },
    questions: [],
    schedule: 'manual',
    instructions: '北店和南店。' + instructions,
  }
  assert.equal(await saveDraft({ ...authoring, requestId: 'resolved', expectedRevision: 2 }, current), 3)
  assert.deepEqual((await readDraft(authoring)).config.brief?.recipient, { actor, epoch })
  assert.deepEqual((await readSamples(agentId)).items, samples.items)
  assert.equal(
    seen.some((url) => /\/api\/(run|jobs)|submit|publish/.test(url)),
    false,
  )
  assert.equal(provider.calls.length, 2)
})

import { upgradeScenario, upgradePath } from '../platform/db03-upgrades.mjs'
import {
  advanceUpgrade,
  beginUpgrade,
  ignoreUpgrade,
  listUpgrades,
  upgradeHistory,
} from '../../apps/web/src/modules/workbench/agent/upgrades.ts'

test('T71 | 工作台丢失起稿和首项回执后按操作号、批次号恢复，只创建所选的原版稿', async (t) => {
  const { f, publish } = await upgradeScenario(t, { agents: ['clerk', 'review', 'order'] })
  await publish()
  const fetchLocal = globalThis.fetch
  const lost = new Set(['start', 'advance'])
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (typeof url !== 'string' || !url.startsWith('/api/')) return fetchLocal(url, init)
    const result = await fetchLocal(f.base + url, {
      ...init,
      headers: { ...init.headers, Authorization: f.headers().Authorization },
    })
    if (url === upgradePath && result.ok && lost.delete(JSON.parse(init.body).step)) {
      await result.arrayBuffer()
      throw new TypeError('connection interrupted after commit')
    }
    return result
  })
  t.after(clearPrincipal)
  await refreshPrincipal('sales')
  const { items } = await listUpgrades()
  assert.equal(items.length, 3)
  await ignoreUpgrade(items[2].key, 'defer')
  const keys = items.slice(0, 2).map((item) => item.key)
  const requestId = 'lost-start'
  await assert.rejects(beginUpgrade(keys, requestId))
  const [pending] = await upgradeHistory({ requestId })
  assert.equal(pending.count, 2)
  assert.equal(pending.processed, 0)
  assert.deepEqual(await upgradeHistory({ requestId: 'missing' }), [])
  const { batchId } = pending
  await assert.rejects(advanceUpgrade(batchId, 0))
  clearPrincipal()
  await f.start()
  await refreshPrincipal('sales')
  assert.equal((await upgradeHistory({ batchId }))[0].processed, 1)
  const first = await advanceUpgrade(batchId, 0)
  assert.equal(first.phase, 'created')
  assert.deepEqual(await advanceUpgrade(batchId, 0), first)
  const second = await advanceUpgrade(batchId, 1)
  assert.equal(second.phase, 'created')
  assert.notEqual(first.draftId, second.draftId)
  assert.deepEqual(
    [first.agentId, second.agentId],
    keys.map((key) => key.agentId),
  )
  assert.equal((await upgradeHistory({ batchId }))[0].processed, 2)
  assert.deepEqual((await listUpgrades()).items, [])
  assert.equal(
    f.sql((db) => db.prepare("SELECT count(*) AS n FROM m_upgrade_decision WHERE phase='created'").get().n),
    2,
  )
})

test('T70 | 工作台独立核题不读取原稿，核对三页与收件回执，缺行后显式重跑，换题阻止沿用证据', async (t) => {
  const { trialFixture, expectedRows } = await import('../platform/db03-trial-check.mjs')
  const { f, provider, holdout, draft, responses, calls } = await trialFixture(t)
  const { readSamples, saveSamples } = await import('../../apps/web/src/modules/workbench/agent/client.ts')
  const { readCheck, checkBinding, checkRows } =
    await import('../../apps/web/src/modules/workbench/agent/checks.ts')
  const { trialStatus } = await import('../../apps/web/src/modules/workbench/agent/trial.ts')
  const { describeCapability } = await import('../../apps/web/src/modules/resources/catalog/client.ts')
  const { activeService } = await import('../../apps/web/src/modules/resources/mcp/client.ts')
  const routes = platformRoutes(agents)
  const original = globalThis.fetch
  const requests = []
  let actor = 'reviewer'
  t.mock.method(globalThis, 'fetch', (path, init) => {
    if (typeof path !== 'string' || !path.startsWith('/api/')) return original(path, init)
    requests.push({ path, actor })
    return original(f.base + path, {
      ...init,
      headers: { ...init.headers, Authorization: f.headers(actor).Authorization },
    })
  })
  t.after(clearPrincipal)
  await refreshPrincipal('sales')
  assert.ok(routes.resolve('agents/checks', can, 'sales'))
  assert.equal(routes.resolve('agents/edit/clerk/first', can, 'sales'), undefined)
  assert.equal(can('agents.save'), false)
  const set = await readSamples(agentId)
  const file = new File([JSON.stringify(holdout.check)], 'check.json')
  const check = await readCheck(file)
  const b = check.binding
  const item = await describeCapability({
    kind: 'tool',
    id: b.name,
    version: b.toolVersion,
    serviceId: b.serviceId,
    serviceVersion: b.version,
  })
  assert.equal(item.definition.digest, b.definitionDigest)
  assert.equal(item.access.bind, false)
  const now = await activeService(b.serviceId, b.version)
  assert.equal(now.canBind, false)
  assert.ok(
    checkBinding(
      check,
      now.tools.map((t) => ({ ...t, serviceId: now.serviceId, version: now.version })),
    ),
  )
  assert.deepEqual(
    checkRows(check).map((r) => r.suggest),
    [11, 0, 7],
  )
  set.items.push({ ...holdout, check })
  assert.equal(await saveSamples(agentId, set, { requestId: 'holdout' }), 1)
  assert.equal(
    requests.some((x) => x.path.endsWith('/draft')),
    false,
  )
  clearPrincipal()
  actor = 'admin'
  await refreshPrincipal('sales')
  assert.equal(routes.resolve('agents/checks', can, 'sales'), undefined)
  const current = await readSamples(agentId)
  assert.deepEqual(current.items, set.items)
  const spent = provider.calls.length
  const reads = calls.length
  const signal = new AbortController().signal
  const run = (requestId, lookupOnly = false) =>
    testDraft(
      {
        ...draft,
        expectedSampleRevision: current.revision,
        requestId,
        ...(lookupOnly && { lookupOnly: true }),
      },
      { sampleId: holdout.id },
      signal,
      () => {},
      true,
    )
  await assert.rejects(run('missing', true), { code: 'DELIVERY_UNKNOWN' })
  assert.equal(provider.calls.length, spent)
  responses.rows.rows.pop()
  const wrong = await run('incomplete')
  assert.equal(wrong.state, 'failed')
  assert.ok(wrong.report)
  assert.ok(wrong.report.issues.includes('MISSING'))
  assert.equal(wrong.report.deliveries, 0)
  assert.equal(wrong.report.writes, 0)
  assert.equal((await trialStatus(draft, signal)).missingRequired, 1)
  responses.rows.rows = structuredClone(expectedRows)
  const proof = await run('recheck')
  assert.equal(proof.state, 'verified')
  assert.deepEqual(proof.report, {
    traceId: proof.runId,
    sampleId: holdout.id,
    policyRevision: 1,
    requests: 3,
    pages: 3,
    rows: 3,
    deliveries: 1,
    writes: 0,
    issues: [],
  })
  assert.ok(proof.answer)
  assert.deepEqual(JSON.parse(proof.answer).rows, expectedRows)
  const delivered = () => requests.filter(({ path }) => path === '/api/v1/agents/trialReceipt').length
  assert.equal(delivered(), 2)
  assert.deepEqual(await run('recheck', true), proof)
  assert.equal(delivered(), 2)
  assert.equal(provider.calls.length - spent, 4)
  assert.equal(calls.length, reads)
  assert.equal((await trialStatus(draft, signal)).verified, true)
  assert.equal(
    await saveSamples(
      agentId,
      {
        ...current,
        items: [...current.items, { id: 'note', question: '缺项呢？', contains: '追问', required: false }],
      },
      { requestId: 'revision2' },
    ),
    2,
  )
  assert.equal((await trialStatus(draft, signal)).verified, false)
  await assert.rejects(run('stale'), { code: 'SAMPLE_SET_CHANGED' })
  await assert.rejects(run('recheck', true), { code: 'SAMPLE_SET_CHANGED' })
  assert.equal(provider.calls.length - spent, 4)
  assert.equal(
    requests.some((x) => x.path === '/api/jobs'),
    false,
  )
})

test('T67/T69 | 生成条件、交回两项确切版本，保留原需求重新匹配后才允许原稿试跑送审', async (t) => {
  const { publishInput } = await import('../authorization/onboarding.mjs')
  const { requirements } = await import('../platform/db03-dependencies.mjs')
  const { workflow, releasePermissions, prepareEnvironment } = await import('../platform/db03-journey.mjs')
  const { creationGrant } = await import('../platform/db03-creation.mjs')
  const { modelServer, prepareModel } = await import('../platform/db03-model-helper.mjs')
  const { matchCreation, readMatchingPlan } =
    await import('../../apps/web/src/modules/workbench/agent/client.ts')
  const { trialStatus } = await import('../../apps/web/src/modules/workbench/agent/trial.ts')
  /** @type {Awaited<ReturnType<typeof modelServer>> | undefined} */
  let provider
  const { f, ok } = await onboard(t, {
    business: true,
    capabilities: [...workflow, 'creation', 'capabilities', 'catalog'],
    async setup(f) {
      releasePermissions(f)
      provider = await modelServer(t, f)
      allow(f, 'admin', 'creation', 'start read revise cancel match plan generate accept')
      allow(f, 'admin', 'capabilities', 'search')
      for (const actor of ['admin', 'reader']) {
        allow(f, actor, 'creation', 'resume requestDependency')
        allow(f, actor, 'capabilities', 'describe')
      }
      allow(f, 'reader', 'creation', 'read')
      allow(f, 'reader', 'onboarding', 'verifyTools')
      allow(f, 'reader', 'enterprise', 'tools.manage')
    },
  })
  assert.ok(provider)
  await prepareModel(f)
  await prepareEnvironment(f)
  await f.ok('/api/v1/connections/grant', {
    ...creationGrant,
    requestId: 'grant-creation',
    expectedRevision: 0,
    expiresMs: Date.now() + 3600000,
  })
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (path, init) => {
    if (typeof path !== 'string' || !path.startsWith('/api/')) return original(path, init)
    return original(f.base + path, {
      ...init,
      headers: { ...init.headers, Authorization: f.headers().Authorization },
    })
  })
  t.after(clearPrincipal)
  await refreshPrincipal('sales')
  await saveDraft(
    { ...authoring, expectedRevision: 0, requestId: 'draft' },
    { title: '仓库', config: baseConfig, revision: 0 },
  )
  const { creationId } = await creationCommand('start', {
    ...begin,
    goal: '按门店和商品复核库存，给出补货建议',
    forbidden: '禁止下单',
    draft: { ...authoring, revision: 1 },
  })
  provider.state.response = JSON.stringify({
    instructions: '请按门店复核可用库存',
    requirements: { ...requirements, confirmed: false },
  })
  await creationCommand('generate', prepare)
  await creationCommand('generate', deliver)
  const proposed = (await readCreation(creationId)).support?.requirements
  assert.ok(proposed)
  assert.equal(proposed.confirmed, false)
  await creationCommand('accept', { ...accept, draftRevision: 1, accepted: ['instructions'] })
  const first = await matchCreation({
    creationId,
    requestId: 'find',
    expectedRevision: 4,
    query: '门店库存',
    maxCostE8: 100,
    requirements: { ...proposed, confirmed: true },
    needs: [{ requirementId: 'stock', expectedKind: 'skill', title: '补货计划' }],
  })
  const key = { creationId, planId: first.planId }
  const page = await dependencies(key)
  assert.ok(page.gaps && page.revision && page.requirementRevision)
  assert.deepEqual(page.gaps.map((g) => g.expectedKind).sort(), ['skill', 'tool'])
  const tickets = {}
  for (const gap of page.gaps) {
    tickets[gap.expectedKind] = await requestDependency({
      ...key,
      step: 'assign',
      requirementId: gap.requirementId,
      kind: gap.expectedKind,
      expectedRevision: page.revision,
      requirementRevision: page.requirementRevision,
      assignee: gap.expectedKind === 'skill' ? 'admin' : 'reader',
    })
  }
  const service = await ok('publishService', publishInput(await ok('verifyTools', form())))
  const tool = {
    kind: 'tool',
    serviceId: service.serviceId,
    serviceVersion: service.version,
    id: service.tools[0].name,
    version: service.tools[0].toolVersion,
  }
  await f.ok(
    request,
    {
      requestId: 'tool',
      step: 'submit',
      dependencyId: tickets.tool.dependencyId,
      expectedRevision: 1,
      ref: tool,
    },
    'reader',
  )
  /** @satisfies {import('@mira/contracts/dependencies').DependencyRef} */
  const skill = { kind: 'skill', id: 'reorder', version: 1 }
  await f.ok('/api/v1/skills/save', {
    id: skill.id,
    title: '补货计划',
    manifest: '---\nname: reorder\ndescription: 计算建议\n---\n生成建议。\n',
    files: [],
    deleted: [],
    requirements,
    requestId: 'skill',
    expectedRevision: 0,
  })
  await f.ok('/api/v1/skills/publish', { id: skill.id, expectedRevision: 1, requestId: 'publish' })
  await requestDependency({
    step: 'submit',
    dependencyId: tickets.skill.dependencyId,
    expectedRevision: 1,
    ref: skill,
  })
  clearPrincipal()
  await refreshPrincipal('sales')
  for (const kind of ['skill', 'tool']) {
    const ticket = await dependencyDetail(tickets[kind].dependencyId)
    assert.equal(ticket.check, 'confirmed')
    assert.ok(ticket.result)
    await requestDependency({
      step: 'accept',
      dependencyId: ticket.dependencyId,
      expectedRevision: ticket.revision,
      previewDigest: ticket.result.previewDigest,
    })
  }
  const progress = await readCreation(creationId)
  const originalDraft = await readDraft(authoring)
  assert.deepEqual([progress.revision, progress.draft?.revision, originalDraft.revision], [6, 4, 4])
  assert.equal(originalDraft.config.tools.length, 1)
  assert.deepEqual(originalDraft.config.skills, [{ id: skill.id, version: 1 }])
  assert.deepEqual((await dependencies(key)).gaps, [])
  const restored = await readMatchingPlan(creationId)
  assert.deepEqual(restored, first)
  const selection = { ...authoring, expectedRevision: originalDraft.revision }
  const status = () => trialStatus(selection, AbortSignal.timeout(10000))
  await assert.rejects(status(), { code: 'MATCH_PLAN_CHANGED' })
  await assert.rejects(submitDraft({ ...selection, requestId: 'stale' }, false), {
    code: 'MATCH_PLAN_CHANGED',
  })
  const next = await matchCreation({
    creationId,
    expectedRevision: progress.revision,
    requestId: 'recheck',
    query: restored.query,
    maxCostE8: restored.maxCostE8,
    requirements: restored.requirements,
    needs: restored.needs,
  })
  assert.equal(next.state, 'ready')
  assert.deepEqual(next.gaps, [])
  assert.deepEqual(next.needs, first.needs)
  assert.deepEqual(next.selections.find((s) => s.ref.kind === 'tool')?.ref, tool)
  const approved = next.selections.find((s) => s.ref.kind === 'skill')
  assert.ok(approved)
  assert.deepEqual(approved.ref, skill)
  assert.equal(approved.calls, 0)
  assert.equal(approved.costE8, 0)
  assert.deepEqual(await readDraft(authoring), originalDraft)
  assert.equal((await status()).needsTrial, true)
  provider.state.response = '库存已核对'
  const run = await testDraft(
    { ...selection, requestId: 'trial' },
    { question: '复核今日库存' },
    AbortSignal.timeout(30000),
    () => {},
  )
  assert.equal(run.state, 'verified')
  assert.equal((await status()).verified, true)
  const review = await submitDraft({ ...selection, requestId: 'submit' }, false)
  assert.ok(review.reviewId)
  assert.equal((await status()).review?.reviewId, review.reviewId)
})
