import type { DatabaseSync } from 'node:sqlite'
import type { JobEvent, JobEventKind, EventPage } from '@mira/contracts/jobs/events'
import type { TurnStatus } from '@mira/contracts/jobs'
import type { WorkItem } from '@mira/domain/web'
import type { Run } from '@mira/domain/types'
import type { Charge } from '@mira/domain/billing'
import type { OperationRecord } from '@mira/domain/business'
import { check } from '@mira/runner/guards'

type Job = Pick<WorkItem, 'id' | 'team' | 'session' | 'attempt' | 'status' | 'runId'>
type Detail = Pick<JobEvent, 'run' | 'parent' | 'step' | 'state' | 'chars' | 'tokens' | 'activity'>
const windowSize = 512
const listeners = new WeakMap<DatabaseSync, Map<string, Set<() => void>>>()
// A wake-up has no payload and grants no access. Each reader re-queries durable state.
// Register and recheck the cursor synchronously so writes during a flush cannot be lost.
export function waitForEvent(db: DatabaseSync, team: string, id: string, after: number, signal: AbortSignal) {
  signal.throwIfAborted()
  if (headOf(db, team, id) !== after) return
  return new Promise<void>((resolve) => {
    const registry = listeners.get(db) ?? new Map<string, Set<() => void>>()
    listeners.set(db, registry)
    const key = team + '/' + id
    const active = registry.get(key) ?? new Set<() => void>()
    registry.set(key, active)
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      active.delete(finish)
      if (!active.size) registry.delete(key)
      resolve()
    }
    const timer = setTimeout(finish, 1000)
    active.add(finish)
    signal.addEventListener('abort', finish, { once: true })
  })
}

