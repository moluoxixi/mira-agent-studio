import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  changed,
  choice,
  found,
  hash,
  id,
  requiredColumn,
  revision,
  shape,
  string,
  type Actor,
  type Json,
} from '../core/public.ts'
import { type ModelService } from '../model/public.ts'
import type { JobEvents } from './events.ts'
import type { JobFiles } from './files.ts'
import { JobsStore } from './store.generated.ts'

const extract =
  '\n逐份整理本批原件。每份只输出一行，保留两位编号，空格后逐字摘录一段与要求有关的原文，不得改写或省略编号。格式为 [01] 原文摘录。每份不超过 256 个 UTF-8 字节。'
const combine =
  '\n根据以下已核对的摘录编制报表。每份一行，格式为 [01] 原文摘录 | 本项结论。逐字保留各编号及摘录。最后可另写一行“汇总 ”开头的总计。'
const labels = Array.from({ length: 13 }, (_, i) => '[' + String(i + 1).padStart(2, '0') + '] ')
export const intakeOverhead =
  Math.max(Buffer.byteLength(extract), Buffer.byteLength(combine)) + labels.join('').length

// Never trust a count reported by the model. A duplicated number cannot fill a gap.
function verified(answer: string, expected: number[], sources: string[], report: boolean) {
  const found = new Map<number, string>()
  const seen = new Set<number>()
  const lines = answer.trim().split(/\r?\n/)
  if (report && lines.at(-1)?.startsWith('汇总 ')) lines.pop()
  for (const line of lines) {
    const n = labels.indexOf(line.slice(0, 5)) + 1
    if (!expected.includes(n)) return new Map<number, string>()
    const text = line.slice(5).trim()
    const source = sources[n - 1]
    const valid = report
      ? source && text.startsWith(source + ' | ') && !!text.slice(source.length + 3).trim()
      : text && Buffer.byteLength(text) <= 256 && source.includes(text)
    if (!seen.has(n) && valid) found.set(n, text)
    else found.delete(n)
    seen.add(n)
  }
  return found
}

function sufficient(condition: unknown): asserts condition {
  if (!condition) throw new Failure(409, 'INTAKE_INCOMPLETE')
}

// A summary attempt and the final report have separate model receipts. The
// approved scope stays on the original job through a restart or a new browser.
export type Manifest = (
  a: Actor,
  job: string,
) => { intakeId: string; digest: string | null; batches: number[] }

