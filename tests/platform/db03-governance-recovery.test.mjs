import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { key, root } from './fixture.mjs'
import {
  agentId,
  allow,
  baseConfig,
  candidate,
  journey,
  openJob,
  publish,
  readyRelease,
} from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'

const recovery = '/api/v1/recovery/'

test('T33 | seven retention classes use live references, keep shared files and erase only unbound objects', async (t) => {
  const { f } = await journey(t, {
    capabilities: ['jobs', 'staff', 'enterprise', 'knowledge', 'governance'],
    setup(f) {
      allow(f, 'admin', 'recovery', 'status policy hold release preview cleanup')
    },
  })
  const { jobId } = await openJob(f)
  await runNode(f, 'node', jobId)
  const file = await f.ok('/api/v1/jobs/upload', {
    requestId: 'shared',
    name: 'shared.csv',
    mediaType: 'text/csv',
    data: Buffer.from('编号,数量\n乙,2').toString('base64'),
  })
  const entries = {
    chats: 'answer',
    memories: 'staff.memory',
    knowledge: 'kb-doc',
    documents: 'enterprise-arguments',
    samples: 'quality.synthetic',
    receipts: 'enterprise-outcome',
  }
  const stale = Date.now() - 800 * 86400000
  const orphans = new Map()
  await f.stop()
  // Model a detached historical object in each data class, using only this
  // disposable installation's generated key and its ordinary content envelope.
  f.sql((db) => {
    db.prepare(
      "UPDATE m_tenant_content SET created_ms=? WHERE tenant_id='north' AND purpose IN ('job-input','answer')",
    ).run(stale)
    db.prepare('UPDATE m_file_asset SET created_ms=? WHERE file_id=?').run(stale, file.fileId)
    db.prepare(
      `INSERT INTO m_file_asset SELECT tenant_id,'alias',actor,space_id,membership_epoch,
      media_type,size_bytes,digest,content_id,created_ms FROM m_file_asset WHERE file_id=?`,
    ).run(file.fileId)
    const hash = (data) => createHash('sha256').update(data).digest('hex')
    for (const [category, purpose] of Object.entries(entries)) {
      const id = randomUUID(),
        iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', Buffer.from(f.env.MIRA_TEST_DATA_KEY, 'hex'), iv)
      cipher.setAAD(Buffer.from(hash(['content', 'north', purpose, id].join('\n'))))
      const source = Buffer.from(JSON.stringify({ text: '历史' + category }))
      const sealed = Buffer.concat([iv, cipher.update(source), cipher.final(), cipher.getAuthTag()])
      db.prepare("INSERT INTO m_tenant_content VALUES('north',?,?,?,?,?)").run(
        id,
        purpose,
        hash(source),
        sealed,
        stale,
      )
      orphans.set(category, id)
    }
  }, false)
  await f.start()
  const preview = (category) => f.ok(recovery + 'preview', { requestId: randomUUID(), category })
  const shared = await preview('attachments')
  assert.equal(shared.eligible, 0)
  assert.equal(shared.reasons.shared, 2)
  for (const [category, id] of orphans) {
    const plan = await preview(category)
    assert.equal(plan.eligible, 1, category)
    if (category === 'chats') assert.ok(plan.reasons.evidence >= 2)
    const command = { requestId: randomUUID(), previewId: plan.previewId, digest: plan.digest }
    assert.equal((await f.ok(recovery + 'cleanup', command)).removed, 1)
    assert.equal((await f.ok(recovery + 'cleanup', command)).removed, 1)
    assert.equal(
      f.sql((db) => db.prepare('SELECT 1 FROM m_tenant_content WHERE content_id=?').get(id)),
      undefined,
    )
    assert.equal(
      f.sql((db) => db.prepare('SELECT category FROM m_object_gc WHERE object_id=?').get(id)).category,
      category,
    )
  }
  assert.ok((await f.ok('/api/v1/jobs/read', { jobId })).answer.text)
  assert.equal((await preview('attachments')).reasons.shared, 2)
  assert.equal(
    f.sql((db) => db.prepare('PRAGMA foreign_key_check').get()),
    undefined,
  )
})