export function initJobEvents(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobEvents(
      team TEXT NOT NULL, job TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL,
      body TEXT NOT NULL, PRIMARY KEY(team,job,seq));
    CREATE INDEX IF NOT EXISTS job_event_time ON jobEvents(at);
    CREATE TRIGGER IF NOT EXISTS erase_job_events AFTER DELETE ON jobs BEGIN
      DELETE FROM jobEvents WHERE team=OLD.team AND job=OLD.id;
    END;
  `)
}

// Keep a high-water mark even for an old job that might later be resumed.
// Deleting the job removes the entire stream, including the high-water mark.
export function trimJobEvents(db: DatabaseSync, now = Date.now()) {
  // A clock correction can put an older timestamp after a newer one. Remove
  // only a prefix, even if the batch boundary falls inside a single job.
  const cutoff = now - 30 * 86400000
  return db
    .prepare(
      `DELETE FROM jobEvents WHERE rowid IN (
        SELECT e.rowid FROM jobEvents e
        WHERE e.at<? AND EXISTS(
          SELECT 1 FROM jobEvents n WHERE n.team=e.team AND n.job=e.job AND n.seq>e.seq)
        AND NOT EXISTS(
          SELECT 1 FROM jobEvents p WHERE p.team=e.team AND p.job=e.job AND p.seq<e.seq AND p.at>=?)
        ORDER BY e.team,e.job,e.seq LIMIT 1000)`,
    )
    .run(cutoff, cutoff).changes
}

function append(db: DatabaseSync, j: Job, type: JobEventKind, detail: Detail = {}) {
  check(db.isTransaction, '记录进度时缺少任务事务', 500)
  const seq = headOf(db, j.team, j.id) + 1
  const event: JobEvent = {
    id: j.id + '.' + seq,
    job: j.id,
    session: j.session,
    seq,
    at: Date.now(),
    attempt: j.attempt,
    status: j.status,
    type,
    run: j.runId,
    ...detail,
  }
  if (event.run && !event.parent && event.run !== j.runId) {
    const parent = db
      .prepare(
        "SELECT json_extract(body,'$.parent') AS parent FROM runs WHERE team=? AND id=? AND json_extract(body,'$.job')=?",
      )
      .get(j.team, event.run, j.id)?.parent
    if (typeof parent === 'string') event.parent = parent
  }
  db.prepare('INSERT INTO jobEvents(team,job,seq,at,body) VALUES (?,?,?,?,?)').run(
    j.team,
    j.id,
    seq,
    event.at,
    JSON.stringify(event),
  )
  const active = listeners.get(db)?.get(j.team + '/' + j.id)
  if (active) for (const wake of active) wake()
  if (seq > windowSize)
    db.prepare('DELETE FROM jobEvents WHERE team=? AND job=? AND seq<=?').run(j.team, j.id, seq - windowSize)
}

function ref(db: DatabaseSync, team: string, job: string) {
  const row = db
    .prepare(
      `SELECT id,team,session,status,json_extract(body,'$.attempt') as attempt,
    json_extract(body,'$.runId') as runId FROM jobs WHERE team=? AND id=?`,
    )
    .get(team, job)
  return row && ({ ...row, runId: row.runId || undefined } as Job | undefined)
}
export function recordTransfer(db: DatabaseSync, team: string, job: string, run: string) {
  const j = ref(db, team, job)
  if (j) append(db, j, 'takeover', { run })
}
export function recordRun(db: DatabaseSync, team: string, r: Run) {
  const j = r.job && ref(db, team, r.job)
  if (j) append(db, j, r.parent ? 'child' : 'run', { run: r.id, parent: r.parent })
}
export function recordCall(db: DatabaseSync, team: string, c: Charge, isolation?: Run['isolation']) {
  if (!['model', 'workspace'].includes(c.kind) || c.status === 'reserved' || c.status === 'void') return
  const j = ref(db, team, c.root)
  if (!j) return
  const start = c.status === 'running'
  const type =
    c.kind === 'model'
      ? start
        ? 'model'
        : c.pending
          ? 'interrupted'
          : 'modelResult'
      : start
        ? 'workspace'
        : c.status === 'done'
          ? 'released'
          : isolation?.state === 'failed'
            ? 'workspaceFailed'
            : 'cleanup'
  append(db, j, type, {
    run: c.run,
    parent: c.parent,
    state: c.status,
    tokens: c.kind === 'model' && c.input != null && c.output != null ? c.input + c.output : undefined,
  })
}
export function recordReceipt(db: DatabaseSync, r: OperationRecord) {
  const j = ref(db, r.team, r.job)
  if (j) append(db, j, r.checkedBy ? 'reconciled' : 'receipt', { run: r.run, step: r.id, state: r.state })
}
export function recordCleanup(db: DatabaseSync, team: string, r: Run) {
  const j = r.job && ref(db, team, r.job)
  if (j) append(db, j, 'released', { run: r.id, parent: r.parent })
}

const transitions: Record<TurnStatus, JobEventKind> = {
  scheduled: 'scheduled',
  approval: 'approval',
  queued: 'queued',
  running: 'started',
  paused: 'paused',
  error: 'error',
  cancelled: 'cancelled',
  rejected: 'rejected',
  done: 'done',
}
export function recordChange(db: DatabaseSync, j: WorkItem, prev?: WorkItem) {
  const log = (type: JobEventKind, d?: Detail) => append(db, j, type, d)
  if (!prev) log('created')
  if (prev?.status === 'approval' && j.status === 'approval' && prev.assignedReviewer !== j.assignedReviewer)
    log('reassigned')
  if (prev?.status === 'approval' && j.approvedBy && (j.status === 'scheduled' || j.status === 'queued'))
    log('approved')
  if (prev && j.attempt > prev.attempt && prev.status !== 'approval') {
    if ((j.progress?.feedback?.length || 0) > (prev.progress?.feedback?.length || 0)) log('feedback')
    log(prev.status === 'paused' ? 'resumed' : 'retried')
  }
  const steps = new Map(prev?.progress?.steps.map((s) => [s.id, s]))
  for (const s of j.progress?.steps || []) {
    const before = steps.get(s.id)
    if (
      before &&
      before.status === s.status &&
      before.remoteStatus === s.remoteStatus &&
      before.outcome === s.outcome
    )
      continue
    const kind =
      s.kind === 'agent'
        ? 'delegation'
        : s.kind === 'operation'
          ? 'tool'
          : s.kind === 'file' && s.status === 'done'
            ? 'file'
            : 'progress'
    log(kind, { step: s.id, state: s.status, run: s.runId || j.runId })
  }
  if (
    j.status === 'running' &&
    j.activity &&
    (j.activity.at !== prev?.activity?.at ||
      j.activity.phase !== prev?.activity?.phase ||
      j.activity.round !== prev?.activity?.round)
  )
    log('progress', { activity: j.activity })
  if (prev && j.answer && j.answer !== prev.answer) log('text', { chars: j.answer.length })
  if (prev && (j.sources?.length !== prev.sources?.length || j.skills?.length !== prev.skills?.length))
    log('context')
  if (!prev || j.status !== prev.status || j.due !== prev.due)
    log(j.status === 'paused' && j.pauseReason === 'input' ? 'input' : transitions[j.status])
  else if (prev.history?.length !== j.history?.length && j.status !== 'running') log('progress')
}

export function headOf(db: DatabaseSync, team: string, job: string) {
  return Number(db.prepare('SELECT max(seq) AS n FROM jobEvents WHERE team=? AND job=?').get(team, job)?.n)
}
export function eventPage(db: DatabaseSync, j: Job, after: number, limit = 64): EventPage {
  check(Number.isSafeInteger(after) && after >= 0, '事件游标无效')
  check(Number.isInteger(limit) && limit >= 1 && limit <= 100, '每次可读取 1 到 100 条事件')
  const bounds = db
    .prepare(
      'SELECT min(seq) AS first,max(seq) AS last,count(*) AS total FROM jobEvents WHERE team=? AND job=?',
    )
    .get(j.team, j.id)!
  const head = Number(bounds.last)
  let oldest = Number(bounds.first)
  // Older backups can contain a hole. Advertise only the last contiguous
  // suffix so a reconnect does not keep retrying the same missing sequence.
  if (head && head - oldest + 1 !== Number(bounds.total)) {
    oldest = Number(
      db
        .prepare(
          `SELECT e.seq FROM jobEvents e WHERE e.team=? AND e.job=?
      AND NOT EXISTS (SELECT 1 FROM jobEvents p WHERE p.team=e.team AND p.job=e.job AND p.seq=e.seq-1)
      ORDER BY e.seq DESC LIMIT 1`,
        )
        .get(j.team, j.id)!.seq,
    )
  }
  const reset = after > head || after < oldest - 1
  const start = reset ? Math.max(0, oldest - 1) : after
  const events = db
    .prepare('SELECT body FROM jobEvents WHERE team=? AND job=? AND seq>? ORDER BY seq LIMIT ?')
    .all(j.team, j.id, start, limit)
    .map((row) => JSON.parse(String(row.body)) as JobEvent)
  const next = events.at(-1)?.seq ?? start
  return { events, oldest, head, next, reset, more: next < head, status: j.status }
}
