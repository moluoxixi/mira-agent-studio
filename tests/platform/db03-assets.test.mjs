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
  requirements: { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items: [] },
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
  const check = { ...draft, lookupOnly: true }
  await f.reject(409, 'DELIVERY_UNKNOWN', skills + 'save', check)
  await f.reject(400, 'INVALID_REQUEST', skills + 'save', { ...check, lookupOnly: false })
  assert.deepEqual((await f.ok(skills + 'list')).items, [])
  const first = await f.ok(skills + 'save', draft)
  assert.deepEqual(await f.ok(skills + 'save', check), first)
  await f.reject(409, 'SUBMISSION_CONFLICT', skills + 'save', { ...check, title: '另一份' })
  await f.reject(409, 'SUBMISSION_CONFLICT', skills + 'save', check, 'admin', 'store')
  await f.reject(403, 'FORBIDDEN', skills + 'save', check, 'reader')
  assert.equal(first.revision, 1)
  assert.deepEqual(await f.ok(skills + 'save', draft), first)
  await f.reject(409, 'REVISION_CONFLICT', skills + 'save', { ...draft, requestId: 'late' })
  const publish = { requestId: 'release', id: draft.id, expectedRevision: 1 }
  await f.reject(409, 'DELIVERY_UNKNOWN', skills + 'publish', { ...publish, lookupOnly: true })
  const version = await f.ok(skills + 'publish', publish)
  assert.deepEqual(await f.ok(skills + 'publish', { ...publish, lookupOnly: true }), version)
  assert.equal(version.version, 1)
  await f.reject(409, 'REVISION_CONFLICT', skills + 'publish', { ...publish, requestId: 'again' })
  const next = { ...draft, expectedRevision: 1, requestId: 'edit', files: [{ name: '../x', text: 'two' }] }
  await f.reject(400, 'INVALID_REQUEST', skills + 'save', next)
  assert.equal((await f.ok(skills + 'read', { id: draft.id, version: 1 })).files.length, 2)
  const names = { id: draft.id, version: 1, view: 'files' }
  assert.deepEqual(await f.ok(skills + 'read', names), {
    revision: 1,
    state: 'published',
    files: draft.files.map(({ name }) => ({ name })),
  })
  await f.reject(400, 'INVALID_REQUEST', skills + 'read', { ...names, view: 'other' })
  await f.reject(403, 'FORBIDDEN', skills + 'read', names, 'reader')
  await f.reject(404, 'NOT_VISIBLE', skills + 'read', names, 'admin', 'store')
  await f.reject(404, 'NOT_VISIBLE', skills + 'read', names, 'southAdmin')
  await f.ok(skills + 'save', { ...next, files: [], deleted: ['assets/templates/spec.csv'] })
  await f.ok(skills + 'publish', { ...publish, requestId: 'release2', expectedRevision: 2 })
  const delta = await f.ok(skills + 'diff', { id: draft.id, before: 1, after: 2 })
  assert.deepEqual(delta.removed, ['assets/templates/spec.csv'])
  await f.stop()
  await f.start()
  assert.deepEqual(await f.ok(skills + 'save', check), first)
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
  const checkImport = { ...soul, lookupOnly: true }
  await f.reject(409, 'DELIVERY_UNKNOWN', '/api/v1/souls/import', checkImport)
  const imported = await f.ok('/api/v1/souls/import', soul)
  assert.deepEqual(await f.ok('/api/v1/souls/import', checkImport), imported)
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
  const listing = async (itemId, space) =>
    (await f.ok(base + 'list', { itemId }, 'admin', space)).items.find((row) => row.itemId === itemId)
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
    const lookup = { ...submit, lookupOnly: true }
    await f.reject(409, 'DELIVERY_UNKNOWN', base + 'submit', lookup)
    const receipt = await f.ok(base + 'submit', submit)
    const { itemId, digest } = receipt
    assert.deepEqual(await f.ok(base + 'submit', lookup), receipt)
    await f.reject(409, 'SUBMISSION_CONFLICT', base + 'submit', { ...lookup, version: 2 })
    assert.deepEqual((await listing(itemId, 'sales')).portable, submit.portable)
    assert.equal(await listing(itemId, 'store'), undefined)
    const review = { itemId, digest, decision: 'approved', expectedRevision: 1, requestId: mode }
    await f.reject(403, 'FORBIDDEN', base + 'review', review)
    const checked = { ...review, lookupOnly: true }
    await f.reject(409, 'DELIVERY_UNKNOWN', base + 'review', checked, 'reviewer')
    const approved = await f.ok(base + 'review', review, 'reviewer')
    assert.deepEqual(await f.ok(base + 'review', checked, 'reviewer'), approved)
    const preview = await listing(itemId, 'store')
    assert.deepEqual(preview.portable, submit.portable)
    assert.doesNotMatch(JSON.stringify(preview), /spec\.csv|提示|portable_id|核对台账/)
    const receive = { requestId: mode, itemId, digest, expectedRevision: 2 }
    await f.reject(403, 'FORBIDDEN', base + 'accept', receive)
    await f.reject(404, 'NOT_VISIBLE', base + 'accept', receive, 'southAdmin', 'store')
    const checkReceive = { ...receive, lookupOnly: true }
    await f.reject(409, 'DELIVERY_UNKNOWN', base + 'accept', checkReceive, 'admin', 'store')
    const installed = await f.ok(base + 'accept', receive, 'admin', 'store')
    assert.deepEqual(await f.ok(base + 'accept', checkReceive, 'admin', 'store'), installed)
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
    const withdraw = { requestId: mode, itemId, expectedRevision: 2 }
    const checkWithdraw = { ...withdraw, lookupOnly: true }
    await f.reject(409, 'DELIVERY_UNKNOWN', base + 'withdraw', checkWithdraw)
    const withdrawn = await f.ok(base + 'withdraw', withdraw)
    assert.deepEqual(await f.ok(base + 'withdraw', checkWithdraw), withdrawn)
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

