import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import test from 'node:test'
import { backends } from './fixture.mjs'
import { cleanupProofs, proof, setupRuntime } from './runtime-fixture.mjs'

const hash = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex')
const changed = [409, 'RECONFIRM_REQUIRED']
const conflict = [409, 'SUBMISSION_CONFLICT']
function mountCall({ ticket, mount }, patch = {}) {
  return {
    ticket,
    mount: { ...mount, ...patch },
    resourceId: randomUUID(),
    mountProof: proof(ticket, mount, 'mount', mount.baseDigest, mount.historyHash),
  }
}
const cleanup = ({ ticket, mount }) => ({ ticket, ...cleanupProofs(ticket, mount) })
async function freeze(s, run) {
  const { ticket, mount } = run
  const context = await s.node('context', { ticket })
  assert.equal(
    context.historyHash,
    hash('history-v1', mount.historyHash, context.sessionId, String(context.round), context.question),
  )
  await s.node('freeze', { ticket })
  // This suite exercises the control contract with synthetic byte receipts.
  // The separate reference-node suite covers physical encrypted files.
  const data = Buffer.from(
    JSON.stringify({ sessionId: context.sessionId, version: mount.baseVersion + 1, receipt: randomUUID() }),
  )
  const digest = createHash('sha256').update(data).digest('hex'),
    sizeBytes = data.length,
    historyHash = context.historyHash
  return {
    ticket,
    digest,
    sizeBytes,
    historyHash,
    saveProof: proof(ticket, mount, 'save', digest, String(sizeBytes), historyHash),
  }
}
async function setup(t, backend) {
  const s = await setupRuntime(t, backend)
  s.one = (sql, ...args) =>
    s.f.sql((db) => {
      db.exec('PRAGMA busy_timeout=3000')
      return { ...db.prepare(sql).get(...args) }
    })
  s.change = (sql, ...args) =>
    s.f.sql((db) => {
      db.exec('PRAGMA busy_timeout=3000')
      return db.prepare(sql).run(...args)
    }, false)
  s.next = (sessionId, expectedRound) =>
    s.f.ok(
      '/api/v1/conversations/submit',
      { sessionId, expectedRound, submissionId: randomUUID(), text: '继续核验' },
      'READER',
    )
  return s
}
async function advance(s, request = randomUUID()) {
  const run = await s.claim(request)
  assert.equal(run.state, 'leasing')
  await s.mount(run)
  const snapshot = await freeze(s, run)
  const stored = await s.node('save', snapshot)
  assert.equal(stored.checkpointVersion, run.mount.baseVersion + 1)
  assert.equal((await s.node('release', cleanup(run))).state, 'done')
  return { run, snapshot }
}
for (const backend of backends) {
  test(
    backend + ' workspace | exclusive mount, immutable snapshot, same session after restart',
    async (t) => {
      const s = await setup(t, backend)
      const { sessionId } = await s.submit()
      const plan = await s.claim('first')
      const { ticket, mount } = plan
      assert.deepEqual(await s.claim('first'), plan)
      assert.deepEqual(await s.claim('parallel'), { state: 'idle' })
      assert.equal(mount.baseVersion, 0)
      assert.equal(mount.copyId, '')
      assert.equal(mount.writerEpoch, 1)
      assert.deepEqual(s.one('SELECT isolation,state FROM m_writer_grant'), {
        isolation: 'private_copy',
        state: 'reserved',
      })
      for (const patch of [
        { workspaceId: randomUUID() },
        { mountId: randomUUID() },
        { copyId: randomUUID() },
        { baseVersion: 1 },
        { baseDigest: hash('wrong') },
        { writerEpoch: 2 },
        { candidateId: randomUUID() },
      ]) {
        await s.deny(...conflict, 'mount', mountCall(plan, patch))
      }
      await s.deny(...conflict, 'mount', { ...mountCall(plan), mountProof: hash('different') })
      assert.equal(s.one('SELECT count(*) n FROM m_provider_resource').n, 0)
      await s.mount(plan)
      assert.deepEqual(s.one('SELECT state FROM m_mount_request'), { state: 'attached' })
      assert.equal(s.one('SELECT state FROM m_writer_grant').state, 'active')
      const save = await freeze(s, plan)
      await s.deny(...conflict, 'save', { ...save, sizeBytes: save.sizeBytes + 1 })
      await s.deny(...changed, 'save', { ...save, historyHash: hash('wrong') })
      assert.equal(s.one('SELECT count(*) n FROM m_checkpoint').n, 0)
      const saved = await s.node('save', save)
      assert.deepEqual(saved, { state: 'finalizing', checkpointVersion: 1 })
      assert.deepEqual(await s.node('save', save), saved)
      assert.deepEqual(s.one('SELECT checkpoint_ver,usable FROM m_workspace_head'), {
        checkpoint_ver: 1,
        usable: 0,
      })
      await s.deny(...conflict, 'release', { ...cleanup(plan), detachProof: hash('wrong') })
      assert.equal(s.one('SELECT state FROM m_writer_grant').state, 'active')
      await s.node('release', cleanup(plan))
      assert.equal(s.one('SELECT usable FROM m_workspace_head').usable, 1)
      assert.equal(s.one('SELECT state FROM m_writer_grant').state, 'revoked')
      assert.equal(s.one('SELECT state FROM m_mount_request').state, 'invalidated')
      assert.equal(s.one("SELECT state FROM m_storage_copy WHERE kind='working'").state, 'erased')
      assert.deepEqual(
        s.one("SELECT copy_id,digest,immutable,state FROM m_storage_copy WHERE kind='snapshot'"),
        { copy_id: mount.candidateId, digest: save.digest, immutable: 1, state: 'ready' },
      )
      assert.throws(() => s.change('UPDATE m_checkpoint SET auth_rev=auth_rev+1'))
      await s.f.start()
      await s.next(sessionId, 1)
      const second = await s.claim()
      assert.equal(second.mount.workspaceId, mount.workspaceId)
      assert.equal(second.mount.copyId, mount.candidateId)
      assert.equal(second.mount.baseDigest, save.digest)
      assert.equal(second.mount.historyHash, save.historyHash)
      assert.equal(second.mount.baseVersion, 1)
      assert.equal(second.mount.writerEpoch, 2)
      assert.notEqual(second.mount.candidateId, mount.candidateId)
      assert.deepEqual((await s.claim('first')).mount, mount)
      assert.equal((await s.node('release', cleanup(plan))).state, 'done')
      assert.equal(s.one("SELECT writer_epoch FROM m_writer_grant WHERE state='reserved'").writer_epoch, 2)
      await s.deny(...conflict, 'mount', mountCall(second, { copyId: randomUUID() }))
      await s.mount(second)
      const final = await freeze(s, second)
      assert.notEqual(final.historyHash, save.historyHash)
      await s.node('save', final)
      await s.node('release', cleanup(second))
      assert.deepEqual(
        s.one('SELECT checkpoint_ver,parent_ver,writer_epoch FROM m_checkpoint WHERE checkpoint_ver=2'),
        { checkpoint_ver: 2, parent_ver: 1, writer_epoch: 2 },
      )
      assert.deepEqual(await s.node('status', { ticket }), { state: 'done', checkpointVersion: 1 })
    },
  )

  test(
    backend + ' workspace | missing, substituted or rolled-back copies cannot initialize an empty history',
    async (t) => {
      const s = await setup(t, backend)
      const { sessionId } = await s.submit()
      await advance(s)
      await s.next(sessionId, 1)
      const { run, snapshot } = await advance(s)
      await s.next(sessionId, 2)
      const prior = s.one('SELECT identity_hash FROM m_storage_copy WHERE copy_id=?', run.mount.candidateId)
      const noAdvance = async () => {
        await s.deny(...changed, 'claim', { requestId: randomUUID() })
        assert.equal(s.one('SELECT count(*) n FROM m_writer_grant').n, 2)
        assert.equal(s.one("SELECT count(*) n FROM m_job_attempt WHERE state='queued'").n, 1)
      }
      s.change('UPDATE m_workspace_head SET checkpoint_ver=1')
      await noAdvance()
      s.change('UPDATE m_workspace_head SET checkpoint_ver=2')
      s.change("UPDATE m_storage_copy SET state='quarantined' WHERE copy_id=?", run.mount.candidateId)
      await noAdvance()
      s.change(
        "UPDATE m_storage_copy SET state='ready',identity_hash=? WHERE copy_id=?",
        hash('another disk'),
        run.mount.candidateId,
      )
      await noAdvance()
      s.change(
        'UPDATE m_storage_copy SET identity_hash=?,digest=? WHERE copy_id=?',
        prior.identity_hash,
        hash('bad copy'),
        run.mount.candidateId,
      )
      await noAdvance()
      s.change('UPDATE m_storage_copy SET digest=? WHERE copy_id=?', snapshot.digest, run.mount.candidateId)
      const next = await s.claim()
      assert.equal(next.mount.baseVersion, 2)
      s.change("UPDATE m_storage_copy SET state='quarantined' WHERE copy_id=?", run.mount.candidateId)
      await s.deny(...changed, 'mount', mountCall(next))
      assert.equal((await s.node('abort', cleanup(next))).state, 'error')
      assert.equal(s.one('SELECT count(*) n FROM m_writer_grant WHERE ended_ms IS NULL').n, 0)
    },
  )

  test(
    backend + ' workspace | verify private copy and restore proof before disclosing context',
    async (t) => {
      const s = await setup(t, backend)
      await s.submit()
      const plan = await s.claim(),
        { ticket } = plan
      await s.mount(plan)
      const expected = s.one("SELECT location_ref FROM m_storage_copy WHERE kind='working'").location_ref
      s.change("UPDATE m_storage_copy SET location_ref='different-disk' WHERE kind='working'")
      await s.deny(...changed, 'context', { ticket })
      assert.equal(s.one('SELECT count(*) n FROM m_task_step').n, 0)
      s.change("UPDATE m_storage_copy SET location_ref=? WHERE kind='working'", expected)
      s.change('DELETE FROM m_restore_check')
      await s.deny(...changed, 'context', { ticket })
      assert.equal(s.one('SELECT count(*) n FROM m_task_step').n, 0)
      assert.equal((await s.node('abort', cleanup(plan))).state, 'error')
      assert.equal(s.one('SELECT count(*) n FROM m_checkpoint').n, 0)
    },
  )

  test(
    backend + ' workspace | changed workspace and withheld approval cannot publish a saved head',
    async (t) => {
      const s = await setup(t, backend)
      const { sessionId } = await s.submit()
      const plan = await s.claim()
      await s.mount(plan)
      const save = await freeze(s, plan)
      s.change('UPDATE m_workspace SET rev=rev+1')
      await s.deny(...changed, 'save', save)
      assert.equal(s.one('SELECT count(*) n FROM m_checkpoint').n, 0)
      s.change('UPDATE m_workspace SET rev=rev-1')
      await s.node('save', save)
      assert.equal((await s.node('abort', cleanup(plan))).state, 'error')
      assert.deepEqual(s.one('SELECT checkpoint_ver,usable FROM m_workspace_head'), {
        checkpoint_ver: 1,
        usable: 0,
      })
      await s.next(sessionId, 1)
      await s.deny(...changed, 'claim', { requestId: randomUUID() })
      assert.equal(s.one('SELECT count(*) n FROM m_checkpoint').n, 1)
    },
  )
}
