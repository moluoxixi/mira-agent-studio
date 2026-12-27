import {
  Database,
  Failure,
  amount,
  asObject,
  changed,
  choice,
  conflict,
  digest,
  found,
  hash,
  id,
  list,
  only,
  positive,
  shape,
  string,
  text,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { GovernanceJobs } from './governance.ts'
import { VerificationTable } from './table.ts'
import { synthetic } from './retest.ts'

export class Quality {
  private readonly db: Database
  private readonly access: Db03Access
  private readonly jobs: GovernanceJobs
  constructor(db: Database, access: Db03Access, jobs: GovernanceJobs) {
    this.db = db
    this.access = access
    this.jobs = jobs
  }

  handle(actor: Db03Actor, op: string, input: Json) {
    if (['quality.list', 'verification.progress', 'verification.batches'].includes(op))
      return this.db.transaction(() => {
        this.access.require(actor, op)
        return this.read(actor, op, input)
      })
    return this.access.command(
      actor,
      op,
      input,
      () => {
        switch (op) {
          case 'quality.submit':
            return this.submit(actor, input)
          case 'quality.review':
          case 'quality.retest':
            return this.assess(actor, op, input)
          case 'verification.start':
            return this.start(actor, input)
          case 'verification.resume':
          case 'verification.correct':
            return this.resume(actor, op, input)
          default:
            throw Failure.invisible()
        }
      },
      op,
      (receipt) => {
        if (op === 'verification.start') this.current(actor, this.batch(actor, receipt))
        else if (Object.hasOwn(input, 'batchId')) this.current(actor, this.batch(actor, input))
        else if (Object.hasOwn(input, 'caseId')) this.readCase(actor, input)
        else this.verifyAttempt(actor, id(input, 'jobId'), id(input, 'attemptId'))
      },
    )
  }
  private read(actor: Db03Actor, op: string, input: Json) {
    const { db, jobs } = this,
      { tenant } = actor
    if (op === 'verification.progress') {
      only(input, 'batchId', 'after')
      const batch = this.batch(actor, input)
      const { table } = this.current(actor, batch)
      const after = Object.hasOwn(input, 'after') ? amount(input, 'after') : 0
      return {
        ...this.status(batch, table),
        items: db.all('verification.rows', tenant, batch.text('batch_id'), after).map((row) => row.fields),
      }
    }
    if (op === 'verification.batches' && Object.hasOwn(input, 'view')) {
      this.access.require(actor, 'verification.start')
      this.access.require(actor, 'verification.progress')
      only(input, 'view', 'jobId', 'attemptId', 'fileId', 'table')
      choice(input, 'view', 'preview')
      const jobId = id(input, 'jobId')
      const attemptId = id(input, 'attemptId')
      const fileId = Object.hasOwn(input, 'fileId') ? id(input, 'fileId') : null
      const table = text(input, 'table', 128)
      const evidence = this.evidence(actor, jobId, attemptId, fileId, table)
      return { jobId, attemptId, ...(fileId ? { fileId } : {}), table, ...evidence.table.preview() }
    }
    shape(input, 'jobId')
    const job = id(input, 'jobId')
    const current = jobs.requireJob(actor, job)
    if (op === 'quality.list')
      return { items: db.all('quality.list', tenant, job, actor.actor).map((row) => row.fields) }
    const material = jobs.material(actor, job)
    const files = list(material, 'files', 10000)
      .map(asObject)
      .filter((file) => file.text != null)
      .map((file) => ({
        fileId: id(file, 'fileId'),
        name: string(file, 'name'),
        tables: VerificationTable.tables(string(file, 'text')),
      }))
    return {
      tables: VerificationTable.tables(string(material, 'text')),
      files,
      items: db
        .all('verification.batches', tenant, job, actor.actor, current.fields.attempt_id)
        .map((row) => ({
          batchId: row.text('batchId'),
          table: row.text('sheet'),
          fileId: row.fields.fileId,
          totalRows: row.number('totalRows'),
          nextRow: row.number('nextRow'),
          lastRow: row.number('lastRow'),
          createdMs: row.number('createdMs'),
        })),
    }
  }
  private verifyAttempt(actor: Db03Actor, job: string, attempt: string) {
    const row = this.jobs.requireJob(actor, job)
    if (row.fields.attempt_id !== attempt || row.text('state') !== 'succeeded') throw Failure.mismatch()
    return row
  }
  private submit(actor: Db03Actor, input: Json) {
    only(input, 'requestId', 'jobId', 'attemptId', 'category', 'comment')
    const job = id(input, 'jobId'),
      attempt = id(input, 'attemptId')
    const row = this.verifyAttempt(actor, job, attempt)
    const category = choice(input, 'category', 'incorrect', 'incomplete', 'unclear', 'helpful')
    const comment = Object.hasOwn(input, 'comment') ? text(input, 'comment', 2000) : ''
    const body = { comment, answerDigest: digest(this.jobs.answer(actor, job)) }
    const ref = this.access.putContent(actor, 'quality.feedback', body)
    const feedback = Database.id(),
      caseId = Database.id()
    changed(
      this.db.update(
        'quality.feedback',
        actor.tenant,
        feedback,
        job,
        attempt,
        actor.actor,
        category,
        ref,
        Date.now(),
      ),
    )
    changed(
      this.db.update(
        'quality.open',
        actor.tenant,
        caseId,
        feedback,
        row.text('agent_id'),
        row.number('version'),
        row.text('basis_id'),
      ),
    )
    return { caseId, state: 'open', revision: 1 }
  }
  private readCase(actor: Db03Actor, input: Json) {
    const row = found(this.db.one('quality.case', actor.tenant, id(input, 'caseId')))
    this.verifyAttempt(actor, row.text('job_id'), row.text('attempt_id'))
    return row
  }
  private assess(actor: Db03Actor, op: string, input: Json) {
    const row = this.readCase(actor, input)
    const caseId = row.text('case_id'),
      revision = row.number('revision')
    if (revision !== positive(input, 'expectedRevision')) throw conflict()
    const retest = op === 'quality.retest'
    let decision: string,
      score: number | null = null,
      sample: string | null = null
    if (retest) {
      only(input, 'requestId', 'caseId', 'expectedRevision', 'rule')
      if (row.text('state') !== 'confirmed') throw conflict()
      decision = 'sample_created'
      const evidence = synthetic(input, row.text('category'))
      sample = this.access.putContent(actor, 'quality.synthetic', evidence)
    } else {
      shape(input, 'requestId', 'caseId', 'expectedRevision', 'decision', 'score')
      if (row.text('state') !== 'open') throw conflict()
      decision = choice(input, 'decision', 'confirmed', 'disputed', 'insufficient')
      score = amount(input, 'score')
      if (score > 100) throw Failure.invalid()
    }
    changed(this.db.update('quality.revise', decision, actor.tenant, caseId, revision))
    changed(
      this.db.update(
        'quality.assess',
        actor.tenant,
        caseId,
        revision + 1,
        actor.actor,
        decision,
        score,
        sample,
        Date.now(),
      ),
    )
    const result: Json = { caseId, revision: revision + 1, state: decision }
    if (retest) Object.assign(result, { scope: 'synthetic', sampleId: sample, modelAuthorized: false })
    return result
  }
  private evidence(actor: Db03Actor, job: string, attempt: string, fileId: string | null, sheet: string) {
    this.verifyAttempt(actor, job, attempt)
    const material = this.jobs.material(actor, job)
    let source = string(material, 'text'),
      fingerprint = hash(source)
    if (fileId !== null) {
      const file = list(material, 'files', 10000)
        .map(asObject)
        .find((item) => item.fileId === fileId)
      if (!file || file.text == null) throw Failure.invisible()
      source = string(file, 'text')
      fingerprint = hash(string(file, 'digest'), hash(source))
    }
    const answer = this.jobs.answer(actor, job)
    if (answer.attemptId !== attempt) throw Failure.mismatch()
    return {
      table: VerificationTable.open(source, string(answer, 'text'), sheet),
      source: fingerprint,
      answer: digest(answer),
    }
  }
  private current(actor: Db03Actor, batch: Row) {
    const file = batch.fields.file_id === null ? null : batch.text('file_id')
    const evidence = this.evidence(
      actor,
      batch.text('job_id'),
      batch.text('attempt_id'),
      file,
      batch.text('sheet'),
    )
    if (
      evidence.source !== batch.text('source_digest') ||
      evidence.answer !== batch.text('answer_digest') ||
      batch.text('rule_version') !== 'rows-v1'
    )
      throw Failure.mismatch()
    return evidence
  }
  private start(actor: Db03Actor, input: Json) {
    only(
      input,
      'requestId',
      'jobId',
      'attemptId',
      'fileId',
      'ruleVersion',
      'table',
      'fromRow',
      'toRow',
      'batchSize',
    )
    const job = id(input, 'jobId'),
      attempt = id(input, 'attemptId')
    const file = Object.hasOwn(input, 'fileId') ? id(input, 'fileId') : null
    const sheet = Object.hasOwn(input, 'table') ? text(input, 'table', 128) : 'Sheet1'
    const rule = choice(input, 'ruleVersion', 'rows-v1')
    const evidence = this.evidence(actor, job, attempt, file, sheet)
    const first = Object.hasOwn(input, 'fromRow') ? positive(input, 'fromRow') : 1
    const last = Object.hasOwn(input, 'toRow') ? positive(input, 'toRow') : evidence.table.size
    if (first > last || last > evidence.table.size) throw Failure.invalid()
    const key = Database.id()
    changed(
      this.db.update(
        'verification.start',
        actor.tenant,
        key,
        job,
        attempt,
        actor.actor,
        file,
        evidence.source,
        evidence.answer,
        sheet,
        rule,
        first,
        last,
        first,
        evidence.table.size,
        Date.now(),
      ),
    )
    const batch = found(this.db.one('verification.get', actor.tenant, key, actor.actor))
    return this.run(actor, input, batch, evidence.table)
  }
  private batch(actor: Db03Actor, input: Json) {
    return found(this.db.one('verification.get', actor.tenant, id(input, 'batchId'), actor.actor))
  }
  private resume(actor: Db03Actor, op: string, input: Json) {
    const batch = this.batch(actor, input)
    const { table } = this.current(actor, batch)
    const revision = batch.number('revision')
    if (revision !== positive(input, 'expectedRevision')) throw conflict()
    if (op === 'verification.resume') {
      only(input, 'requestId', 'batchId', 'expectedRevision', 'batchSize')
      return this.run(actor, input, batch, table)
    }
    shape(input, 'requestId', 'batchId', 'expectedRevision', 'dataRow')
    const dataRow = positive(input, 'dataRow')
    if (dataRow < batch.number('first_row') || dataRow >= batch.number('next_row')) throw conflict()
    const fields = table.correction(dataRow)
    const ref = this.access.putContent(actor, 'verification.correction', fields)
    changed(
      this.db.update(
        'verification.fact',
        actor.tenant,
        batch.text('batch_id'),
        dataRow,
        table.check(dataRow).sourceRow,
        2,
        'corrected',
        'authorized_correction',
        ref,
        Date.now(),
      ),
    )
    this.advance(batch, batch.number('next_row'))
    return { dataRow, revision: revision + 1, fields }
  }
  private run(actor: Db03Actor, input: Json, batch: Row, table: VerificationTable) {
    const size = Object.hasOwn(input, 'batchSize') ? positive(input, 'batchSize') : 20
    if (size > 1000) throw Failure.invalid()
    const first = batch.number('next_row'),
      last = Math.min(first + size - 1, batch.number('last_row'))
    if (first > last) throw conflict()
    for (let row = first; row <= last; row++) {
      const fact = table.check(row)
      changed(
        this.db.update(
          'verification.fact',
          actor.tenant,
          batch.text('batch_id'),
          row,
          fact.sourceRow,
          1,
          fact.state,
          fact.reason,
          null,
          Date.now(),
        ),
      )
    }
    this.advance(batch, last + 1)
    return this.status(
      found(this.db.one('verification.get', actor.tenant, batch.text('batch_id'), actor.actor)),
      table,
    )
  }
  private advance(batch: Row, next: number) {
    changed(
      this.db.update(
        'verification.advance',
        next,
        batch.text('tenant_id'),
        batch.text('batch_id'),
        batch.number('revision'),
        batch.number('next_row'),
      ),
    )
  }
  private status(batch: Row, table: VerificationTable) {
    const batchId = batch.text('batch_id'),
      first = batch.number('first_row'),
      next = batch.number('next_row')
    const last = batch.number('last_row'),
      totalRows = batch.number('total_rows'),
      remaining = last - next + 1
    const counts = Object.fromEntries(
      this.db
        .all('verification.counts', batch.text('tenant_id'), batchId)
        .map((row) => [row.text('state'), row.number('total')]),
    )
    const whole = first === 1 && last === totalRows && remaining === 0
    const extraAnswerRows = whole ? table.extraAnswerRows : 0
    const result: Json = {
      batchId,
      table: batch.text('sheet'),
      firstRow: first,
      lastRow: last,
      revision: batch.number('revision'),
      processed: next - first,
      remaining,
      totalRows,
      complete: remaining === 0,
      counts,
      ...(whole ? { extraAnswerRows } : {}),
      passed: whole && extraAnswerRows === 0 && counts.confirmed === totalRows,
    }
    if (batch.fields.file_id != null) result.fileId = batch.text('file_id')
    if (remaining > 0) result.pending = { first: next, last }
    return result
  }
}
