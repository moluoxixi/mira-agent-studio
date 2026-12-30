import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { useOperation } from '../../../src/composables/useOperation.ts'
import * as platform from '../../../src/utils/request/platform.ts'
import * as manifest from '../../../src/modules/resources/authoring/manifest.ts'
import { toolLabel } from '../../../src/modules/workbench/tasks/status.ts'
import { useExpiration } from '../../../src/modules/resources/authoring/composables/useExpiration.ts'
import { usePublishedSite } from '../../../src/modules/resources/authoring/composables/usePublishedSite.ts'
import { renderView } from '../../helpers/vue.ts'
import { visit } from '../../helpers/studio.ts'

function siteDesk(t: TestContext, tasks: object[] = [], titles = new Map<string, string>()) {
  const { mount, imports, read, browser } = visit(t, 'authoring')
  Object.assign(browser, { confirm: () => true })
  const base = 'modules/resources/authoring/'
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = platform
  imports['modules/workbench/agent/public'] = { availableAgentTitles: async () => titles }
  imports['modules/workbench/tasks/public'] = { platformJobs: async () => tasks, toolLabel }
  const env = 'modules/settings/environments/'
  imports[env + 'suite'] = read(env + 'suite.ts')
  imports[env + 'public'] = read(env + 'client.ts')
  imports[base + 'manifest'] = manifest
  imports[base + 'client'] = read(base + 'client.ts')
  imports[base + 'composables/useExpiration'] = { useExpiration }
  imports[base + 'composables/usePublishedSite'] = { usePublishedSite }
  imports[base + 'composables/useResourceAction'] = read(base + 'composables/useResourceAction.ts')
  return (props = {}) => mount(base + 'pages/platform/SiteDesk', props)
}

test('网页来源按当前授权显示助手名、任务用途与原号，无法匹配时保留助手编号', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [] }))
  const task = {
    jobId: 'first',
    agentId: 'clerk',
    basisId: 'shop',
    state: 'succeeded',
    version: 1,
    updatedMs: 1,
    round: 2,
  }
  const tasks = [
    { ...task, tool: 'stock_lookup' },
    { ...task, jobId: 'second', basisId: 'older' },
    { ...task, jobId: 'unavailable', state: 'failed' },
  ]
  const page = await siteDesk(t, tasks, new Map([['shop', '门店助手']]))()
  await page.compose()
  assert.equal(page.jobs.value.length, 2)
  assert.match(page.jobLabel(page.selectedJob.value), /^门店助手 · 查询库存 .*first$/)
  assert.match(page.jobLabel(page.jobs.value[1]), /^clerk · 对话 .*second$/)
})

test('T16 · 网页编辑按已发布的绑定选择环境，不读取运行组合详情', async (t) => {
  const requests: unknown[] = []
  const item = { environmentId: 'stock', suiteId: 'E3', revision: 1 }
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/list')) return Response.json({ items: [] })
    requests.push([path, JSON.parse(String(init.body))])
    return Response.json({ rehearsal: true, bindings: [item] })
  })
  const page = await siteDesk(t)()
  await page.edit()
  assert.deepEqual(requests, [['/api/v1/environments/catalog', { view: 'bindings' }]])
  assert.equal(page.env.value, item.environmentId)
})