test('T22 | 分发清单同时间翻页、单项可见范围和按需核对复制文件', async (t) => {
  const f = await db03Fixture(t, { capabilities })
  await f.start()
  await f.ok('/api/v1/skills/save', draft)
  await f.ok('/api/v1/skills/publish', { requestId: 'original', id: draft.id, expectedRevision: 1 })
  const ids = []
  const list = '/api/v1/catalog/list'
  const portable = ['references/note.md']
  for (let i = 0; i < 51; i++) {
    const { itemId } = await f.ok('/api/v1/catalog/submit', {
      kind: 'skill',
      id: draft.id,
      version: 1,
      mode: 'copy',
      target: 'store',
      expiresMs: Date.now() + 600000,
      expectedRevision: 0,
      requestId: 'offer' + i,
      portable,
    })
    ids.push(itemId)
  }
  f.sql((db) => db.exec("UPDATE m_review_request SET submitted_ms = 1000 WHERE tenant_id='north'"), false)
  const page = await f.ok(list, { view: 'review' }, 'reviewer')
  assert.deepEqual(page.totals, { inbound: 0, sent: 51, pending: 51 })
  assert.equal(page.items.length, 50)
  assert.equal(page.next, page.items[49].itemId)
  assert.ok(page.items.every((item) => !('portable' in item) && !('submitted_ms' in item)))
  const rest = await f.ok(list, { view: 'review', after: page.next }, 'reviewer')
  assert.equal(rest.next, undefined)
  assert.deepEqual(
    [...page.items, ...rest.items].map((item) => item.itemId),
    ids.sort(),
  )
  const itemId = rest.items[0].itemId
  assert.deepEqual((await f.ok(list, { itemId }, 'reviewer')).items, [{ ...rest.items[0], portable }])
  assert.deepEqual((await f.ok(list, { view: 'out' })).items, page.items)
  assert.deepEqual((await f.ok(list, { view: 'in' })).items, [])
  assert.deepEqual(await f.ok(list, { view: 'in' }, 'admin', 'store'), {
    items: [],
    totals: { inbound: 0, sent: 0, pending: 0 },
  })
  assert.deepEqual(await f.ok(list, { itemId }, 'admin', 'store'), { items: [] })
  assert.deepEqual(await f.ok(list, { itemId }, 'southAdmin'), { items: [] })
  await f.reject(403, 'FORBIDDEN', list, { itemId }, 'reader')
  await f.reject(404, 'NOT_VISIBLE', list, { view: 'in', after: page.next }, 'admin', 'store')
  await f.reject(400, 'INVALID_REQUEST', list, { itemId, view: 'out' })
  await f.reject(400, 'INVALID_REQUEST', list, { view: 'received' })
})

