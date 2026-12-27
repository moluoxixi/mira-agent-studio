import { jobsQueries } from './repository.generated.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { AppError, check, uid } from '@mira/runner/guards'
import type { WorkItem } from '@mira/domain/web'
import { recordTransfer } from '../job-events/public.ts'

// The controller owns workflows. A worker owns only a single offline execution.
// A nonce fences an old controller and a monotone epoch fences a replaced run.
export const leaseMs = 18000
const lostLease = () => new AppError('任务执行权已失效，请核对已保存的进度', 409)

type Claim = Pick<WorkItem, 'id' | 'team' | 'attempt' | 'updated'>
export function claimJob(store: Workspace, item: Claim, now = Date.now()) {
  const { id, team, attempt, updated } = item
  const owner = uid()
  const row = jobsQueries(store.db).saveJobLeases({
    attempt,
    owner,
    heartbeat: now,
    until: now + leaseMs,
    id,
    team,
    updated,
  })
  if (!row) return
  let epoch = Number(row.epoch)
  const matches = (when = Date.now()) =>
    !!jobsQueries(store.db).hasJobLeasesByJobTeamAttempt({
      job: id,
      team,
      attempt,
      owner,
      epoch,
      until: when,
    })
  function verify() {
    store.control?.assertOnline()
    if (!matches()) throw lostLease()
  }
  function renew(when = Date.now()) {
    store.control?.assertOnline()
    const changed = jobsQueries(store.db).updateJobLeasesHeartbeatUntilByJobTeamAttempt({
      heartbeat: when,
      until: when + leaseMs,
      job: id,
      team,
      attempt,
      owner,
      epoch,
    }).changes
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
          jobsQueries(store.db).updateJobLeasesEpochByJobTeamAttempt({
            job: id,
            team,
            attempt,
            owner,
            epoch,
            until: Date.now(),
          }).changes,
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
      jobsQueries(store.db).updateJobLeasesUntilByJobTeamAttempt({ job: id, team, attempt, owner, epoch })
    },
  }
}
export type Ownership = NonNullable<ReturnType<typeof claimJob>>

export function keepOwnership(store: Workspace, lease: Ownership, onLoss: () => void) {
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
