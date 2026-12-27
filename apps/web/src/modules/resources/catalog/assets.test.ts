import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assetShelf,
  readAssetList,
  readOffer,
  transferable,
  receiptVersion,
  copyScope,
  distributionIssue,
} from './assets.ts'

const published = {
  id: 'clerk',
  title: '核对',
  author: 'amy',
  revision: 2,
  state: 'published',
  digest: 'a'.repeat(64),
  imported: false,
}
const draft = { ...published, state: 'draft', revision: 4 }
test('T22 | 接收前只显示获准路径，缺失清单阻断接收，接收副本任何修订均不能再次分发', () => {
  const offer = {
    source: 'sales',
    target: 'store',
    mode: 'copy',
    title: '货品复核',
    author: 'amy',
    kind: 'skill',
    state: 'approved',
    version: 2,
    revision: 2,
    itemId: 'offer',
    digest: 'a'.repeat(64),
    localId: null,
    received: null,
    expiresMs: Date.now() + 60000,
    portable: ['references/note.md'],
  }
  assert.deepEqual(copyScope(readOffer(offer)), ['SKILL.md', 'references/note.md'])
  assert.deepEqual(copyScope(readOffer({ ...offer, portable: [] })), ['SKILL.md'])
  assert.deepEqual(copyScope(readOffer({ ...offer, kind: 'soul', portable: [] })), ['SOUL.md'])
  assert.deepEqual(copyScope(readOffer({ ...offer, mode: 'reference', portable: [] })), [])
  assert.equal(copyScope(readOffer({ ...offer, portable: undefined })), undefined)
  for (const paths of [
    ['../personal'],
    ['SKILL.md'],
    ['a.txt', 'A.txt'],
    [{ name: 'extra', body: 'hidden' }],
  ])
    assert.throws(() => readOffer({ ...offer, portable: paths }))
  assert.throws(() => readOffer({ ...offer, mode: 'reference' }))
  assert.throws(() => readOffer({ ...offer, kind: 'soul' }))
  const assets = readAssetList({
    items: [
      { ...published, imported: true },
      { ...published, imported: true, revision: 3 },
    ],
  })
  assert.equal(transferable(assets, [], 'amy', 'skill').length, 0)
  assert.match(distributionIssue(assets[0]), /副本.*不能.*请选择/)
  assert.match(distributionIssue({ ...assets[0], imported: undefined }), /刷新/)
  assert.equal(distributionIssue({ ...assets[0], imported: false }), '')
  assert.throws(() => readAssetList({ items: [{ ...published, imported: 'false' }] }))
})
test('T06 | 草稿只显示最新一份，保留每份已发布版本，旧稿不能覆盖最新修订', () => {
  const items = readAssetList({ items: [{ ...draft, revision: 3 }, published, draft] })
  const shelf = assetShelf(items)
  assert.deepEqual(shelf, [draft])
  assert.throws(() => readAssetList({ items: [published, published] }))
  assert.throws(() => readAssetList({ items: [{ ...draft, author: '' }] }))
})
test('T22 | 受控引用不能二次分发，独立副本和回源版本不混用', () => {
  const received = readOffer({
    source: 'sales',
    target: 'store',
    mode: 'reference',
    title: '核对',
    author: 'amy',
    kind: 'skill',
    state: 'approved',
    version: 3,
    revision: 2,
    itemId: 'q',
    digest: 'a'.repeat(64),
    localId: 'clerk',
    received: 'installed',
    expiresMs: Date.now() + 864000,
  })
  const source = readAssetList({ items: [published, draft] })
  assert.equal(transferable(source, [], 'amy', 'skill').length, 1)
  assert.equal(transferable(source, [], 'bob', 'skill').length, 0)
  assert.equal(transferable(source, [received], 'amy', 'skill').length, 0)
  assert.equal(receiptVersion(received), 3)
  assert.equal(receiptVersion({ ...received, mode: 'copy' }), 1)
  assert.throws(() => readOffer({ ...received, mode: 'full' }))
  assert.throws(() => readOffer({ ...received, digest: undefined }))
})

test('T60 两个入口按确切版回读，变更选择后丢弃迟到结果，拒绝多余字段', async (t) => {
  const { effectScope, ref } = await import('vue')
  const { useCapability } = await import('./composables/useCapability.ts')
  const { describeCapability } = await import('./client.ts')
  const first = { kind: 'skill', id: 'apply', version: 1 } as const
  const second = { ...first, version: 2 }
  const detail = {
    capabilityId: 'f'.repeat(64),
    ref: first,
    definition: { title: '申请说明', digest: 'a'.repeat(64) },
    description: { title: '申请说明', revision: 1 },
    access: { path: 'local', bind: true, request: false, copy: false },
  }
  let complete!: (value: Response) => void
  const pending = new Promise<Response>((resolve) => {
    complete = resolve
  })
  const replies = [
    pending,
    Response.json({ ...detail, ref: second }),
    Response.json(detail),
    Response.json({ ...detail, raw: 'private' }),
  ]
  const sent: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    sent.push([url, JSON.parse(String(init.body))])
    return replies.shift()
  })
  const scope = effectScope()
  t.after(() => scope.stop())
  const version = ref(1)
  const preview = scope.run(() => useCapability(() => ({ ...first, version: version.value })))!
  const loading = preview.inspect()
  version.value = 2
  assert.equal(preview.busy.value, false)
  await preview.inspect()
  assert.deepEqual(preview.detail.value?.ref, second)
  complete(Response.json(detail))
  await loading
  assert.deepEqual(preview.detail.value?.ref, second)
  version.value = 1
  assert.equal(preview.detail.value, undefined)
  await assert.rejects(describeCapability(second), /摘要/)
  await assert.rejects(describeCapability(first), /摘要/)
  assert.deepEqual(
    sent,
    [first, second, second, first].map((item) => ['/api/v1/capabilities/describe', item]),
  )
})