test('T60 | 按确切版披露，草稿不入目录，跨域授权及获准副本各自核验', async (t) => {
  const describe = '/api/v1/capabilities/describe'
  const ref = { kind: 'skill', id: draft.id, version: 1 }
  const install = async () => {
    const f = await db03Fixture(t, { capabilities: [...capabilities, 'capabilities'] })
    for (const user of f.config.tenants[0].members.slice(0, 2)) user.permissions.push('capabilities.describe')
    await f.start()
    await f.ok('/api/v1/skills/save', draft)
    await f.reject(404, 'NOT_VISIBLE', describe, ref)
    const input = { requestId: 'release', id: draft.id, expectedRevision: 1 }
    const published = await f.ok('/api/v1/skills/publish', input)
    await f.ok('/api/v1/skills/publish', input)
    const detail = await f.ok(describe, ref)
    assert.deepEqual(detail.definition, { title: draft.title, digest: published.digest })
    assert.deepEqual(detail.ref, ref)
    assert.equal(detail.access.path, 'local')
    assert.doesNotMatch(JSON.stringify(detail), /台账|提示|spec\.csv|manifest|files|content_id/)
    assert.equal(
      f.sql((db) => db.prepare('SELECT count(*) n FROM m_capability_event').get().n),
      1,
    )
    return { f, detail }
  }
  const { f, detail } = await install()
  const other = await install()
  assert.notEqual(other.detail.capabilityId, detail.capabilityId)
  await f.reject(404, 'NOT_VISIBLE', describe, ref, 'reader')
  await f.reject(404, 'NOT_VISIBLE', describe, ref, 'admin', 'store')
  await f.reject(400, 'INVALID_REQUEST', describe, {
    ...ref,
    sourceInstallation: other.f.config.installationId,
  })
  await f.reject(400, 'INVALID_REQUEST', describe, { ...ref, itemId: 'forged' })
  await f.ok('/api/v1/souls/save', {
    id: 'judge',
    title: '复核员',
    body: '私有复核规则',
    requestId: 'soul',
    expectedRevision: 0,
  })
  const soul = await f.ok('/api/v1/souls/publish', { id: 'judge', requestId: 'soul', expectedRevision: 1 })
  const role = await f.ok(describe, { kind: 'soul', id: 'judge', version: 1 })
  assert.deepEqual(role.definition, { title: '复核员', digest: soul.digest })
  assert.doesNotMatch(JSON.stringify(role), /私有复核规则/)
  const catalog = '/api/v1/catalog/'
  for (const mode of ['reference', 'copy', 'shared']) {
    const submit = {
      ...ref,
      mode,
      target: 'store',
      expiresMs: Date.now() + 600000,
      expectedRevision: 0,
      requestId: mode,
      portable: mode === 'copy' ? ['references/note.md'] : [],
    }
    const { itemId, digest } = await f.ok(catalog + 'submit', submit)
    const offer = { kind: 'skill', itemId, version: 1 }
    await f.reject(404, 'NOT_VISIBLE', describe, offer, 'admin', 'store')
    await f.ok(
      catalog + 'review',
      { itemId, digest, decision: 'approved', expectedRevision: 1, requestId: mode },
      'reviewer',
    )
    const invitation = await f.ok(describe, offer, 'admin', 'store')
    assert.deepEqual(invitation.access, { path: mode, bind: false, request: true, copy: mode === 'copy' })
    assert.doesNotMatch(JSON.stringify(invitation), /sales|stock|spec\.csv|提示|台账/)
    await f.reject(404, 'NOT_VISIBLE', describe, { ...offer, kind: 'soul' }, 'admin', 'store')
    await f.reject(404, 'NOT_VISIBLE', describe, offer, 'reader', 'store')
    const { localId } = await f.ok(
      catalog + 'accept',
      { requestId: mode, itemId, digest, expectedRevision: 2 },
      'admin',
      'store',
    )
    const received = { ...ref, id: localId }
    const receipt = await f.ok(describe, received, 'admin', 'store')
    assert.equal(receipt.access.path, mode)
    assert.equal(receipt.access.request, false)
    assert.equal(receipt.capabilityId === invitation.capabilityId, mode !== 'copy')
    if (mode === 'reference') {
      await f.stop()
      // Expired approval with an installed delivery is still unusable.
      f.sql(
        (db) =>
          db
            .prepare("UPDATE m_catalog_item SET expires_ms = 1 WHERE tenant_id='north' AND item_id=?")
            .run(itemId),
        false,
      )
      await f.start()
      await f.reject(404, 'NOT_VISIBLE', describe, received, 'admin', 'store')
      await f.reject(404, 'NOT_VISIBLE', describe, offer, 'admin', 'store')
    }
    await f.ok(catalog + 'withdraw', { requestId: mode, itemId, expectedRevision: 2 })
    await f.reject(404, 'NOT_VISIBLE', describe, offer, 'admin', 'store')
    if (mode === 'copy') assert.deepEqual(await f.ok(describe, received, 'admin', 'store'), receipt)
    else await f.reject(404, 'NOT_VISIBLE', describe, received, 'admin', 'store')
  }
  const before = f.sql((db) =>
    db.prepare('SELECT state, count(*) n FROM m_capability GROUP BY state ORDER BY state').all(),
  )
  assert.deepEqual(
    before.map((r) => [r.state, r.n]),
    [
      ['active', 3],
      ['revoked', 3],
    ],
  )
})

