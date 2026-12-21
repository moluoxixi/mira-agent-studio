import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { uid } from '../../../src/domain/core.ts'
import { claimJob, leaseMs } from '../../../src/modules/jobs/job-ownership.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import type { WorkItem } from '@mira/domain/web'

function claim(t: TestContext) {
  const store = new Store(':memory:')
  t.after(() => store.db.close())
  const j = {
    id: uid(),
    team: uid(),
    owner: uid(),
    session: uid(),
    status: 'queued',
    attempt: 1,
    updated: 1,
    due: 0,
  } as WorkItem
  store.db
    .prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)')
    .run(j.id, j.team, j.owner, j.session, j.status, 0, 1, JSON.stringify(j))
  return { store, j }
}
test('ARCH-07 · 原子领取、续租与过期再分配，迟到的旧所有者无法续租、提交或释放新租约', async (t) => {
  const { store, j } = claim(t)
  const before = Date.now() - 3 * leaseMs
  assert.equal(claimJob(store, { ...j, attempt: 2 }, before), undefined)
  const first = claimJob(store, j, before)!
  assert.equal(claimJob(store, j, before + 1), undefined)
  first.renew(before + 10)
  assert.equal(claimJob(store, j, before + leaseMs + 1), undefined)
  const second = claimJob(store, j)!
  assert.equal(second.epoch, first.epoch + 1)
  assert.throws(() => first.renew())
  await assert.rejects(first.transfer(uid()))
  first.release()
  second.verify()
  store.db.prepare("UPDATE jobs SET status='running' WHERE id=?").run(j.id)
  await second.transfer(uid())
  assert.equal(second.epoch, 3)
  store.db.prepare("UPDATE jobs SET status='cancelled' WHERE id=?").run(j.id)
  assert.throws(() => second.verify())
  store.db.prepare('DELETE FROM jobs WHERE id=?').run(j.id)
  assert.equal(store.db.prepare('SELECT * FROM jobLeases').get(), undefined)
})