test('T16 · 访问者查询只在外框显示库存，伪造跨窗请求和撤回后的旧消息均不得取得页面', async (t) => {
  platform.principal.value = {
    tenant: 'north',
    actor: 'visitor',
    space: 'sales',
    node: false,
    identityEpoch: 1,
    permissions: ['sites.list', 'sites.read', 'sites.query', 'enterprise.read'],
  }
  t.after(() => {
    platform.principal.value = null
  })
  const live = {
    siteId: 'stock',
    sku: 'MILK-01',
    version: 2,
    liveVersion: 2,
    title: '库存',
    state: 'published',
  }
  const html =
    '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">\n' +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; frame-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'\">\n" +
    '<h1>门店库存</h1>'
  let withdrawn = false
  const reads: unknown[] = []
  let htmlDigest = createHash('sha256').update(html).digest('hex')
  const queries: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body))
    if (path.endsWith('/list')) return Response.json({ items: [live] })
    if (path.endsWith('/read')) {
      reads.push(body)
      if (withdrawn) return Response.json({ code: 'NOT_VISIBLE' }, { status: 404 })
      return Response.json(body.checkOnly ? { ...live, htmlDigest } : { ...live, html })
    }
    assert.equal(path, '/api/v1/sites/query')
    queries.push(body)
    if (queries.length === 1) throw new TypeError('offline')
    if (queries.length === 2) return Response.json({ code: 'DELIVERY_UNKNOWN' }, { status: 409 })
    if (queries.length === 3) return Response.json({ sku: 'OTHER', quantity: 7 })
    if (queries.length === 5) return Response.json({ code: 'SITE_QUERY_FAILED' }, { status: 409 })
    return Response.json({ sku: live.sku, quantity: 731 })
  })
  const page = await siteDesk(t)({ siteId: live.siteId, version: live.version })
  assert.equal(page.frame.value.html, html)
  await page.recheck()
  assert.equal(page.frame.value.html, html)
  assert.deepEqual(reads, [
    { siteId: live.siteId, version: live.version },
    { siteId: live.siteId, version: live.version, checkOnly: true },
  ])
  assert.equal(queries.length, 0)
  await page.query()
  assert.ok(page.op.key)
  const original = { requestId: page.op.key, siteId: 'stock', version: 2, fields: ['sku', 'quantity'] }
  assert.deepEqual(queries, [original])
  await page.op.retry()
  assert.equal(page.op.key, original.requestId)
  assert.equal(page.stock.value, undefined)
  await page.op.retry()
  assert.equal(page.op.key, original.requestId)
  assert.equal(page.stock.value, undefined)
  await page.op.retry()
  assert.deepEqual(queries.slice(1), Array(3).fill({ ...original, lookupOnly: true }))
  assert.equal(page.op.key, undefined)
  assert.equal(page.stock.value.quantity, 731)
  const delivered: string[] = []
  const port = { postMessage: (content: string) => delivered.push(content), close: () => {} }
  page.previewWindow.value = { contentWindow: new EventTarget() }
  const source = page.previewWindow.value.contentWindow
  const event = { source, origin: 'null', data: page.previewDocument.value.nonce, ports: [port] }
  for (const change of [
    { source: {} },
    { origin: 'http://localhost' },
    { data: 'old' },
    { ports: [port, port] },
  ])
    page.deliverPage({ ...event, ...change })
  assert.deepEqual(delivered, [])
  page.deliverPage(event)
  assert.deepEqual(delivered, [html])
  await page.query()
  assert.equal(page.op.key, undefined)
  assert.equal(page.stock.value, undefined)
  assert.ok(page.frame.value)
  assert.match(page.op.error, /库存查询.*失败/)
  assert.notEqual(queries.at(-1)?.requestId, original.requestId)
  withdrawn = true
  await page.recheck()
  assert.equal(page.stock.value, undefined)
  assert.equal(page.frame.value, undefined)
  page.deliverPage(event)
  assert.deepEqual(delivered, [html])
  assert.equal(queries.length, 5)
  withdrawn = false
  const stale = await siteDesk(t)({ siteId: live.siteId, version: live.version })
  assert.equal(stale.frame.value.html, html)
  htmlDigest = '0'.repeat(64)
  await stale.recheck()
  assert.equal(stale.frame.value, undefined)
})