test('T61 | 依赖与文件共同定版，收窄来源新发业务版，未核或冲突依赖只能暂存', async (t) => {
  const f = await db03Fixture(t, { capabilities })
  await f.start()
  const base = '/api/v1/skills/'
  const { requirements: empty, ...unverified } = draft
  await f.reject(400, 'INVALID_REQUEST', base + 'save', unverified)
  const stock = {
    id: 'available',
    version: 1,
    action: 'stock.read',
    effect: 'read',
    object: '库存',
    grain: '门店商品',
    scope: 'current',
    freshnessSeconds: 600,
    count: 1,
    required: true,
    allowManual: false,
    inputs: [
      { name: 'store', source: 'user' },
      { name: 'sku', source: 'context' },
    ],
    outputs: [{ name: 'available', meaning: '可用量', unit: '件' }],
    forbidden: ['stock.submit'],
  }
  const required = { ...empty, items: [stock, { ...stock, id: 'safety', required: false }] }
  const first = await f.ok(base + 'save', { ...draft, requirements: required })
  const publish = async (revision) =>
    f.ok(base + 'publish', { requestId: 'p' + revision, id: draft.id, expectedRevision: revision })
  assert.equal((await publish(1)).digest, first.digest)
  const narrow = {
    ...required,
    items: [
      { ...stock, version: 2, requiredSource: { installation: 'east', serviceId: 'branches' } },
      required.items[1],
    ],
  }
  const next = await f.ok(base + 'save', {
    ...draft,
    requestId: 'pin',
    expectedRevision: 1,
    files: [],
    requirements: narrow,
  })
  assert.notEqual(next.digest, first.digest)
  assert.equal((await publish(2)).digest, next.digest)
  assert.deepEqual((await f.ok(base + 'diff', { id: draft.id, before: 1, after: 2 })).changed, [
    'MIRA-REQUIREMENTS.json',
  ])
  const read = async (version) => f.ok(base + 'export', { id: draft.id, version })
  const one = await read(1)
  const two = await read(2)
  assert.deepEqual(one.requirements, required)
  assert.deepEqual(two.requirements, narrow)
  assert.deepEqual(one.files, two.files)
  const offer = {
    kind: 'skill',
    id: draft.id,
    version: 1,
    target: 'store',
    mode: 'copy',
    portable: ['references/note.md'],
    requestId: 'offer',
    expectedRevision: 0,
    expiresMs: Date.now() + 600000,
  }
  const { itemId, digest } = await f.ok('/api/v1/catalog/submit', offer)
  await f.ok(
    '/api/v1/catalog/review',
    { itemId, digest, decision: 'approved', requestId: 'approve', expectedRevision: 1 },
    'reviewer',
  )
  const copy = await f.ok(
    '/api/v1/catalog/accept',
    { itemId, digest, requestId: 'accept', expectedRevision: 2 },
    'admin',
    'store',
  )
  const transferred = await f.ok(base + 'read', { id: copy.localId, version: 1 }, 'admin', 'store')
  assert.deepEqual(transferred.requirements, required)
  assert.deepEqual(transferred.files, [draft.files[1]])
  let revision = 2
  for (const requirements of [
    { ...empty, confirmed: false },
    {
      ...empty,
      items: [
        {
          ...stock,
          inputs: [{ name: 'sku', source: 'requirement', requirementId: stock.id, output: 'available' }],
        },
      ],
    },
    { ...empty, items: [{ ...stock, allowManual: true, freshnessSeconds: 0 }] },
    {
      ...empty,
      items: [stock, { ...stock, id: 'order', action: 'stock.submit', effect: 'write', forbidden: [] }],
    },
    { ...empty, items: [{ ...stock, outputs: [] }] },
  ]) {
    const save = {
      ...draft,
      requestId: 'gaps' + revision,
      expectedRevision: revision,
      requirements,
      files: [],
    }
    const saved = await f.ok(base + 'save', save)
    revision++
    assert.equal(saved.revision, revision)
    await f.reject(409, 'SKILL_REQUIREMENTS_INCOMPLETE', base + 'publish', {
      requestId: 'p' + revision,
      id: draft.id,
      expectedRevision: revision,
    })
    assert.deepEqual((await f.ok(base + 'draft', { id: draft.id })).requirements, requirements)
  }
  for (const requirements of [
    { ...empty, items: [stock, stock] },
    { ...empty, items: [{ ...stock, effect: 'write' }] },
    { ...empty, approved: true },
  ]) {
    await f.reject(400, 'INVALID_REQUEST', base + 'save', {
      ...draft,
      requestId: 'invalid',
      expectedRevision: revision,
      requirements,
      files: [],
    })
  }
  await f.reject(400, 'INVALID_REQUEST', base + 'save', {
    ...draft,
    requestId: 'shadow',
    expectedRevision: revision,
    files: [{ name: 'MIRA-REQUIREMENTS.json', text: '{}' }],
  })
  assert.deepEqual((await read(1)).requirements, required)
})

