import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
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
  type Actor,
  type Json,
} from '../core/public.ts'
import { synthetic } from './retest.ts'
import type { GovernanceJobs } from './services.ts'
import { GovernanceStore } from './store.generated.ts'
import { VerificationTable } from './table.ts'

export class Quality {
  readonly #governanceStore: GovernanceStore
  private readonly db: Database
  private readonly access: Access
  private readonly jobs: GovernanceJobs
  constructor(db: Database, access: Access, jobs: GovernanceJobs) {
    this.#governanceStore = new GovernanceStore(db)
    this.db = db
    this.access = access
    this.jobs = jobs
  }

  handle(actor: Actor, op: string, input: Json) {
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
  private read(actor: Actor, op: string, input: Json) {
    const { jobs } = this,
      { tenant } = actor
    if (op === 'verification.progress') {
      only(input, 'batchId', 'after')
      const batch = this.batch(actor, input)
      const { table } = this.current(actor, batch)
      const after = Object.hasOwn(input, 'after') ? amount(input, 'after') : 0
      return {
        ...this.status(batch, table),
        items: this.#governanceStore.verificationRows({
          tenantId: tenant,
          batchId: batch.batch_id,
          dataRow: after,
        }),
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
      return {
        items: this.#governanceStore.qualityList({ tenantId: tenant, jobId: job, actor: actor.actor }),
      }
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
      items: this.#governanceStore
        .verificationBatches({
          tenantId: tenant,
          jobId: job,
          actor: actor.actor,
          attemptId: current.attempt_id,
        })
        .map((row) => ({
          batchId: row.batchId,
          table: row.sheet,
          fileId: row.fileId,
          totalRows: row.totalRows,
          nextRow: row.nextRow,
          lastRow: row.lastRow,
          createdMs: row.createdMs,
        })),
    }
  }
  private verifyAttempt(actor: Actor, job: string, attempt: string) {
    const row = this.jobs.requireJob(actor, job)
    if (row.attempt_id !== attempt || row.state !== 'succeeded') throw Failure.mismatch()
    return row
  }
  private submit(actor: Actor, input: Json) {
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
      this.#governanceStore.qualityFeedback({
        tenantId: actor.tenant,
        feedbackId: feedback,
        jobId: job,
        attemptId: attempt,
        actor: actor.actor,
        category,
        contentId: ref,
        createdMs: Date.now(),
      }),
    )
    changed(
      this.#governanceStore.qualityOpen({
        tenantId: actor.tenant,
        caseId,
        feedbackId: feedback,
        agentId: row.agent_id,
        version: row.version,
        basisId: row.basis_id,
      }),
    )
    return { caseId, state: 'open', revision: 1 }
  }
  private readCase(actor: Actor, input: Json) {
    const row = found(
      this.#governanceStore.qualityCase({ tenantId: actor.tenant, caseId: id(input, 'caseId') }),
    )
    this.verifyAttempt(actor, row.job_id, row.attempt_id)
    return row
  }
  private assess(actor: Actor, op: string, input: Json) {
    const row = this.readCase(actor, input)
    const caseId = row.case_id,
      revision = row.revision
    if (revision !== positive(input, 'expectedRevision')) throw conflict()
    const retest = op === 'quality.retest'
    let decision: string,
      score: number | null = null,
      sample: string | null = null
    if (retest) {
      only(input, 'requestId', 'caseId', 'expectedRevision', 'rule')
      if (row.state !== 'confirmed') throw conflict()
      decision = 'sample_created'
      const evidence = synthetic(input, row.category)
      sample = this.access.putContent(actor, 'quality.synthetic', evidence)
    } else {
      shape(input, 'requestId', 'caseId', 'expectedRevision', 'decision', 'score')
      if (row.state !== 'open') throw conflict()
      decision = choice(input, 'decision', 'confirmed', 'disputed', 'insufficient')
      score = amount(input, 'score')
      if (score > 100) throw Failure.invalid()
    }
    changed(
      this.#governanceStore.qualityRevise({ state: decision, tenantId: actor.tenant, caseId, revision }),
    )
    changed(
      this.#governanceStore.qualityAssess({
        tenantId: actor.tenant,
        caseId,
        revision: revision + 1,
        operator: actor.actor,
        decision,
        score,
        sampleRef: sample,
        createdMs: Date.now(),
      }),
    )
    const result: Json = { caseId, revision: revision + 1, state: decision }
    if (retest) Object.assign(result, { scope: 'synthetic', sampleId: sample, modelAuthorized: false })
    return result
  }
  private evidence(actor: Actor, job: string, attempt: string, fileId: string | null, sheet: string) {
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
  private current(actor: Actor, batch: Views['VerificationGetView']) {
    const file = batch.file_id === null ? null : batch.file_id
    const evidence = this.evidence(actor, batch.job_id, batch.attempt_id, file, batch.sheet)
    if (
      evidence.source !== batch.source_digest ||
      evidence.answer !== batch.answer_digest ||
      batch.rule_version !== 'rows-v1'
    )
      throw Failure.mismatch()
    return evidence
  }
  private start(actor: Actor, input: Json) {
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
      this.#governanceStore.verificationStart({
        tenantId: actor.tenant,
        batchId: key,
        jobId: job,
        attemptId: attempt,
        actor: actor.actor,
        fileId: file,
        sourceDigest: evidence.source,
        answerDigest: evidence.answer,
        sheet,
        ruleVersion: rule,
        firstRow: first,
        lastRow: last,
        nextRow: first,
        totalRows: evidence.table.size,
        createdMs: Date.now(),
      }),
    )
    const batch = found(
      this.#governanceStore.verificationGet({ tenantId: actor.tenant, batchId: key, actor: actor.actor }),
    )
    return this.run(actor, input, batch, evidence.table)
  }
  private batch(actor: Actor, input: Json) {
    return found(
      this.#governanceStore.verificationGet({
        tenantId: actor.tenant,
        batchId: id(input, 'batchId'),
        actor: actor.actor,
      }),
    )
  }
  private resume(actor: Actor, op: string, input: Json) {
    const batch = this.batch(actor, input)
    const { table } = this.current(actor, batch)
    const revision = batch.revision
    if (revision !== positive(input, 'expectedRevision')) throw conflict()
    if (op === 'verification.resume') {
      only(input, 'requestId', 'batchId', 'expectedRevision', 'batchSize')
      return this.run(actor, input, batch, table)
    }
    shape(input, 'requestId', 'batchId', 'expectedRevision', 'dataRow')
    const dataRow = positive(input, 'dataRow')
    if (dataRow < batch.first_row || dataRow >= batch.next_row) throw conflict()
    const fields = table.correction(dataRow)
    const ref = this.access.putContent(actor, 'verification.correction', fields)
    changed(
      this.#governanceStore.verificationFact({
        tenantId: actor.tenant,
        batchId: batch.batch_id,
        dataRow,
        sourceRow: table.check(dataRow).sourceRow,
        revision: 2,
        state: 'corrected',
        reason: 'authorized_correction',
        contentId: ref,
        createdMs: Date.now(),
      }),
    )
    this.advance(batch, batch.next_row)
    return { dataRow, revision: revision + 1, fields }
  }
  private run(actor: Actor, input: Json, batch: Views['VerificationGetView'], table: VerificationTable) {
    const size = Object.hasOwn(input, 'batchSize') ? positive(input, 'batchSize') : 20
    if (size > 1000) throw Failure.invalid()
    const first = batch.next_row,
      last = Math.min(first + size - 1, batch.last_row)
    if (first > last) throw conflict()
    for (let row = first; row <= last; row++) {
      const fact = table.check(row)
      changed(
        this.#governanceStore.verificationFact({
          tenantId: actor.tenant,
          batchId: batch.batch_id,
          dataRow: row,
          sourceRow: fact.sourceRow,
          revision: 1,
          state: fact.state,
          reason: fact.reason,
          contentId: null,
          createdMs: Date.now(),
        }),
      )
    }
    this.advance(batch, last + 1)
    return this.status(
      found(
        this.#governanceStore.verificationGet({
          tenantId: actor.tenant,
          batchId: batch.batch_id,
          actor: actor.actor,
        }),
      ),
      table,
    )
  }
  private advance(batch: Views['VerificationGetView'], next: number) {
    changed(
      this.#governanceStore.verificationAdvance({
        nextRow: next,
        tenantId: batch.tenant_id,
        batchId: batch.batch_id,
        revision: batch.revision,
        previousNextRow: batch.next_row,
      }),
    )
  }
  private status(batch: Views['VerificationGetView'], table: VerificationTable) {
    const batchId = batch.batch_id,
      first = batch.first_row,
      next = batch.next_row
    const last = batch.last_row,
      totalRows = batch.total_rows,
      remaining = last - next + 1
    const counts = Object.fromEntries(
      this.#governanceStore
        .verificationCounts({ tenantId: batch.tenant_id, batchId })
        .map((row) => [row.state, row.total]),
    )
    const whole = first === 1 && last === totalRows && remaining === 0
    const extraAnswerRows = whole ? table.extraAnswerRows : 0
    const result: Json = {
      batchId,
      table: batch.sheet,
      firstRow: first,
      lastRow: last,
      revision: batch.revision,
      processed: next - first,
      remaining,
      totalRows,
      complete: remaining === 0,
      counts,
      ...(whole ? { extraAnswerRows } : {}),
      passed: whole && extraAnswerRows === 0 && counts.confirmed === totalRows,
    }
    if (batch.file_id != null) result.fileId = batch.file_id
    if (remaining > 0) result.pending = { first: next, last }
    return result
  }
}
