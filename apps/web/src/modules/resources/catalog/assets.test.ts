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