function archiveTool(f) {
  const archive = join(f.dir, 'before.mira')
  const review = join(f.dir, 'review')
  const env = {
    TMPDIR: f.dir,
    MIRA_DB03_BACKUP_KEY: key(),
    MIRA_DB03_JOURNAL_KEY: f.env.MIRA_DB03_JOURNAL_KEY,
    MIRA_DB03_CONTROL_KEY: f.env.MIRA_TEST_DATA_KEY,
    MIRA_DB03_APPROVAL_KEY: key(),
    MIRA_DB03_INSTALLATION: f.config.installationId,
    MIRA_DB03_BACKEND: f.backend,
  }
  const at =
    (directory) =>
    (mode, overrides = {}, source = archive, ...extra) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            join(root, 'platform/tools/db03-backup.mjs'),
            mode,
            f.database,
            f.database + '.witness',
            source,
            directory,
            ...extra,
          ],
          { env: { ...env, ...overrides }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
        ),
      )
  return { op: at(review), at, env, archive, review }
}

test('BA59 | backup holds survive partial release, require a current second copy, independent approval and a fresh decision', async (t) => {
  const { f } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    setup(f) {
      f.env.MIRA_DB03_JOURNAL_KEY = key()
      allow(f, 'admin', 'recovery', 'policy')
    },
  })
  await f.stop()
  const { op, at, archive, review } = archiveTool(f)
  const operator = { MIRA_DB03_OPERATOR: 'custodian' }
  const reviewer = { MIRA_DB03_OPERATOR: 'oversight', MIRA_DB03_CONFIRM_REHEARSAL: 'isolated-rehearsal' }
  const later = join(f.dir, 'later.mira')
  const stale = join(f.dir, 'stale.mira')
  const duplicate = join(f.dir, 'other-copy.mira')
  const refused = (reason) => (error) => String(error.stderr).trim() === reason
  const before = readFileSync(f.database)
  const created = op('seal')
  const bytes = readFileSync(archive)
  writeFileSync(duplicate, bytes)
  assert.equal(op('preview').copyId, created.copyId)
  assert.throws(() => op('retire-request', operator, archive, duplicate), refused('REPLACEMENT_REQUIRED'))
  op('seal', {}, stale)
  await f.start()
  await f.ok(recovery + 'policy', {
    requestId: 'policy',
    category: 'documents',
    expectedRevision: 0,
    days: 5,
    automatic: false,
  })
  await f.stop()
  assert.notDeepEqual(readFileSync(f.database), before)
  const current = readFileSync(f.database)
  assert.throws(() => op('retire-request', operator, archive, stale), refused('REPLACEMENT_REQUIRED'))
  const latest = op('seal', {}, later)
  op('retire-request', operator, archive, later)
  assert.throws(() => op('retire', { ...reviewer, ...operator }, archive, later), refused('REVIEW_REQUIRED'))
  assert.throws(() => op('retire', { ...reviewer, MIRA_DB03_CONFIRM_REHEARSAL: '' }, archive, later))
  const legal = op('hold', operator, archive, 'legal')
  const dispute = op('hold', operator, duplicate, 'billing')
  assert.equal(op('preview').holds.length, 2)
  assert.throws(() => op('retire', reviewer, archive, later), refused('ARCHIVE_HELD'))
  assert.throws(() => op('lift', operator, archive, legal.holdId))
  op('lift', reviewer, archive, legal.holdId)
  assert.throws(() => op('lift', reviewer, archive, legal.holdId))
  assert.deepEqual(op('preview').holds, [{ holdId: dispute.holdId, reason: 'billing' }])
  assert.throws(() => op('retire', reviewer, archive, later), refused('ARCHIVE_HELD'))
  op('lift', reviewer, archive, dispute.holdId)
  assert.throws(() => op('retire', reviewer, archive, later), refused('REVIEW_REQUIRED'))
  const next = at(review + '-new')
  next('retire-request', operator, archive, later)
  assert.throws(() => next('retire', reviewer, duplicate, later), refused('REVIEW_REQUIRED'))
  const receipt = next('retire', reviewer, archive, later)
  assert.equal(receipt.retired, created.copyId)
  assert.equal(receipt.replacement, latest.copyId)
  assert.equal(existsSync(archive), false)
  assert.deepEqual(readFileSync(duplicate), bytes)
  assert.throws(() => op('preview', {}, duplicate), refused('ARCHIVE_RETIRED'))
  assert.equal(op('preview', {}, later).copyId, latest.copyId)
  assert.deepEqual(readFileSync(f.database), current)
  await f.start()
})