test('T16/T34 · 网页写入未确认时按原号和原文查回执，未受理保持待核', async (t) => {
  const site = { siteId: 'a', title: '盘点', sku: 'SKU1', version: 2, revision: 4, state: 'draft' }
  const attempts: { path: string; body: Record<string, unknown> }[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path.endsWith('/list')) return Response.json({ items: [site] })
    attempts.push({ path, body: JSON.parse(String(options.body)) })
    if (attempts.length === 1) throw new TypeError('offline')
    if (attempts.length === 3) return Response.json({})
    return Response.json({ code: 'DELIVERY_UNKNOWN' }, { status: 409 })
  })
  const mount = siteDesk(t)
  for (const operation of [
    'sites/saveDraft',
    'sites/preview',
    'sites/publish',
    'sites/review',
    'sites/withdraw',
    'siteedit/aiEdit',
    'siteedit/saveDraft',
    'siteedit/restoreAsDraft',
  ] as const) {
    const page = await mount()
    attempts.length = 0
    const actions = {
      'sites/saveDraft': () => {
        page.form.value = { title: site.title, sku: site.sku, jobId: 'job', html: '<p>示例</p>' }
        return page.save()
      },
      'sites/preview': () => page.preview(site),
      'sites/publish': () => page.publication(site),
      'sites/review': () => page.publication(site, false),
      'sites/withdraw': () => page.withdraw(site),
      'siteedit/aiEdit': () => {
        page.instruction.value = '修改标题'
        page.environments.value = [{ environmentId: 'space' }]
        page.env.value = 'space'
        page.models.value = [{ id: 'model', version: 1 }]
        return page.generate(site)
      },
      'siteedit/saveDraft': () => {
        assert.equal(page.op.retry(), undefined)
        assert.equal(page.commit(site), undefined)
        assert.equal(attempts.length, 0)
        page.candidate.value = { editId: 'proposal', expiresAt: Date.now() + 60000 }
        return page.commit(site)
      },
      'siteedit/restoreAsDraft': () => page.restore(site),
    }
    await actions[operation]()
    assert.equal(attempts.length, 1, operation)
    const [{ path, body }] = attempts
    assert.equal(path, '/api/v1/' + operation)
    assert.ok(body.requestId)
    assert.equal('lookupOnly' in body, false)
    await page.op.retry()
    assert.deepEqual(attempts[1], { path, body: { ...body, lookupOnly: true } })
    assert.equal(page.op.key, body.requestId)
    assert.equal(page.op.success, '')
    await page.op.retry()
    assert.equal(page.op.key, body.requestId, operation)
    assert.deepEqual(attempts[2], attempts[1])
    assert.equal(page.op.success, '')
    page.unmount()
  }
})

test('T16 · 新建网页仅接受本次首版草稿的回执，查单保留原稿与原号', async (t) => {
  const form = { title: '销量', jobId: 'source', html: '<p>看板</p>', sku: 'SKU1' }
  const saved = {
    title: form.title,
    sku: form.sku,
    jobId: form.jobId,
    siteId: 'one',
    version: 1,
    revision: 1,
    state: 'draft',
  }
  const replies = [
    {},
    { ...saved, revision: 2 },
    { ...saved, jobId: 'other' },
    { ...saved, state: 'pending' },
    saved,
  ]
  const writes: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/list')) return Response.json({ items: [] })
    assert.equal(path, '/api/v1/sites/saveDraft')
    writes.push(JSON.parse(String(init.body)))
    return Response.json(replies.shift())
  })
  const page = await siteDesk(t)()
  page.form.value = { ...form }
  await page.save()
  const id = page.op.key
  assert.ok(id)
  const formView = renderView('modules/resources/authoring/pages/platform/SiteDesk', page)
  const locked = await formView()
  assert.doesNotMatch(locked, /<BaseSelect\b/)
  assert.ok(locked.includes(form.jobId) && locked.includes(page.op.reason))
  assert.ok(!('lookupOnly' in writes[0]))
  for (let i = 1; i <= 4; i++) {
    assert.deepEqual(page.form.value, form)
    assert.equal(page.op.key, id)
    await page.op.retry()
    assert.deepEqual(writes[i], { ...writes[0], lookupOnly: true })
  }
  assert.equal(page.op.key, undefined)
  assert.deepEqual(page.selected.value, saved)
  assert.equal(page.form.value, undefined)
})