import { creation, creationFixture, prepare, deliver } from './db03-creation.mjs'

async function skillBatch(t, output, source = draft) {
  const { f, provider, read } = await creationFixture(t)
  const skillDraft = await f.ok('/api/v1/skills/save', source)
  const start = {
    creationId: 'creation',
    kind: 'skill',
    requestId: 'skill-session',
    goal: '比较门店可售现货，按门店列出缺口',
    forbidden: '不得自动采购',
    skillDraft,
  }
  provider.state.response = JSON.stringify(output)
  const initial = await f.ok(creation + 'start', start)
  assert.deepEqual(initial, { creationId: 'creation', skillDraft, revision: 1 })
  await f.ok(creation + 'generate', prepare)
  await f.ok(creation + 'start', { ...start, creationId: 'new-session', requestId: 'new-session' })
  await f.reject(409, 'REVISION_CONFLICT', creation + 'generate', {
    ...prepare,
    creationId: 'new-session',
    requestId: 'second-charge',
  })
  await f.ok(creation + 'generate', deliver)
  assert.doesNotMatch(JSON.stringify(provider.calls.at(-1).request), /核对台账|note\.md|spec\.csv|内部原稿/)
  const current = () => f.ok('/api/v1/skills/draft', { id: draft.id })
  const choose = (accepted, extra = {}) => ({
    creationId: 'creation',
    requestId: 'adopt',
    expectedRevision: 3,
    batch: 2,
    draftRevision: 1,
    draftDigest: skillDraft.digest,
    accepted,
    rejected: [],
    ...extra,
  })
  return { f, read, current, choose, skillDraft, start }
}

