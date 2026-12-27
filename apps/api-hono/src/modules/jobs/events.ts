import type { Db03Access } from '../access/public.ts'
import {
  Failure,
  amount,
  changed,
  found,
  hash,
  shape,
  string,
  type Database,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'

export const terminal = new Set(['succeeded', 'failed', 'cancelled', 'rejected'])

export function future(row: Row) {
  return row.number('due_ms') > Date.now() && ['queued', 'waiting', 'needs_input'].includes(row.text('state'))
}

export function summary(row: Row): Json {
  return {
    jobId: row.text('job_id'),
    sessionId: row.text('session_id'),
    attemptId: row.text('attempt_id'),
    state: future(row) ? 'scheduled' : row.text('state'),
    ...(row.number('due_ms') > 0 ? { due: row.number('due_ms') } : {}),
    agentId: row.text('agent_id'),
    version: row.number('version'),
    basisId: row.text('basis_id'),
    round: row.number('round'),
    revision: row.number('revision'),
    updatedMs: row.number('updated_ms'),
    ...(row.fields.tool == null ? {} : { tool: row.text('tool') }),
  }
}

export class JobEvents {
  private readonly db: Database
  private readonly access: Db03Access
  constructor(db: Database, access: Db03Access) {
    this.db = db
    this.access = access
  }
  start(tenant: string, job: string, state: string, attempt: string, now: number) {
    changed(this.db.update('job.source', tenant, job))
    changed(this.db.update('job.stream', tenant, job, job, now))
    this.emit(tenant, job, attempt, 0, state, now)
  }
  private emit(tenant: string, job: string, attempt: string, previous: number, event: string, now: number) {
    changed(this.db.update('job.sequence', tenant, job, previous))
    changed(this.db.update('job.item', tenant, job, previous + 1, event, now))
    changed(this.db.update('job.emit', tenant, job, previous + 1, attempt, event, now))
  }
  transition(row: Row, attempt: string, state: string, retryable = false) {
    const t = row.text('tenant_id'),
      job = row.text('job_id'),
      now = Date.now()
    changed(
      this.db.update('job.advance', state, attempt, now, t, job, row.number('revision'), row.text('state')),
    )
    changed(this.db.update('job.attemptState', state, retryable ? 1 : 0, t, job, attempt))
    this.emit(t, job, attempt, row.number('last_seq'), state, now)
    return found(this.db.one('job.get', t, job))
  }
  page(a: Db03Actor, row: Row, input: Json) {
    shape(input, 'jobId', 'after_seq')
    let after = amount(input, 'after_seq')
    const last = row.number('last_seq'),
      state = row.text('state'),
      job = row.text('job_id')
    const items: Json[] = [],
      result: Json = { lastSeq: last, terminal: terminal.has(state), items }
    if (state === 'running' || state === 'succeeded') {
      const current = this.db.one('job.answer', a.tenant, job, row.text('attempt_id'))
      if (current && ['partial', 'stream'].includes(current.text('phase')))
        result.answer = this.read(a, row, current)
    }
    if (after + 1 < row.number('first_seq') || after > last)
      return { ...result, reset: true, snapshot: summary(row) }
    for (const event of this.db.all('job.events', a.tenant, job, after)) {
      if (event.number('seq') !== ++after) throw new Failure(409, 'SOURCE_GAP')
      items.push({
        seq: after,
        attemptId: event.text('attemptId'),
        type: event.text('type'),
        occurredMs: event.number('occurredMs'),
      })
    }
    if (!items.length && after < last) throw new Failure(409, 'SOURCE_GAP')
    return result
  }
  snapshot(a: Db03Actor, row: Row, text: string, phase: string) {
    let now = Date.now()
    const job = row.text('job_id'),
      attempt = row.text('attempt_id')
    const prior = this.db.one('job.answer', a.tenant, job, attempt)
    if (prior) {
      if (phase === 'partial' && now - prior.number('updated_ms') < 150) return
      now = Math.max(now, prior.number('updated_ms') + 1)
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
      this.db.update(
        'job.snapshot',
        a.tenant,
        job,
        attempt,
        this.access.putContent(a, 'answer', snapshot),
        hash(text),
        text.length,
        now,
        phase,
      ),
    )
    if (prior) changed(this.db.update('job.dropPartial', a.tenant, prior.text('content_id')))
  }
  finish(a: Db03Actor, row: Row, text: string, phase: string) {
    if (phase !== 'receipt')
      changed(this.db.update('job.receipt', a.tenant, row.text('attempt_id'), hash(text), Date.now()))
    this.snapshot(a, row, text, phase)
    this.transition(row, row.text('attempt_id'), 'succeeded')
  }
  answer(a: Db03Actor, row: Row) {
    if (row.text('state') !== 'succeeded') throw new Failure(409, 'ANSWER_PENDING')
    const saved = found(this.db.one('job.answer', a.tenant, row.text('job_id'), row.text('attempt_id')))
    if (saved.text('phase') === 'partial') throw Failure.unavailable()
    return this.read(a, row, saved)
  }
  private read(a: Db03Actor, row: Row, saved: Row) {
    const data = this.access.content(a, 'answer', saved.text('content_id'))
    const text = string(data, 'text')
    if (
      text.length !== saved.number('utf16_length') ||
      hash(text) !== saved.text('digest') ||
      row.text('attempt_id') !== data.attemptId
    )
      throw Failure.unavailable()
    return data
  }
}
