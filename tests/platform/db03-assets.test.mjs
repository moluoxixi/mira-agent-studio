import assert from 'node:assert/strict'
import { test } from 'node:test'
import { db03Fixture } from './db03-fixture.mjs'

const capabilities = ['access', 'content']
const manifest = '---\nname: stock\ndescription: 数量复核\n---\n核对台账\n'
const draft = {
  requestId: 'keep',
  id: 'stock',
  title: '复核',
  expectedRevision: 0,
  manifest,
  files: [
    { name: 'assets/templates/spec.csv', text: 'one' },
    { name: 'references/note.md', text: '提示' },
  ],
  deleted: [],
}

test('T06 | atomic edits, consumed revisions, immutable files and restricted source', async (t) => {
  const f = await db03Fixture(t, { capabilities })
  await f.start()
  const skills = '/api/v1/skills/'
  const first = await f.ok(skills + 'save', draft)
  assert.equal(first.revision, 1)
  assert.deepEqual(await f.ok(skills + 'save', draft), first)
  await f.reject(409, 'REVISION_CONFLICT', skills + 'save', { ...draft, requestId: 'late' })
  const publish = { requestId: 'release', id: draft.id, expectedRevision: 1 }
  const version = await f.ok(skills + 'publish', publish)
  assert.equal(version.version, 1)
  await f.reject(409, 'REVISION_CONFLICT', skills + 'publish', { ...publish, requestId: 'again' })
  const next = { ...draft, expectedRevision: 1, requestId: 'edit', files: [{ name: '../x', text: 'two' }] }
  await f.reject(400, 'INVALID_REQUEST', skills + 'save', next)
  assert.equal((await f.ok(skills + 'read', { id: draft.id, version: 1 })).files.length, 2)
  await f.ok(skills + 'save', { ...next, files: [], deleted: ['assets/templates/spec.csv'] })
  await f.ok(skills + 'publish', { ...publish, requestId: 'release2', expectedRevision: 2 })
  const delta = await f.ok(skills + 'diff', { id: draft.id, before: 1, after: 2 })
  assert.deepEqual(delta.removed, ['assets/templates/spec.csv'])
  await f.stop()
  await f.start()
  const old = await f.ok(skills + 'export', { id: draft.id, version: 1 })
  assert.equal(old.manifest, manifest)
  assert.equal(old.files.length, 2)
  await f.reject(403, 'FORBIDDEN', skills + 'export', { id: draft.id, version: 2 }, 'reader')
  const soul = {
    requestId: 'import',
    id: 'judge',
    title: '复核员',
    expectedRevision: 0,
    body: '# 角色\r\n复核\t\n',
    overwrite: false,
  }
  await f.ok('/api/v1/souls/import', soul)
  await f.reject(409, 'OVERWRITE_REQUIRED', '/api/v1/souls/import', {
    ...soul,
    requestId: 'importAgain',
    expectedRevision: 1,
  })
  await f.ok('/api/v1/souls/publish', { requestId: 'publishSoul', id: 'judge', expectedRevision: 1 })
  assert.equal((await f.ok('/api/v1/souls/list', {})).items[0].imported, false)
  assert.equal((await f.ok('/api/v1/souls/export', { id: 'judge', version: 1 })).body, soul.body)
})

test('T22 | independent review, no indirect export, one portable copy, withdrawal cuts only live references', async (t) => {
  const f = await db03Fixture(t, { capabilities })
  await f.start()
  const base = '/api/v1/catalog/'
  await f.ok('/api/v1/skills/save', draft)
  await f.ok('/api/v1/skills/publish', { requestId: 'original', id: draft.id, expectedRevision: 1 })
  assert.equal((await f.ok('/api/v1/skills/list', {})).items[0].imported, false)
  const listing = async (id, space) =>
    (await f.ok(base + 'list', {}, 'admin', space)).items.find((row) => row.itemId === id)
  for (const mode of ['reference', 'copy', 'shared']) {
    const submit = {
      kind: 'skill',
      id: draft.id,
      version: 1,
      mode,
      target: 'store',
      expiresMs: Date.now() + 600000,
      expectedRevision: 0,
      requestId: mode,
      portable: mode === 'copy' ? ['references/note.md'] : [],
    }
    const { itemId, digest } = await f.ok(base + 'submit', submit)
    assert.deepEqual((await listing(itemId, 'sales')).portable, submit.portable)
    assert.equal(await listing(itemId, 'store'), undefined)
    const review = { itemId, digest, decision: 'approved', expectedRevision: 1, requestId: mode }
    await f.reject(403, 'FORBIDDEN', base + 'review', review)
    await f.ok(base + 'review', review, 'reviewer')
    const preview = await listing(itemId, 'store')
    assert.deepEqual(preview.portable, submit.portable)
    assert.doesNotMatch(JSON.stringify(preview), /spec\.csv|提示|portable_id|核对台账/)
    const receive = { requestId: mode, itemId, digest, expectedRevision: 2 }
    await f.reject(403, 'FORBIDDEN', base + 'accept', receive)
    await f.reject(404, 'NOT_VISIBLE', base + 'accept', receive, 'southAdmin', 'store')
    const installed = await f.ok(base + 'accept', receive, 'admin', 'store')
    assert.deepEqual(
      await f.ok(base + 'accept', { ...receive, requestId: mode + '2' }, 'admin', 'store'),
      installed,
    )
    const binding = { id: installed.localId, version: 1 }
    const resolve = { ...binding, kind: 'skill' }
    assert.equal((await f.ok(base + 'resolve', resolve, 'admin', 'store')).version, 1)
    await f.reject(
      403,
      'FORBIDDEN',
      base + 'submit',
      { ...submit, id: binding.id, requestId: mode + '3' },
      'admin',
      'store',
    )
    if (mode !== 'copy')
      await f.reject(404, 'NOT_VISIBLE', '/api/v1/skills/export', binding, 'admin', 'store')
    await f.ok(base + 'withdraw', { requestId: mode, itemId, expectedRevision: 2 })
    assert.deepEqual((await listing(itemId, 'store')).portable, submit.portable)
    if (mode !== 'copy') {
      await f.reject(403, 'FORBIDDEN', base + 'resolve', resolve, 'admin', 'store')
    } else {
      const own = await f.ok('/api/v1/skills/read', binding, 'admin', 'store')
      assert.deepEqual(own.files, [draft.files[1]])
      await f.ok(
        '/api/v1/skills/save',
        { ...draft, id: binding.id, expectedRevision: 1, requestId: 'editCopy', files: [] },
        'admin',
        'store',
      )
      const versions = (await f.ok('/api/v1/skills/list', {}, 'admin', 'store')).items.filter(
        (row) => row.id === binding.id,
      )
      assert.deepEqual(
        versions.map((row) => row.imported),
        [true, true],
      )
    }
  }
})
