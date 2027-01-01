import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
import {
  Failure,
  amount,
  bool,
  changed,
  found,
  hash,
  id,
  positive,
  shape,
  string,
  type Actor,
  type Database,
  type Json,
} from '../core/public.ts'
import { JobsStore } from './store.generated.ts'

export const terminal = new Set(['succeeded', 'failed', 'cancelled', 'rejected'])

export function future(row: Views['JobGetView']) {
  return row.due_ms > Date.now() && ['queued', 'waiting', 'needs_input'].includes(row.state)
}

export function summary(row: Views['JobGetView']): Json {
  return {
    jobId: row.job_id,
    sessionId: row.session_id,
    attemptId: row.attempt_id,
    state: future(row) ? 'scheduled' : row.state,
    ...(row.due_ms > 0 ? { due: row.due_ms } : {}),
    agentId: row.agent_id,
    version: row.version,
    basisId: row.basis_id,
    round: row.round,
    revision: row.revision,
    updatedMs: row.updated_ms,
    ...(row.tool == null ? {} : { tool: row.tool }),
  }
}

export class JobEvents {
  readonly #jobsStore: JobsStore

  private readonly access: Access
  constructor(db: Database, access: Access) {
    this.#jobsStore = new JobsStore(db)

    this.access = access
  }
  start(tenant: string, job: string, state: string, attempt: string, now: number) {
    changed(this.#jobsStore.jobSource({ tenantId: tenant, streamId: job }))
    changed(this.#jobsStore.jobStream({ tenantId: tenant, streamId: job, jobId: job, attachedMs: now }))
    this.emit(tenant, job, attempt, 0, state, now)
  }
  private emit(tenant: string, job: string, attempt: string, previous: number, event: string, now: number) {
    changed(this.#jobsStore.jobSequence({ tenantId: tenant, jobId: job, lastSeq: previous }))
    changed(
      this.#jobsStore.jobItem({
        tenantId: tenant,
        streamId: job,
        sourceSeq: previous + 1,
        kind: event,
        occurredMs: now,
      }),
    )
    changed(
      this.#jobsStore.jobEmit({
        tenantId: tenant,
        jobId: job,
        seq: previous + 1,
        attemptId: attempt,
        type: event,
        occurredMs: now,
      }),
    )
  }
  transition(row: Views['JobGetView'], attempt: string, state: string, retryable = false) {
    const t = row.tenant_id,
      job = row.job_id,
      now = Date.now()
    changed(
      this.#jobsStore.jobAdvance({
        state,
        attemptId: attempt,
        updatedMs: now,
        tenantId: t,
        jobId: job,
        revision: row.revision,
        previousState: row.state,
      }),
    )
    changed(
      this.#jobsStore.jobAttemptState({
        state,
        retryable: retryable ? 1 : 0,
        tenantId: t,
        jobId: job,
        attemptId: attempt,
      }),
    )
    this.emit(t, job, attempt, row.last_seq, state, now)
    return found(this.#jobsStore.jobGet({ tenantId: t, jobId: job }))
  }
  page(a: Actor, row: Views['JobGetView'], input: Json) {
    const stateOnly = Object.hasOwn(input, 'stateOnly') && bool(input, 'stateOnly')
    let seen = '',
      updated = 0
    if (Object.hasOwn(input, 'seenAttempt')) {
      shape(input, 'jobId', 'after_seq', 'seenAttempt', 'seenUpdatedMs')
      seen = id(input, 'seenAttempt')
      updated = positive(input, 'seenUpdatedMs')
    } else if (Object.hasOwn(input, 'stateOnly')) shape(input, 'jobId', 'after_seq', 'stateOnly')
    else shape(input, 'jobId', 'after_seq')
    let after = amount(input, 'after_seq')
    const last = row.last_seq,
      state = row.state,
      job = row.job_id
    const items: Json[] = [],
      result: Json = { lastSeq: last, terminal: terminal.has(state), items }
    if (!stateOnly && (state === 'running' || state === 'succeeded')) {
      const current = this.#jobsStore.jobAnswer({ tenantId: a.tenant, jobId: job, attemptId: row.attempt_id })
      if (
        current &&
        ['partial', 'stream'].includes(current.phase) &&
        (seen !== row.attempt_id || current.updated_ms > updated)
      )
        result.answer = this.read(a, row, current)
    }
    if (after + 1 < row.first_seq || after > last) return { ...result, reset: true, snapshot: summary(row) }
    if (after === last) return result
    for (const event of this.#jobsStore.jobEvents({ tenantId: a.tenant, jobId: job, seq: after })) {
      if (event.seq !== ++after) throw new Failure(409, 'SOURCE_GAP')
      items.push({
        seq: after,
        attemptId: event.attemptId,
        type: event.type,
        occurredMs: event.occurredMs,
      })
    }
    if (!items.length && after < last) throw new Failure(409, 'SOURCE_GAP')
    return result
  }
  snapshot(a: Actor, row: Views['JobGetView'], text: string, phase: string) {
    let now = Date.now()
    const job = row.job_id,
      attempt = row.attempt_id
    const prior = this.#jobsStore.jobAnswer({ tenantId: a.tenant, jobId: job, attemptId: attempt })
    if (prior) {
      if (phase === 'partial' && now - prior.updated_ms < 150) return
      now = Math.max(now, prior.updated_ms + 1)
    }
    const snapshot = {
      text,
      attemptId: attempt,
      updatedMs: now,
      offset: 0,
      length: text.length,
      finished: phase !== 'partial',
    }
    changed(
      this.#jobsStore.jobSnapshot({
        tenantId: a.tenant,
        jobId: job,
        attemptId: attempt,
        contentId: this.access.putContent(a, 'answer', snapshot),
        digest: hash(text),
        utf16Length: text.length,
        updatedMs: now,
        phase,
      }),
    )
    if (prior) changed(this.#jobsStore.jobDropPartial({ tenantId: a.tenant, contentId: prior.content_id }))
  }
  finish(a: Actor, row: Views['JobGetView'], text: string, phase: string) {
    if (phase !== 'receipt')
      changed(
        this.#jobsStore.jobReceipt({
          tenantId: a.tenant,
          attemptId: row.attempt_id,
          answerDigest: hash(text),
          receivedMs: Date.now(),
        }),
      )
    this.snapshot(a, row, text, phase)
    this.transition(row, row.attempt_id, 'succeeded')
  }
  answer(a: Actor, row: Views['JobGetView']) {
    if (row.state !== 'succeeded') throw new Failure(409, 'ANSWER_PENDING')
    const saved = found(
      this.#jobsStore.jobAnswer({ tenantId: a.tenant, jobId: row.job_id, attemptId: row.attempt_id }),
    )
    if (saved.phase === 'partial') throw Failure.unavailable()
    return this.read(a, row, saved)
  }
  private read(a: Actor, row: Views['JobGetView'], saved: Views['JobAnswerView']) {
    const data = this.access.content(a, 'answer', saved.content_id)
    const text = string(data, 'text')
    if (
      text.length !== saved.utf16_length ||
      hash(text) !== saved.digest ||
      row.attempt_id !== data.attemptId
    )
      throw Failure.unavailable()
    return data
  }
}
