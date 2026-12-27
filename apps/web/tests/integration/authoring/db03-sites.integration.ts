import assert from 'node:assert/strict'
import test from 'node:test'
import { useOperation } from '../../../src/composables/useOperation.ts'
import * as platform from '../../../src/utils/request/platform.ts'
import * as manifest from '../../../src/modules/resources/authoring/manifest.ts'
import { useExpiration } from '../../../src/modules/resources/authoring/composables/useExpiration.ts'
import { usePublishedSite } from '../../../src/modules/resources/authoring/composables/usePublishedSite.ts'
import { visit } from '../../helpers/studio.ts'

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
  let queries = 0
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body))
    if (path.endsWith('/list')) return Response.json({ items: [live] })
    if (path.endsWith('/read')) {
      assert.deepEqual(body, { siteId: live.siteId, version: live.version })
      return withdrawn
        ? Response.json({ code: 'NOT_VISIBLE' }, { status: 404 })
        : Response.json({ ...live, html })
    }
    assert.equal(path, '/api/v1/sites/query')
    assert.ok(body.requestId)
    assert.deepEqual(body, {
      requestId: body.requestId,
      siteId: 'stock',
      version: 2,
      fields: ['sku', 'quantity'],
    })
    queries++
    return Response.json({ sku: live.sku, quantity: 731 })
  })
  const { mount, imports, read } = visit(t, 'authoring/stock/2', {})
  const base = 'modules/resources/authoring/'
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = platform
  imports[base + 'manifest'] = manifest
  imports[base + 'client'] = read(base + 'client.ts')
  imports[base + 'composables/useExpiration'] = { useExpiration }
  imports[base + 'composables/usePublishedSite'] = { usePublishedSite }
  imports[base + 'composables/useResourceAction'] = read(base + 'composables/useResourceAction.ts')
  const page = await mount(base + 'pages/platform/SiteDesk', { siteId: live.siteId, version: live.version })
  assert.equal(page.frame.value.html, html)
  assert.equal(queries, 0)
  await page.query()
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
  withdrawn = true
  await page.recheck()
  assert.equal(page.stock.value, undefined)
  assert.equal(page.frame.value, undefined)
  page.deliverPage(event)
  assert.deepEqual(delivered, [html])
  assert.equal(queries, 1)
})
