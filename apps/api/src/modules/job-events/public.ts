import { jobEventsQueries } from './repository.generated.ts'
import type { Connection } from '../../infrastructure/storage/repository.ts'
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

// Keep a high-water mark even for an old job that might later be resumed.
// Deleting the job removes the entire stream, including the high-water mark.
export function trimJobEvents(db: Connection, now = Date.now()) {
  // A clock correction can put an older timestamp after a newer one. Remove
  // only a prefix, even if the batch boundary falls inside a single job.
  const cutoff = now - 30 * 86400000
  return jobEventsQueries(db).removeJobEventsByRowid({ at: cutoff }).changes
}

function append(db: Connection, j: Job, type: JobEventKind, detail: Detail = {}) {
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
    const parent = jobEventsQueries(db).getRunsParentByTeamId({
      team: j.team,
      id: event.run,
      idAlternative: j.id,
    })?.parent
    if (typeof parent === 'string') event.parent = parent
  }
  jobEventsQueries(db).addJobEvents({
    team: j.team,
    job: j.id,
    seq,
    at: event.at,
    body: JSON.stringify(event),
  })
  if (seq > windowSize)
    jobEventsQueries(db).removeJobEventsByTeamJob({ team: j.team, job: j.id, seq: seq - windowSize })
}

function ref(db: Connection, team: string, job: string) {
  const row = jobEventsQueries(db).getJobsByTeamId({ team, id: job })
  return row && ({ ...row, runId: row.runId || undefined } as Job | undefined)
}
export function recordTransfer(db: Connection, team: string, job: string, run: string) {
  const j = ref(db, team, job)
  if (j) append(db, j, 'takeover', { run })
}
export function recordRun(db: Connection, team: string, r: Run) {
  const j = r.job && ref(db, team, r.job)
  if (j) append(db, j, r.parent ? 'child' : 'run', { run: r.id, parent: r.parent })
}
export function recordCall(db: Connection, team: string, c: Charge, isolation?: Run['isolation']) {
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
export function recordReceipt(db: Connection, r: OperationRecord) {
  const j = ref(db, r.team, r.job)
  if (j) append(db, j, r.checkedBy ? 'reconciled' : 'receipt', { run: r.run, step: r.id, state: r.state })
}
export function recordCleanup(db: Connection, team: string, r: Run) {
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
export function recordChange(db: Connection, j: WorkItem, prev?: WorkItem) {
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

export function headOf(db: Connection, team: string, job: string) {
  return Number(jobEventsQueries(db).getJobEventsNByTeamJob({ team, job })?.n)
}
export function eventPage(db: Connection, j: Job, after: number, limit = 64): EventPage {
  check(Number.isSafeInteger(after) && after >= 0, '事件游标无效')
  check(Number.isInteger(limit) && limit >= 1 && limit <= 100, '每次可读取 1 到 100 条事件')
  const bounds = jobEventsQueries(db).getJobEventsByTeamJob({ team: j.team, job: j.id })!
  const head = Number(bounds.last)
  let oldest = Number(bounds.first)
  // Older backups can contain a hole. Advertise only the last contiguous
  // suffix so a reconnect does not keep retrying the same missing sequence.
  if (head && head - oldest + 1 !== Number(bounds.total)) {
    oldest = Number(jobEventsQueries(db).getJobEventsSeqByTeamJob({ team: j.team, job: j.id })!.seq)
  }
  const reset = after > head || after < oldest - 1
  const start = reset ? Math.max(0, oldest - 1) : after
  const events = jobEventsQueries(db)
    .listJobEventsBodyByTeamJob({ team: j.team, job: j.id, seq: start, take: limit })
    .map((row) => JSON.parse(String(row.body)) as JobEvent)
  const next = events.at(-1)?.seq ?? start
  return { events, oldest, head, next, reset, more: next < head, status: j.status }
}