test('T33 | a partial intake manifest already protects its attachments before a job exists', async (t) => {
  const { f } = await journey(t, {
    capabilities: ['jobs', 'intake', 'governance'],
    setup(f) {
      allow(f, 'admin', 'intakes', 'create upload check')
      allow(f, 'admin', 'recovery', 'status preview cleanup hold')
      allow(f, 'reviewer', 'recovery', 'preview')
    },
  })
  const { version, basisId } = await readyRelease(f, { fields: ['text', 'files'] })
  const route = '/api/v1/intakes/'
  const { intakeId } = await f.ok(route + 'create', {
    requestId: 'new',
    expectedRevision: 0,
    agentId,
    version,
    basisId,
    text: '核对原件',
  })
  const upload = async (name) =>
    f.ok('/api/v1/jobs/upload', {
      requestId: name,
      name: name + '.txt',
      mediaType: 'text/plain',
      data: Buffer.from('合成原件-' + name).toString('base64'),
    })
  const { fileId, digest } = await upload('bound')
  const unused = await upload('unused')
  await f.ok(route + 'upload', {
    requestId: 'add',
    intakeId,
    items: [{ fileId, digest, position: 1 }],
    expectedRevision: 1,
  })
  await f.stop()
  f.sql((db) => {
    assert.equal(db.prepare('SELECT count(*) AS n FROM m_job').get().n, 0)
    db.prepare('UPDATE m_file_asset SET created_ms=? WHERE tenant_id=?').run(
      Date.now() - 100 * 86400000,
      'north',
    )
  }, false)
  await f.start()
  const plan = await f.ok(recovery + 'preview', { requestId: 'pre', category: 'attachments' })
  assert.equal(plan.eligible, 1)
  assert.equal(plan.reasons.evidence, 1)
  assert.deepEqual(plan.candidates, [{ objectId: unused.fileId }])
  assert.doesNotMatch(JSON.stringify(plan), /合成原件|bound\.txt|unused\.txt/)
  const counters = await f.ok(
    recovery + 'preview',
    { requestId: 'without-hold', category: 'attachments' },
    'reviewer',
  )
  assert.deepEqual(counters.candidates, [])
  const review = await candidate(f, { draftId: 'pending', config: { ...baseConfig, prompt: '待审核仓库员' } })
  const blocked = () => f.ok(recovery + 'preview', { requestId: randomUUID(), category: 'attachments' })
  assert.equal((await blocked()).reasons.pending, 2)
  await f.reject(409, 'REVISION_CONFLICT', recovery + 'cleanup', {
    requestId: 'blocked',
    previewId: plan.previewId,
    digest: plan.digest,
  })
  await publish(f, review)
  const request = await f.ok('/api/v1/budget/exception', {
    requestId: 'extra',
    purpose: 'model.chat',
    amountE8: 10,
    expiresMs: Date.now() + 600000,
    ruleRevision: 1,
  })
  assert.equal((await blocked()).reasons.pending, 2)
  await f.ok(
    '/api/v1/budget/decide',
    { requestId: 'decline', expectedRevision: 1, decision: 'rejected', exceptionId: request.exceptionId },
    'reviewer',
  )
  const current = await blocked()
  assert.equal(current.eligible, 1)
  const result = await f.ok(recovery + 'cleanup', {
    requestId: 'clean',
    previewId: current.previewId,
    digest: current.digest,
  })
  assert.equal(result.removed, 1)
  const kept = f.sql((db) => db.prepare('SELECT file_id FROM m_file_asset').all())
  assert.deepEqual(
    kept.map((r) => r.file_id),
    [fileId],
  )
  assert.notEqual(fileId, unused.fileId)
  assert.equal((await f.ok(route + 'check', { intakeId })).count, 1)
})

