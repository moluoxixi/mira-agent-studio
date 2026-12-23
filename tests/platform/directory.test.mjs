import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFileSync, renameSync, symlinkSync, unlinkSync } from 'node:fs'
import { join, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { backends, fixture, user } from './fixture.mjs'

const status = '/api/v1/directory/status',
  preview = '/api/v1/directory/preview',
  apply = '/api/v1/directory/apply',
  session = '/api/v1/session'
const person = (id, actor) => ({
  id,
  name: '同名人员',
  active: true,
  departmentId: 'sales',
  ...(actor ? { actor } : {}),
})
function snapshot(sequence = 1, patch = {}) {
  return {
    version: 1,
    tenant: 'north',
    linkId: 'hr',
    scope: 'staff',
    sequence,
    cursor: 'v' + sequence,
    capturedAt: Date.now(),
    intervalSeconds: 1,
    maxAgeSeconds: 300,
    complete: true,
    departments: [
      { id: 'hq', name: '总部' },
      { id: 'sales', name: '门店', parentId: 'hq' },
    ],
    people: [person('hq', 'lin'), person('p2', 'song'), person('pending')],
    ...patch,
  }
}

async function setup(t, backend) {
  const f = await fixture(t, backend)
  f.config.actors.push(
    user('north', 'ADMIN'),
    user('north', 'READER', 'lin', false),
    user('north', 'SECOND', 'song', false),
    user('south', 'SOUTH'),
    user('south', 'OTHER', 'lin', false),
  )
  f.env.MIRA_DIRECTORY_ROOT = f.dir
  f.publish = (body, tenant = 'north') => {
    const file = join(f.dir, tenant + '.json')
    writeFileSync(file + '.tmp', JSON.stringify(body))
    renameSync(file + '.tmp', file)
  }
  f.row = (sql) =>
    f.sql((db) => {
      db.exec('PRAGMA busy_timeout=3000')
      return { ...db.prepare(sql).get() }
    })
  await f.start()
  return f
}
async function until(predicate) {
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    if (await predicate()) return
    await delay(125)
  }
  assert.fail('目录任务未在截止时间内完成')
}
for (const backend of backends) {
  test(
    backend + ' directory | the same root still matches after restart with a trailing separator',
    async (t) => {
      const f = await setup(t, backend)
      f.publish(snapshot(1, { intervalSeconds: 60 }))
      const { batchId } = await f.ok(preview)
      await f.ok(apply, { batchId })
      f.env.MIRA_DIRECTORY_ROOT = f.dir + sep + '.' + sep
      await f.start()
      assert.equal((await f.ok(status)).state, 'active')
      f.publish(snapshot(2, { intervalSeconds: 60 }))
      const next = await f.ok(preview)
      assert.equal(next.requiresReview, false)
      assert.equal((await f.ok(apply, { batchId: next.batchId })).sequence, 2)
    },
  )

  test(backend + ' directory | a linked snapshot is a conflict, not a missing source', async (t) => {
    const f = await setup(t, backend)
    f.publish(snapshot(), 'copy')
    symlinkSync(join(f.dir, 'copy.json'), join(f.dir, 'north.json'))
    assert.equal((await f.ok(status)).state, 'blocked')
    await f.reject(409, 'DIRECTORY_CONFLICT', preview)
    assert.equal(f.row('SELECT count(*) n FROM m_sync_batch').n, 0)
  })

  test(backend + ' directory | preview, bind, revalidation, stable IDs and isolation', async (t) => {
    const f = await setup(t, backend)
    assert.equal((await f.ok(status)).state, 'unconfigured')
    await f.reject(403, 'FORBIDDEN', preview, {}, 'READER')
    await f.reject(400, 'INVALID_REQUEST', status, { tenant: 'south' })
    const data = snapshot(1, { intervalSeconds: 30 })
    f.publish(data)
    assert.equal((await f.ok(status)).state, 'waiting')
    const p = await f.ok(preview)
    assert.deepEqual(p, {
      batchId: p.batchId,
      sequence: 1,
      departments: 2,
      people: 3,
      added: 3,
      changed: 0,
      disabled: 0,
      pending: 1,
      requiresReview: true,
    })
    assert.deepEqual(await f.ok(preview), p)
    assert.equal((await f.ok(status)).reviewing, true)
    await f.reject(404, 'NOT_VISIBLE', apply, { batchId: p.batchId }, 'SOUTH')
    data.people[0].name = '变更后的姓名'
    f.publish(data)
    await f.reject(409, 'RECONFIRM_REQUIRED', apply, { batchId: p.batchId })
    const { batchId } = await f.ok(preview)
    assert.notEqual(batchId, p.batchId)
    await f.reject(409, 'RECONFIRM_REQUIRED', apply, { batchId: p.batchId })
    const applied = await f.ok(apply, { batchId })
    assert.deepEqual(applied, {
      state: 'active',
      reviewing: false,
      sequence: 1,
      departments: 2,
      people: 3,
      inactive: 0,
      lastSuccessMs: data.capturedAt,
      dueMs: applied.dueMs,
    })
    assert.deepEqual(await f.ok(apply, { batchId }), applied)
    assert.equal(f.row('SELECT count(*) n FROM m_directory_edge WHERE enabled=1').n, 4)
    assert.equal(f.row("SELECT count(*) n FROM m_sync_batch WHERE state='applied'").n, 1)
    assert.equal(f.row("SELECT count(*) n FROM m_directory_object WHERE external_id='hq'").n, 2)
    assert.equal(
      f.row(
        "SELECT count(*) n FROM m_tenant_content WHERE schema_code='sync_page.payload' AND instr(cipher_body,cast('变更后的姓名' AS blob))>0",
      ).n,
      0,
    )
    assert.equal((await f.ok(session, {}, 'READER')).actor, 'lin')
    assert.equal((await f.ok(status, {}, 'SOUTH')).state, 'unconfigured')
    await f.reject(409, 'DIRECTORY_CONFLICT', preview)
    for (const patch of [
      { complete: false },
      { tenant: 'south' },
      { scope: 'changed' },
      { linkId: 'other' },
      { cursor: 'v1' },
      { people: [] },
      { departments: [{ id: 'sales', name: '部门', parentId: 'no' }] },
      { departments: [{ id: 'sales', name: '部门', parentId: 'sales' }] },
      { people: [person('hq', 'song')] },
      { people: [person('other', 'lin')] },
      { people: [person('hq', 'unknown')] },
      { people: [person('dup'), person('dup')] },
      { people: [person('a', 'lin'), person('b', 'lin')] },
    ]) {
      f.publish(snapshot(2, patch))
      await f.reject(409, 'DIRECTORY_CONFLICT', preview)
    }
    assert.equal((await f.ok(status)).state, 'blocked')
    assert.equal(f.row('SELECT cursor_ref FROM m_directory_link').cursor_ref, 'v1')
  })

  test(
    backend + ' directory | scheduled full snapshot changes, stop barriers, manual batch checks',
    async (t) => {
      const f = await setup(t, backend)
      f.publish(snapshot())
      const { batchId } = await f.ok(preview)
      await f.ok(apply, { batchId })
      const next = snapshot(2)
      next.people[0].active = false
      next.people[1].departmentId = 'hq'
      f.publish(next)
      await until(async () => (await f.ok(status)).sequence === 2)
      await f.reject(403, 'FORBIDDEN', session, {}, 'READER')
      assert.equal((await f.ok(session, {}, 'OTHER')).actor, 'lin')
      const barrier = 'SELECT member_id,stop_rev,source_ver FROM m_membership_barrier'
      assert.deepEqual(f.row(barrier), { member_id: 'lin', stop_rev: 1, source_ver: '2' })
      assert.equal(f.row('SELECT count(*) n FROM m_directory_edge WHERE enabled=1').n, 3)
      f.publish(snapshot(3))
      await f.reject(409, 'DIRECTORY_CONFLICT', preview)
      await until(
        () =>
          f.row("SELECT count(*) n FROM m_audit_event WHERE action_code='schedule' AND result='failed'").n >
          0,
      )
      assert.equal(f.row('SELECT cursor_ref FROM m_directory_link').cursor_ref, 'v2')
      f.publish(snapshot(3, { people: [{ ...person('hq', 'lin'), active: false }] }))
      const change = await f.ok(preview)
      assert.equal(change.requiresReview, true)
      assert.equal(change.disabled, 2)
      await f.ok(session, {}, 'SECOND')
      await f.ok(apply, { batchId: change.batchId })
      await f.reject(403, 'FORBIDDEN', session, {}, 'SECOND')
      assert.equal(f.row('SELECT count(*) n FROM m_membership_barrier').n, 2)
      unlinkSync(join(f.dir, 'north.json'))
      await f.start()
      await f.reject(403, 'FORBIDDEN', session, {}, 'READER')
      assert.equal((await f.ok(status)).state, 'blocked')
      assert.equal((await f.ok(status)).sequence, 3)
    },
  )

  test(
    backend + ' directory | verified single departure supersedes ordinary preview without advancing cursor',
    async (t) => {
      const f = await setup(t, backend)
      const departure = '/api/v1/directory/departure',
        stop = '/api/v1/directory/stop'
      f.publish(snapshot(1, { intervalSeconds: 30 }))
      const { batchId } = await f.ok(preview)
      await f.ok(apply, { batchId })
      await f.reject(503, 'CAPABILITY_UNAVAILABLE', departure)
      const pending = snapshot(2, { people: [person('hq', 'lin')] })
      f.publish(pending)
      const unapproved = await f.ok(preview)
      assert.equal(unapproved.requiresReview, true)
      const event = {
        version: 1,
        tenant: 'north',
        linkId: 'hr',
        scope: 'staff',
        sequence: 3,
        capturedAt: Date.now(),
        externalId: 'hq',
        actor: 'lin',
        active: false,
        proof: 'ticket-3',
      }
      await f.reject(403, 'FORBIDDEN', departure, {}, 'READER')
      await f.reject(400, 'INVALID_REQUEST', stop, { actor: 'lin', confirmation: 'bad' })
      for (const invalid of [
        { tenant: 'south' },
        { sequence: 1 },
        { active: true },
        { actor: 'song' },
        { externalId: 'p2' },
        { scope: 'another' },
      ]) {
        f.publish({ ...event, ...invalid }, 'north.stop')
        await f.reject(409, 'DIRECTORY_CONFLICT', departure)
      }
      f.publish(event, 'north.stop')
      const initial = await f.ok(departure)
      assert.deepEqual(initial, {
        actor: 'lin',
        externalId: 'hq',
        sequence: 3,
        applied: false,
        confirmation: initial.confirmation,
      })
      f.publish({ ...event, proof: 'new-ticket' }, 'north.stop')
      await f.reject(409, 'RECONFIRM_REQUIRED', stop, { confirmation: initial.confirmation })
      await f.ok(session, {}, 'READER')
      const { confirmation } = await f.ok(departure)
      const stopped = await f.ok(stop, { confirmation })
      assert.equal(stopped.sequence, 1)
      assert.equal(stopped.inactive, 1)
      assert.equal(stopped.reviewing, false)
      assert.equal((await f.ok(departure)).applied, true)
      assert.deepEqual(await f.ok(stop, { confirmation }), stopped)
      await f.reject(403, 'FORBIDDEN', session, {}, 'READER')
      await f.ok(session, {}, 'OTHER')
      await f.ok(session, {}, 'SECOND')
      await f.reject(409, 'RECONFIRM_REQUIRED', apply, { batchId: unapproved.batchId })
      await f.reject(409, 'DIRECTORY_CONFLICT', preview)
      assert.deepEqual(f.row('SELECT cursor_ref,snapshot_key FROM m_directory_link'), {
        cursor_ref: 'v1',
        snapshot_key: '1',
      })
      assert.equal(f.row('SELECT count(*) n FROM m_membership_barrier').n, 1)
      f.publish(snapshot(4))
      await f.reject(409, 'DIRECTORY_CONFLICT', preview)
      const fresh = snapshot(3)
      fresh.people[0].active = false
      f.publish(fresh)
      const renewed = await f.ok(preview)
      assert.equal(renewed.disabled, 0)
      const next = await f.ok(apply, { batchId: renewed.batchId })
      assert.equal(next.sequence, 3)
      assert.equal(next.state, 'active')
      assert.equal(f.row("SELECT count(*) n FROM m_sync_batch WHERE mode='delta'").n, 1)
      assert.equal(f.row('SELECT count(*) n FROM m_membership_barrier').n, 1)
      await f.reject(403, 'FORBIDDEN', session, {}, 'READER')
    },
  )

  test(backend + ' directory | expired snapshot, fresh review and disabled scheduler', async (t) => {
    const f = await setup(t, backend)
    f.publish(snapshot(1, { maxAgeSeconds: 2 }))
    const { batchId } = await f.ok(preview)
    await f.ok(apply, { batchId })
    await f.ok(session, {}, 'READER')
    // Changing the plan already requires review. Crossing the freshness boundary adds another reason.
    f.publish(snapshot(2))
    const beforeExpiry = await f.ok(preview)
    assert.equal(beforeExpiry.requiresReview, true)
    await until(async () => (await f.ok(status)).state === 'stale')
    await f.reject(403, 'FORBIDDEN', session, {}, 'READER')
    await f.reject(409, 'RECONFIRM_REQUIRED', apply, { batchId: beforeExpiry.batchId })
    assert.equal(f.row('SELECT cursor_ref FROM m_directory_link').cursor_ref, 'v1')
    const fresh = await f.ok(preview)
    assert.notEqual(fresh.batchId, beforeExpiry.batchId)
    assert.equal(fresh.requiresReview, true)
    await f.ok(apply, { batchId: fresh.batchId })
    await f.ok(session, {}, 'READER')
    delete f.env.MIRA_DIRECTORY_ROOT
    await f.start()
    assert.equal((await f.ok(status)).state, 'disabled')
    await f.reject(503, 'CAPABILITY_UNAVAILABLE', preview)
  })
}