export class IntakeReport {
  private readonly source: Manifest
  private readonly models: ModelService
  readonly #jobsStore: JobsStore
  private readonly access: Access
  private readonly files: JobFiles
  private readonly events: JobEvents
  private readonly a: Actor
  private readonly row: Views['JobGetView']
  private readonly job: string
  private readonly head: Views['JobStepInfoView']
  private readonly phase: string
  private readonly uses: Views['JobFilesView'][]
  constructor(
    db: Database,
    access: Access,
    files: JobFiles,
    events: JobEvents,
    a: Actor,
    row: Views['JobGetView'],
    models: ModelService,
    source: Manifest,
  ) {
    this.source = source
    this.models = models
    this.#jobsStore = new JobsStore(db)
    if (row.channel !== 'intake') throw Failure.invisible()
    this.access = access
    this.files = files
    this.events = events
    this.a = a
    this.row = row
    this.job = row.job_id
    this.head = found(this.#jobsStore.jobStepInfo({ tenantId: a.tenant, jobId: this.job, stepId: 'intake' }))
    this.phase = this.head.state
    this.uses = this.#jobsStore.jobFiles({ tenantId: a.tenant, jobId: this.job })
    sufficient(this.uses.length === 13 && this.uses.every((f, i) => f.ordinal === i + 1))
  }
  private receipt(step: string) {
    const row = this.#jobsStore.jobStepInfo({ tenantId: this.a.tenant, jobId: this.job, stepId: step })
    if (!row) return null
    const call = requiredColumn(row.call_id)
    const delivery = found(this.models.delivery({ tenantId: this.a.tenant, origin: call }))
    const answer = string(
      this.access.content(this.a, 'generation', requiredColumn(delivery.response_id)),
      'answer',
    )
    if (delivery.state !== 'done' || hash(answer) !== row.operation_id) throw Failure.unavailable()
    return { call, answer }
  }
  private evidence() {
    const { phase, job, uses, a } = this
    const { intakeId, digest, batches } = this.source(a, job)
    const first = this.receipt('intake-first'),
      last = this.receipt('intake-last')
    const proof = [requiredColumn(digest)]
    const texts = uses.map((f) => this.files.source(a, f).text)
    const excerpts = new Map<number, string>()
    for (const [batch, receipt] of [first, last].entries()) {
      if (!receipt) continue
      proof.push(receipt.call, hash(receipt.answer))
      const positions = batch === 0 ? labels.slice(0, 12).map((_, i) => i + 1) : [13]
      for (const [n, value] of verified(receipt.answer, positions, texts, false)) excerpts.set(n, value)
    }
    const evidenceDigest = hash(...proof)
    const final = phase === 'incomplete' || phase === 'done' ? found(this.receipt('intake-report')) : null
    const approved = uses.map((_, i) => excerpts.get(i + 1) ?? '')
    const included = final
      ? verified(
          final.answer,
          labels.map((_, i) => i + 1),
          approved,
          true,
        )
      : null
    const missing: number[] = []
    const items = uses.map((file, i) => {
      const position = i + 1,
        excerpt = excerpts.get(position)
      if (!excerpt || (included && !included.has(position))) missing.push(position)
      return {
        position,
        fileId: file.file_id,
        batch: position === 13 ? 2 : 1,
        batchRevision: batches[i],
        digest: file.digest,
        ...(excerpt ? { excerpt } : {}),
        ...(phase === 'done' && included?.has(position)
          ? { result: labels[i] + included.get(position) }
          : {}),
      }
    })
    if (['approved', 'report', 'done'].includes(phase))
      sufficient(!missing.length && this.head.operation_id === evidenceDigest)
    return {
      intakeId,
      jobId: job,
      phase,
      state: this.row.state,
      revision: this.row.revision,
      items,
      evidenceDigest,
      missing,
    }
  }
  view() {
    this.access.require(this.a, 'intakes.check')
    return this.evidence()
  }
  prompt(text: string) {
    if (this.phase === 'report') {
      const proof = this.evidence()
      return text + combine + proof.items.map((item, i) => '\n' + labels[i] + item.excerpt).join('')
    }
    sufficient(['both', 'first', 'last'].includes(this.phase))
    const batch = this.phase === 'last' ? this.uses.slice(12) : this.uses.slice(0, 12)
    return (
      text +
      extract +
      batch
        .map((line) => {
          const { name, text } = this.files.source(this.a, line)
          return '\n\n' + labels[line.ordinal - 1] + name + '\n' + text
        })
        .join('')
    )
  }
  private change(state: string, digest: string | null = null) {
    changed(
      this.#jobsStore.jobChangeStep({
        callId: null,
        operationId: digest,
        state,
        tenantId: this.a.tenant,
        jobId: this.job,
        stepId: 'intake',
        revision: this.head.revision,
        previousCallId: null,
      }),
    )
  }
  private queue(enqueue: (next: string) => void) {
    const { row, job } = this,
      tenant = this.a.tenant,
      attempt = row.attempt_id
    const previous = found(this.#jobsStore.jobExecution({ tenantId: tenant, jobId: job, attemptId: attempt }))
    changed(
      this.#jobsStore.jobAttemptState({
        state: 'succeeded',
        retryable: 0,
        tenantId: tenant,
        jobId: job,
        attemptId: attempt,
      }),
    )
    const next = Database.id()
    changed(
      this.#jobsStore.jobAttempt({
        tenantId: tenant,
        jobId: job,
        attemptId: next,
        attemptNo: previous.attempt_no + 1,
        executionId: next,
        state: 'queued',
      }),
    )
    enqueue(next)
    return this.events.transition(row, next, 'queued')
  }
  act(input: Json, enqueue: (next: string) => void) {
    shape(input, 'jobId', 'expectedRevision', 'requestId', 'operation', 'evidenceDigest')
    const { row, phase, a, job } = this
    revision(input, row.revision)
    this.access.require(a, 'jobs.submit')
    this.access.require(a, 'models.use')
    const op = choice(input, 'operation', 'approve', 'generate', 'rebuild')
    const { evidenceDigest, missing } = this.view()
    if (id(input, 'evidenceDigest') !== evidenceDigest) throw new Failure(409, 'INTAKE_SOURCE_CHANGED')
    sufficient(row.state === 'waiting')
    changed(
      this.#jobsStore.jobCommand({
        tenantId: a.tenant,
        jobId: job,
        requestId: id(input, 'requestId'),
        action: 'intake.' + op,
        actor: a.actor,
        expectedRevision: row.revision,
        createdMs: Date.now(),
      }),
    )
    if (op === 'approve') {
      sufficient(phase === 'review' && !missing.length)
      this.change('approved', evidenceDigest)
      return this.events.transition(row, row.attempt_id, 'waiting')
    }
    if (op === 'generate') {
      sufficient(phase === 'approved' && !missing.length)
      this.change('report', evidenceDigest)
    } else {
      sufficient((phase === 'review' || phase === 'incomplete') && missing.length)
      this.change(!missing.includes(13) ? 'first' : missing.length === 1 ? 'last' : 'both')
    }
    changed(this.#jobsStore.jobEndWait({ closedMs: Date.now(), tenantId: a.tenant, jobId: job }))
    return this.queue(enqueue)
  }
  complete(answer: string, enqueue: (next: string) => void) {
    const { row, a, job, phase, events } = this
    const step = phase === 'report' ? 'intake-report' : phase === 'last' ? 'intake-last' : 'intake-first'
    const attempt = row.attempt_id,
      tenant = a.tenant
    const saved = this.#jobsStore.jobStepInfo({ tenantId: tenant, jobId: job, stepId: step })
    if (!saved)
      changed(
        this.#jobsStore.jobStep({
          tenantId: tenant,
          jobId: job,
          stepId: step,
          kind: 'intake',
          state: 'open',
        }),
      )
    changed(
      this.#jobsStore.jobChangeStep({
        callId: 'job-' + attempt,
        operationId: hash(answer),
        state: 'saved',
        tenantId: tenant,
        jobId: job,
        stepId: step,
        revision: saved?.revision ?? 1,
        previousCallId: saved?.call_id ?? null,
      }),
    )
    if (phase === 'report') {
      const proof = this.evidence()
      const excerpts = proof.items.map((item) => item.excerpt ?? '')
      if (
        verified(
          answer,
          labels.map((_, i) => i + 1),
          excerpts,
          true,
        ).size === 13
      ) {
        this.change('done', proof.evidenceDigest)
        events.finish(a, row, answer, 'whole')
        return
      }
    }
    changed(
      this.#jobsStore.jobReceipt({
        tenantId: tenant,
        attemptId: attempt,
        answerDigest: hash(answer),
        receivedMs: Date.now(),
      }),
    )
    if (phase === 'both') {
      this.change('last')
      this.queue(enqueue)
      return
    }
    const status = phase === 'report' ? 'incomplete' : 'review'
    this.change(status)
    changed(
      this.#jobsStore.jobStep({
        tenantId: tenant,
        jobId: job,
        stepId: attempt,
        kind: 'intake',
        state: 'waiting',
      }),
    )
    changed(
      this.#jobsStore.jobWait({
        tenantId: tenant,
        jobId: job,
        stepId: attempt,
        enteredMs: Date.now(),
        reason: status,
      }),
    )
    events.transition(row, attempt, 'waiting')
  }
}