test('T33 | restore projects a live child wait and consumes it only on an authorized continuation', async (t) => {
  const { f, provider } = await journey(t, {
    capabilities: ['jobs', 'collaboration', 'governance'],
    setup(f) {
      allow(f, 'admin', 'agents.collab', 'read list')
      f.env.MIRA_DB03_JOURNAL_KEY = key()
    },
  })
  const fields = ['text', 'delegate']
  const child = await readyRelease(f, {
    agentId: 'verify',
    purpose: 'delegate',
    draftId: 'child',
    key: 'child',
    fields,
  })
  const edge = { agentId: 'verify', basisId: child.basisId, version: child.version, required: true }
  const parent = await readyRelease(f, { fields, config: { ...baseConfig, collaborators: [edge] } })
  await f.stop()
  const { op } = archiveTool(f)
  const base = op('seal')
  await f.start()
  const { jobId } = await f.ok('/api/jobs', {
    agentId,
    basisId: parent.basisId,
    submissionId: 'paused',
    needsInput: true,
    text: '等待补件',
  })
  await runNode(f, 'node', jobId)
  const job = await f.ok('/api/v1/jobs/read', { jobId })
  assert.equal(job.state, 'needs_input')
  await f.stop()
  const count = provider.calls.length
  const preview = op('preview')
  assert.ok(preview.recoveryPoint > base.recoveryPoint)
  assert.equal(preview.pendingDelegations, 1)
  assert.ok(preview.pending > 0)
  assert.equal(provider.calls.length, count)
  await f.start()
  provider.state.response = '通过'
  const continued = await f.ok('/api/v1/jobs/supply', {
    jobId,
    requestId: 'supply',
    expectedRevision: job.revision,
    text: '补件已齐',
  })
  await runNode(f, 'node2', continued.attemptId)
  assert.equal((await f.ok('/api/v1/jobs/read', { jobId })).state, 'succeeded')
  await f.stop()
  assert.equal(op('preview').pendingDelegations, 0)
})

test('T33 | page active holds without losing the boundary when a hold is released', async (t) => {
  let manifest, current, queries, latest
  const { f } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    setup(f) {
      allow(f, 'admin', 'recovery', 'status hold release')
      // Install the previous revision in this fixture, then upgrade with an active legal hold.
      manifest = join(f.dir, 'spec/control/manifest.json')
      current = readFileSync(manifest)
      const older = JSON.parse(current)
      older.files = older.files.filter(
        (item) =>
          !/^domains\/governance\/[0-9]+\.sql$/.test(item.name) || item.name <= 'domains/governance/004.sql',
      )
      queries = join(f.dir, 'spec/control/domains/governance/statements.sql')
      latest = readFileSync(queries, 'utf8')
      const priorQueries = latest
        .split('-- name: trace.search')[0]
        .replace(
          " OR EXISTS (SELECT 1 AS present FROM m_reminder_dispatch JOIN scope USING (tenant_id) WHERE (state IN ('prepared', 'sending', 'unknown', 'missing')))",
          '',
        )
      assert.doesNotMatch(priorQueries, /m_reminder_dispatch/)
      older.files.find((item) => item.name === 'domains/governance/statements.sql').sha256 = createHash(
        'sha256',
      )
        .update(priorQueries)
        .digest('hex')
      writeFileSync(queries, priorQueries)
      writeFileSync(manifest, JSON.stringify(older))
    },
  })
  const active = new Set()
  for (let index = 0; index < 26; index++) {
    const file = await f.ok('/api/v1/jobs/upload', {
      requestId: 'page-' + index,
      name: 'test.csv',
      mediaType: 'text/csv',
      data: Buffer.from('编号,数量\n甲,' + index).toString('base64'),
    })
    for (const reason of ['legal', 'dispute', 'billing', 'investigation']) {
      const saved = await f.ok(recovery + 'hold', {
        requestId: reason + index,
        category: 'attachments',
        objectId: file.fileId,
        reason,
      })
      active.add(saved.holdId)
      if (active.size === 1) {
        await f.stop()
        writeFileSync(queries, latest)
        writeFileSync(manifest, current)
        await f.start()
        assert.equal((await f.ok(recovery + 'status')).holds[0].holdId, saved.holdId)
      }
    }
  }
  const first = await f.ok(recovery + 'status')
  assert.equal(first.more, true)
  assert.equal(first.holds.length, 100)
  const last = first.holds.at(-1)
  const cursor = { afterCreatedMs: last.createdMs, afterHoldId: last.holdId }
  await f.reject(400, 'INVALID_REQUEST', recovery + 'status', { afterHoldId: last.holdId })
  await f.reject(400, 'INVALID_REQUEST', recovery + 'status', { afterCreatedMs: last.createdMs })
  await f.reject(409, 'SOURCE_MISMATCH', recovery + 'status', {
    ...cursor,
    afterCreatedMs: last.createdMs + 1,
  })
  await f.ok(recovery + 'release', { requestId: 'boundary', holdId: last.holdId, expectedRevision: 1 })
  const rest = await f.ok(recovery + 'status', cursor)
  assert.equal(rest.more, false)
  assert.equal(rest.holds.length, 4)
  assert.deepEqual(new Set([...first.holds, ...rest.holds].map((item) => item.holdId)), active)
})

