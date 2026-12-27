import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isCapabilityRef,
  isCapabilityDescription,
  isCapabilityPage,
  isSearchQuery,
  type SearchQuery,
} from './capabilities.ts'

test('T60 准入按唯一版本路径校验，禁止正文、凭据、授权串用和服务当工具', () => {
  const ref = { kind: 'skill', itemId: 'offer', version: 1 } as const
  const definition = { title: '门店盘点', digest: 'd'.repeat(64) }
  const description = { title: definition.title, revision: 1 }
  const access = { path: 'reference', bind: false, request: true, copy: false }
  const value = { capabilityId: '1'.repeat(64), ref, definition, description, access }
  assert.ok(isCapabilityDescription(value, ref))
  for (const extra of [
    { id: 'asset' },
    { tenant: 'south' },
    { source: 'foreign' },
    { version: 0 },
    { basisId: 'other' },
  ])
    assert.equal(isCapabilityRef({ ...ref, ...extra }), false)
  for (const change of [
    { ref: { ...ref, version: 2 } },
    { definition: { ...definition, files: ['secret'] } },
    { description: { ...description, action: 'order' } },
    { access: { ...access, copy: true } },
    { access: { ...access, bind: true } },
    { capabilityId: 'unknown' },
  ])
    assert.equal(isCapabilityDescription({ ...value, ...change }, ref), false)
  const service = { kind: 'service', id: 'service', version: 1 } as const
  const gateway = {
    ...value,
    ref: service,
    access: { ...access, path: 'gateway', bind: true, request: false },
  }
  assert.equal(isCapabilityDescription(gateway, service), false)
  const tool = { kind: 'tool', id: 'stock', version: 3, serviceId: 'service', serviceVersion: 1 } as const
  assert.ok(isCapabilityRef(tool))
  assert.equal(isCapabilityRef({ ...tool, serviceVersion: undefined }), false)
  assert.equal(isCapabilityDescription({ ...gateway, ref: tool }, tool), false)
  assert.ok(
    isCapabilityDescription(
      {
        ...gateway,
        ref: tool,
        definition: { ...definition, action: 'stock.read', effect: 'read', fields: ['sku'] },
      },
      tool,
    ),
  )
})

test('T63 搜索每页按本次用途和类型校验，不接受跨路径、重复资源、附带正文或不可用游标', () => {
  const request: SearchQuery = {
    requestId: 'page-1',
    purpose: 'author',
    query: '门店现货',
    kind: 'skill',
    pageSize: 1,
  }
  assert.equal(isSearchQuery(request), true)
  assert.equal(
    isSearchQuery({ ...request, query: '货'.repeat(200), pageSize: 100, cursor: 'x'.repeat(4096) }),
    true,
  )
  for (const change of [
    { query: ' 门店' },
    { query: '库存 ' },
    { query: '' },
    { query: 'a'.repeat(201) },
    { pageSize: 101 },
    { pageSize: 0 },
    { pageSize: 1.5 },
    { cursor: '' },
    { cursor: 'x'.repeat(4097) },
    { purpose: 'execute' },
    { kind: 'raw' },
    { tenant: 'other' },
  ])
    assert.equal(isSearchQuery({ ...request, ...change }), false)
  const item = {
    capabilityId: 'a'.repeat(64),
    ref: { kind: 'skill', itemId: 'offer', version: 2 },
    definition: { title: '当前库存', digest: 'd'.repeat(64) },
    description: { title: '门店现货', revision: 1 },
    access: { path: 'reference', bind: false, request: true, copy: false },
  }
  const page = {
    items: [item],
    total: 2,
    coverage: 'partial',
    questions: ['需要可用量还是账面余额？'],
    next: 'b',
  }
  assert.ok(isCapabilityPage(page, request))
  assert.ok(isCapabilityPage({ items: [], total: 0, coverage: 'complete', questions: [] }, request))
  assert.equal(isCapabilityPage(page, { ...request, cursor: 'b' }), false)
  assert.equal(isCapabilityPage(page, { ...request, kind: 'soul' }), false)
  for (const change of [
    { items: [{ ...item, definition: { ...item.definition, code: 'private' } }] },
    { items: [item, item] },
    { items: [{ ...item, ref: { ...item.ref, id: 'other' } }] },
    { total: 0 },
    { total: 1.3 },
    { next: '' },
    { items: [] },
    { questions: [1] },
    { coverage: 'unknown' },
    { debug: 'source' },
  ])
    assert.equal(isCapabilityPage({ ...page, ...change }, { ...request, pageSize: 2 }), false)
})