test('T66 | adopt selected skill files with a rechecked manual base and preserve a single saved revision on retry', async (t) => {
  const example = 'examples/normal.md'
  const { f, read, current, choose, skillDraft, start } = await skillBatch(t, {
    manifest: manifest + '生成的主文件',
    requirements: { ...draft.requirements, confirmed: false },
    files: [
      { name: 'references/note.md', text: '请比较可售量' },
      { name: example, text: '[依据](../references/note.md)' },
      { name: 'tests/missing.txt', text: '缺门店编号时应追问' },
    ],
  })
  const pending = await read()
  assert.equal(pending.state, 'ready')
  assert.deepEqual(pending.skillDraft, skillDraft)
  assert.equal(pending.fileSuggestions.length, 5)
  assert.equal(pending.fileSuggestions.find((r) => r.path === 'SKILL.md').action, 'replace')
  assert.equal(pending.fileSuggestions.find((r) => r.path === example).action, 'add')
  assert.doesNotMatch(JSON.stringify(pending), /内部原稿|spec\.csv|one/)
  const manual = await f.ok('/api/v1/skills/save', {
    ...draft,
    files: [],
    requestId: 'manual-save',
    manifest: manifest + '内部原稿',
    expectedRevision: 1,
  })
  await f.reject(409, 'REVISION_CONFLICT', creation + 'accept', choose([example]))
  assert.equal((await read()).state, 'changed')
  const rebase = {
    creationId: 'creation',
    requestId: 'rebase',
    goal: start.goal,
    forbidden: start.forbidden,
    expectedRevision: 3,
    draftRevision: 2,
    draftDigest: manual.digest,
    keepSuggestions: true,
  }
  await f.reject(409, 'REVISION_CONFLICT', creation + 'revise', { ...rebase, draftDigest: skillDraft.digest })
  await f.ok(creation + 'revise', rebase)
  const rebased = await read()
  assert.equal(rebased.state, 'ready')
  assert.equal(
    rebased.fileSuggestions.some((r) => r.path === 'SKILL.md'),
    false,
  )
  assert.ok(rebased.preserved.includes('SKILL.md'))
  const selected = choose(['references/note.md', example], {
    expectedRevision: 4,
    draftRevision: 2,
    draftDigest: manual.digest,
  })
  await f.reject(400, 'INVALID_REQUEST', creation + 'accept', { ...selected, accepted: ['SKILL.md'] })
  const original = await current()
  // Force the progress insert to abort after skills.save in this isolated fixture.
  f.sql(
    (db) =>
      db.exec(
        "CREATE TRIGGER fail_skill_adoption BEFORE INSERT ON m_creation WHEN NEW.revision=5 BEGIN SELECT RAISE(ABORT,'interrupted'); END",
      ),
    false,
  )
  try {
    assert.notEqual((await f.call(creation + 'accept', selected)).status, 200)
    assert.deepEqual(await current(), original)
    assert.equal((await read()).revision, 4)
  } finally {
    f.sql((db) => db.exec('DROP TRIGGER fail_skill_adoption'), false)
  }
  const receipt = await f.ok(creation + 'accept', selected)
  assert.equal(receipt.skillDraft.revision, 3)
  assert.notEqual(receipt.skillDraft.digest, manual.digest)
  assert.deepEqual(await f.ok(creation + 'accept', selected), receipt)
  await f.stop()
  await f.start()
  const snapshot = await current()
  assert.equal(snapshot.revision, 3)
  assert.equal(snapshot.state, 'draft')
  assert.equal(snapshot.manifest, manifest + '内部原稿')
  assert.deepEqual(
    snapshot.files.map((f) => f.name),
    ['assets/templates/spec.csv', example, 'references/note.md'],
  )
  assert.equal(snapshot.files.find((f) => f.name === 'references/note.md').text, '请比较可售量')
  assert.equal(snapshot.requirements.confirmed, false)
  const remaining = await read()
  assert.ok(remaining.fileSuggestions.every((r) => !selected.accepted.includes(r.path)))
  await f.ok(creation + 'cancel', { creationId: 'creation', requestId: 'cancel-rest', expectedRevision: 5 })
  assert.deepEqual(await current(), snapshot)
})
test('T66 | missing linked targets, folded paths, invalid selections and package overflow never save a partial tree', async (t) => {
  const first = {
    ...draft,
    manifest: manifest + '[引用](references/note.md)',
    files: [
      ...draft.files,
      { name: 'assets/large.bin', text: 'x'.repeat(256 * 1024) },
      { name: 'assets/second.bin', text: 'x'.repeat(128 * 1024 - 12) },
    ],
  }
  const files = [
    { name: 'references/note.md', remove: true },
    { name: 'references/Note.md', text: '冲突' },
    { name: 'examples/too-big.md', text: '文件数据超出原包限制' },
    { name: 'examples/good.md', text: 'ok' },
  ]
  const { f, read, current, choose } = await skillBatch(t, { files }, first)
  assert.equal((await read()).state, 'ready')
  const before = await current()
  for (const [index, accepted] of [
    ['references/note.md'],
    ['references/Note.md'],
    ['examples/too-big.md', 'examples/good.md'],
    ['../escape'],
    ['missing.md'],
    ['examples/good.md', 'examples/good.md'],
  ].entries()) {
    await f.reject(
      400,
      'INVALID_REQUEST',
      creation + 'accept',
      choose(accepted, { requestId: 'invalid-' + index }),
    )
    assert.deepEqual(await current(), before)
  }
  await f.stop()
  await f.start()
  assert.deepEqual(await current(), before)
  assert.equal((await read()).revision, 3)
})
test('T66 | a generated command, network reference or binary cannot be previewed or accepted', async (t) => {
  const { f, read, current, choose } = await skillBatch(t, {
    files: [
      { name: 'scripts/run.sh', text: '拒绝执行命令' },
      { name: 'references/remote.md', text: '[来源](https://example.invalid)' },
    ],
  })
  const row = await read()
  assert.equal(row.state, 'failed')
  assert.equal(row.fileSuggestions, undefined)
  await f.reject(400, 'INVALID_REQUEST', creation + 'accept', choose(['scripts/run.sh']))
  assert.equal((await current()).revision, 1)
})
