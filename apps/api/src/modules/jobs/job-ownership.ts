import type { DatabaseSync } from 'node:sqlite'
import type { Store } from '../../infrastructure/storage/store.ts'
import { AppError, check, uid } from '@mira/runner/guards'
import type { WorkItem } from '@mira/domain/web'
import { recordTransfer } from './job-events.ts'

// The controller owns workflows. A worker owns only a single offline execution.
// A nonce fences an old controller and a monotone epoch fences a replaced run.
export const leaseMs = 18000
export function initOwnership(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS jobLeases(
    job TEXT PRIMARY KEY,team TEXT NOT NULL,attempt INTEGER NOT NULL,owner TEXT NOT NULL,
    epoch INTEGER NOT NULL,heartbeat INTEGER NOT NULL,until INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS erase_job_owner AFTER DELETE ON jobs BEGIN
      DELETE FROM jobLeases WHERE job=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS finish_job_owner AFTER UPDATE OF status ON jobs
      WHEN NEW.status<>'running' AND OLD.status='running' BEGIN
        UPDATE jobLeases SET until=0 WHERE job=OLD.id;
      END;`)
}
export const lostLease = () => new AppError('任务执行权已失效，请核对已保存的进度', 409)

type Claim = Pick<WorkItem, 'id' | 'team' | 'attempt' | 'updated'>
export function claimJob(store: Store, item: Claim, now = Date.now()) {
  const { id, team, attempt, updated } = item
  const owner = uid()
  const row = store.db
    .prepare(
      `INSERT INTO jobLeases(job,team,attempt,owner,epoch,heartbeat,until)
    SELECT id,team,?,?,1,?,? FROM jobs WHERE id=? AND team=? AND updated=? AND due<=?
      AND status IN ('queued','scheduled') AND json_extract(body,'$.attempt')=?
    ON CONFLICT(job) DO UPDATE SET attempt=excluded.attempt,owner=excluded.owner,
      epoch=jobLeases.epoch+1,heartbeat=excluded.heartbeat,until=excluded.until
    WHERE jobLeases.team=excluded.team AND jobLeases.until<=?
    RETURNING epoch`,
    )
    .get(attempt, owner, now, now + leaseMs, id, team, updated, now, attempt, now)
  if (!row) return
  let epoch = Number(row.epoch)
  const key = () => [id, team, attempt, owner, epoch] as const
  const where = 'job=? AND team=? AND attempt=? AND owner=? AND epoch=?'
  const matches = (when = Date.now()) =>
    !!store.db.prepare('SELECT 1 FROM jobLeases WHERE ' + where + ' AND until>?').get(...key(), when)
  function verify() {
    store.control?.assertOnline()
    if (!matches()) throw lostLease()
  }
  function renew(when = Date.now()) {
    store.control?.assertOnline()
    const changed = store.db
      .prepare('UPDATE jobLeases SET heartbeat=?,until=? WHERE ' + where + ' AND until>?')
      .run(when, when + leaseMs, ...key(), when).changes
    if (!changed) throw lostLease()
  }
  return {
    id,
    team,
    attempt,
    owner,
    get epoch() {
      return epoch
    },
    verify,
    matches,
    renew,
    async transfer(run: string) {
      verify()
      store.atomic(() => {
        check(
          store.db
            .prepare('UPDATE jobLeases SET epoch=epoch+1 WHERE ' + where + ' AND until>?')
            .run(...key(), Date.now()).changes,
          '任务执行权已变化',
          409,
        )
        recordTransfer(store.db, team, id, run)
      })
      epoch++
      await store.control?.flush()
      verify()
    },
    release() {
      store.db.prepare('UPDATE jobLeases SET until=0 WHERE ' + where + ' AND until<>0').run(...key())
    },
  }
}
export type Ownership = NonNullable<ReturnType<typeof claimJob>>

export function keepOwnership(store: Store, lease: Ownership, onLoss: () => void) {
  let stopped = false
  const timer = setInterval(() => {
    if (stopped) return
    try {
      lease.renew()
      void store.control?.flush().catch(() => {
        if (!stopped) onLoss()
      })
    } catch {
      onLoss()
    }
  }, leaseMs / 4)
  timer.unref()
  return () => {
    stopped = true
    clearInterval(timer)
    lease.release()
  }
}