test('T33 | review a stable plan, retain held material and replay witnessed changes in isolation', async (t) => {
  const { f } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    setup(f) {
      allow(f, 'admin', 'recovery', 'status policy hold release preview cleanup')
      allow(f, 'reviewer', 'recovery', 'hold')
      f.env.MIRA_DB03_JOURNAL_KEY = key()
    },
  })
  const evidence = await f.ok(recovery + 'status')
  assert.equal(evidence.policies.length, 7)
  assert.ok(evidence.policies.every((row) => row.automatic === false))
  await f.reject(400, 'INVALID_REQUEST', recovery + 'policy', {
    requestId: 'invalid',
    category: 'attachments',
    days: 0,
    automatic: false,
    expectedRevision: 0,
  })
  await f.ok(recovery + 'policy', {
    requestId: 'policy',
    category: 'attachments',
    days: 1,
    automatic: false,
    expectedRevision: 0,
  })
  const file = await f.ok('/api/v1/jobs/upload', {
    requestId: 'file',
    name: 'test.csv',
    mediaType: 'text/csv',
    data: Buffer.from('编号,数量\n甲,1').toString('base64'),
  })
  await f.stop()
  // Fixture clock: age the isolated unbound upload before establishing the recovery baseline.
  f.sql(
    (db) =>
      db
        .prepare('UPDATE m_file_asset SET created_ms=? WHERE file_id=?')
        .run(Date.now() - 2 * 86400000, file.fileId),
    false,
  )
  const { op, env, archive, review } = archiveTool(f)
  assert.equal(op('inspect').backend, f.backend)
  assert.throws(
    () => op('inspect', {}, archive, 'unused-argument'),
    (e) => String(e.stderr).trim() === 'USAGE',
  )
  const wrongBackend = { MIRA_DB03_BACKEND: f.backend === 'java' ? 'hono' : 'java' }
  assert.throws(() => op('inspect', wrongBackend))
  assert.throws(() => op('seal', { MIRA_DB03_BACKUP_KEY: env.MIRA_DB03_CONTROL_KEY }))
  const copy = op('seal')
  assert.ok(copy.recoveryPoint > 0)
  assert.equal(copy.backend, f.backend)
  assert.throws(() => op('preview', wrongBackend))
  const damaged = join(f.dir, 'wrong.mira')
  const data = readFileSync(archive)
  data[data.length - 1] ^= 1
  writeFileSync(damaged, data)
  assert.throws(() => op('preview', {}, damaged))
  truncateSync(damaged, 512 * 1024 * 1024 + 1)
  assert.throws(
    () => op('preview', {}, damaged),
    (e) => String(e.stderr).trim() === 'INVALID_FILE',
  )
  assert.throws(() => op('preview', { MIRA_DB03_INSTALLATION: 'other' }))
  await f.start()
  assert.throws(() => op('seal'))
  const plan = await f.ok(recovery + 'preview', { requestId: 'plan', category: 'attachments' })
  assert.equal(plan.eligible, 1)
  assert.deepEqual(plan.candidates, [{ objectId: file.fileId }])
  const hold = await f.ok(recovery + 'hold', {
    requestId: 'hold',
    category: 'attachments',
    objectId: file.fileId,
    reason: 'dispute',
  })
  await f.reject(409, 'REVISION_CONFLICT', recovery + 'cleanup', {
    requestId: 'stale',
    previewId: plan.previewId,
    digest: plan.digest,
  })
  const preview = (requestId) => f.ok(recovery + 'preview', { requestId, category: 'attachments' })
  const dispute = await preview('check')
  assert.equal(dispute.skipped, 1)
  const retain = {
    requestId: 'law',
    category: 'attachments',
    objectId: file.fileId,
    reason: 'legal',
  }
  const legal = await f.ok(recovery + 'hold', retain, 'reviewer')
  assert.deepEqual(await f.ok(recovery + 'hold', retain, 'reviewer'), legal)
  await f.reject(409, 'REVISION_CONFLICT', recovery + 'hold', { ...retain, requestId: 'duplicate' })
  const both = await preview('all-holds')
  assert.notEqual(both.digest, dispute.digest)
  assert.deepEqual(both.reasons, { hold: 1 })
  assert.equal((await f.ok(recovery + 'status')).holds.length, 2)
  await f.reject(409, 'REVISION_CONFLICT', recovery + 'cleanup', {
    requestId: 'new-hold',
    previewId: dispute.previewId,
    digest: dispute.digest,
  })
  await f.ok(recovery + 'release', { requestId: 'release', holdId: hold.holdId, expectedRevision: 1 })
  const retained = await preview('still-held')
  assert.notEqual(retained.digest, both.digest)
  assert.notEqual(retained.digest, dispute.digest)
  assert.deepEqual(retained.reasons, { hold: 1 })
  assert.deepEqual(
    (await f.ok(recovery + 'status')).holds.map((item) => item.holdId),
    [legal.holdId],
  )
  await f.reject(409, 'REVISION_CONFLICT', recovery + 'cleanup', {
    requestId: 'one-hold',
    previewId: both.previewId,
    digest: both.digest,
  })
  assert.equal(
    (
      await f.ok(recovery + 'cleanup', {
        requestId: 'keep-legal',
        previewId: retained.previewId,
        digest: retained.digest,
      })
    ).removed,
    0,
  )
  await f.ok(recovery + 'release', { requestId: 'release-legal', holdId: legal.holdId, expectedRevision: 1 })
  const renewed = await f.ok(recovery + 'preview', { requestId: 'fresh', category: 'attachments' })
  const clean = { requestId: 'clean', previewId: renewed.previewId, digest: renewed.digest }
  assert.equal((await f.ok(recovery + 'cleanup', clean)).removed, 1)
  assert.equal((await f.ok(recovery + 'cleanup', clean)).removed, 1)
  await f.ok('/api/v1/spaces/remove', {
    requestId: 'leaver',
    actor: 'reader',
    spaceId: 'sales',
    expectedRevision: 1,
  })
  await f.stop()
  const before = readFileSync(f.database)
  const summary = op('preview')
  assert.ok(summary.recoveryPoint > copy.recoveryPoint)
  assert.ok(!existsSync(review))
  assert.throws(() => op('restore'))
  op('request', { MIRA_DB03_OPERATOR: 'creator' })
  assert.throws(() => op('approve', { MIRA_DB03_OPERATOR: 'creator' }))
  op('approve', { MIRA_DB03_OPERATOR: 'reviewer' })
  const restored = op('restore', { MIRA_DB03_OPERATOR: 'reviewer' })
  assert.equal(restored.state, 'frozen')
  assert.deepEqual(readFileSync(f.database), before)
  const isolated = new DatabaseSync(join(review, 'control.sqlite'), { readOnly: true })
  try {
    assert.equal(
      isolated
        .prepare(
          "SELECT active FROM m_space_member WHERE tenant_id='north' AND space_id='sales' AND member_id='reader'",
        )
        .get().active,
      0,
    )
    assert.equal(
      isolated.prepare('SELECT COUNT(*) AS n FROM m_file_asset WHERE file_id=?').get(file.fileId).n,
      0,
    )
    assert.equal(isolated.prepare('SELECT COUNT(*) AS n FROM m_object_gc').get().n, 1)
    assert.equal(
      isolated.prepare('SELECT COUNT(*) AS n FROM m_incident_hold WHERE released_ms IS NOT NULL').get().n,
      2,
    )
    assert.equal(
      isolated.prepare('SELECT COUNT(*) AS n FROM m_login_session WHERE revoked_ms IS NULL').get().n,
      0,
    )
  } finally {
    isolated.close()
  }
  assert.throws(() => op('restore', { MIRA_DB03_OPERATOR: 'reviewer' }))
  assert.throws(() => op('release', { MIRA_DB03_OPERATOR: 'reviewer' }))
  const approval = {
    MIRA_DB03_OPERATOR: 'reviewer',
    MIRA_DB03_CONFIRM_REHEARSAL: 'isolated-rehearsal',
  }
  const epoch = () => {
    const independent = new DatabaseSync(f.database + '.witness', { readOnly: true })
    try {
      return independent.prepare('SELECT epoch FROM m_witness_fence').get().epoch
    } finally {
      independent.close()
    }
  }
  // A failure to start the destination write must not permanently fence out
  // the original writer. Both changes belong to the same release decision.
  const fenced = epoch()
  const busy = new DatabaseSync(join(review, 'control.sqlite'))
  try {
    busy.exec('BEGIN IMMEDIATE')
    assert.throws(() => op('release', approval))
    assert.equal(epoch(), fenced)
    assert.deepEqual(readFileSync(f.database), before)
  } finally {
    busy.close()
  }
  const released = op('release', approval)
  assert.equal(released.state, 'released')
  assert.ok(epoch() > fenced)
  // Before the replacement's first write the superseded database still has
  // the current event watermark, but it must no longer produce new backups.
  const superseded = join(f.dir, 'superseded.mira')
  for (const action of ['inspect', 'seal'])
    assert.throws(
      () => op(action, {}, superseded),
      (e) => String(e.stderr).trim() === 'STALE_SOURCE',
    )
  assert.ok(!existsSync(superseded))
  assert.deepEqual(readFileSync(f.database), before)
  await f.refuseStart()
  f.env.MIRA_PLATFORM_DB = join(review, 'control.sqlite')
  f.env.MIRA_DB03_WITNESS_DB = f.database + '.witness'
  await f.start()
  await f.reject(403, 'FORBIDDEN', '/api/v1/session', {}, 'reader', 'sales')
})

test('T33 | a lost external result remains pending in the restored copy and prevents release', async (t) => {
  const { f, provider } = await journey(t, {
    capabilities: ['jobs', 'governance'],
    setup(f) {
      f.env.MIRA_DB03_JOURNAL_KEY = key()
    },
  })
  const { jobId } = await openJob(f)
  await f.stop()
  const { op, review } = archiveTool(f)
  const baseline = op('seal')
  await f.start()
  const claimed = await f.ok('/api/v1/runtime/claim', { jobId, requestId: 'prepare' }, 'node')
  assert.equal(claimed.state, 'creating')
  const balance = await f.ok('/api/v1/budget/balance')
  assert.ok(balance.heldE8 > 0)
  await f.stop()
  const calls = provider.calls.length
  const preview = op('preview')
  assert.ok(preview.recoveryPoint > baseline.recoveryPoint)
  assert.ok(preview.pending > 0)
  op('request', { MIRA_DB03_OPERATOR: 'creator' })
  const reviewAs = { MIRA_DB03_OPERATOR: 'reviewer' }
  op('approve', reviewAs)
  const result = op('restore', reviewAs)
  assert.equal(result.state, 'frozen')
  assert.equal(result.pending, preview.pending)
  assert.throws(() => op('release', { ...reviewAs, MIRA_DB03_CONFIRM_REHEARSAL: 'isolated-rehearsal' }))
  const isolated = new DatabaseSync(join(review, 'control.sqlite'), { readOnly: true })
  try {
    assert.equal(isolated.prepare('SELECT state FROM m_installation').get().state, 'frozen')
    assert.equal(
      isolated.prepare("SELECT held_e8 FROM m_budget_ledger WHERE tenant_id='north'").get().held_e8,
      balance.heldE8,
    )
    assert.equal(
      isolated
        .prepare("SELECT COUNT(*) AS n FROM m_metered_call WHERE purpose='runtime.compute' AND state='sent'")
        .get().n,
      1,
    )
  } finally {
    isolated.close()
  }
  assert.equal(provider.calls.length, calls)
})
