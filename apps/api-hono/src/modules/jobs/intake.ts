import type { Db03Access } from '../access/public.ts'
import {
  Database,
  Failure,
  changed,
  choice,
  found,
  hash,
  id,
  revision,
  shape,
  string,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { JobEvents } from './events.ts'
import type { JobFiles } from './files.ts'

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
export class IntakeReport {
  private readonly db: Database
  private readonly access: Db03Access
  private readonly files: JobFiles
  private readonly events: JobEvents
  private readonly a: Db03Actor
  private readonly row: Row
  private readonly job: string
  private readonly head: Row
  private readonly phase: string
  private readonly uses: Row[]
  constructor(db: Database, access: Db03Access, files: JobFiles, events: JobEvents, a: Db03Actor, row: Row) {
    if (row.text('channel') !== 'intake') throw Failure.invisible()
    this.db = db
    this.access = access
    this.files = files
    this.events = events
    this.a = a
    this.row = row
    this.job = row.text('job_id')
    this.head = found(db.one('job.stepInfo', a.tenant, this.job, 'intake'))
    this.phase = this.head.text('state')
    this.uses = db.all('job.files', a.tenant, this.job)
    sufficient(this.uses.length === 13 && this.uses.every((f, i) => f.number('ordinal') === i + 1))
  }
  private receipt(step: string) {
    const row = this.db.one('job.stepInfo', this.a.tenant, this.job, step)
    if (!row) return null
    const call = row.text('call_id')
    const delivery = found(this.db.one('model.delivery', this.a.tenant, call))
    const answer = string(this.access.content(this.a, 'generation', delivery.text('response_id')), 'answer')
    if (delivery.text('state') !== 'done' || hash(answer) !== row.text('operation_id'))
      throw Failure.unavailable()
    return { call, answer }
  }
  private evidence() {
    const { phase, job, uses, a, db } = this
    const manifest = found(db.one('intake.confirmed', a.tenant, a.space, a.actor, job))
    const intakeId = manifest.text('intake_id')
    const original = db.all('intake.lines', a.tenant, a.space, intakeId)
    const first = this.receipt('intake-first'),
      last = this.receipt('intake-last')
    const proof = [manifest.text('manifest_digest')]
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
        fileId: file.text('file_id'),
        batch: position === 13 ? 2 : 1,
        batchRevision: original[i].number('batch_revision'),
        digest: file.text('digest'),
        ...(excerpt ? { excerpt } : {}),
        ...(phase === 'done' && included?.has(position)
          ? { result: labels[i] + included.get(position) }
          : {}),
      }
    })
    if (['approved', 'report', 'done'].includes(phase))
      sufficient(!missing.length && this.head.fields.operation_id === evidenceDigest)
    return {
      intakeId,
      jobId: job,
      phase,
      state: this.row.text('state'),
      revision: this.row.number('revision'),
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
          return '\n\n' + labels[line.number('ordinal') - 1] + name + '\n' + text
        })
        .join('')
    )
  }
  private change(state: string, digest: string | null = null) {
    changed(
      this.db.update(
        'job.changeStep',
        null,
        digest,
        state,
        this.a.tenant,
        this.job,
        'intake',
        this.head.number('revision'),
        null,
      ),
    )
  }
  private queue(enqueue: (next: string) => void) {
    const { db, row, job } = this,
      tenant = this.a.tenant,
      attempt = row.text('attempt_id')
    const previous = found(db.one('job.execution', tenant, job, attempt))
    changed(db.update('job.attemptState', 'succeeded', 0, tenant, job, attempt))
    const next = Database.id()
    changed(db.update('job.attempt', tenant, job, next, previous.number('attempt_no') + 1, next, 'queued'))
    enqueue(next)
    return this.events.transition(row, next, 'queued')
  }
  act(input: Json, enqueue: (next: string) => void) {
    shape(input, 'jobId', 'expectedRevision', 'requestId', 'operation', 'evidenceDigest')
    const { row, phase, a, job, db } = this
    revision(input, row.number('revision'))
    this.access.require(a, 'jobs.submit')
    this.access.require(a, 'models.use')
    const op = choice(input, 'operation', 'approve', 'generate', 'rebuild')
    const { evidenceDigest, missing } = this.view()
    if (id(input, 'evidenceDigest') !== evidenceDigest) throw new Failure(409, 'INTAKE_SOURCE_CHANGED')
    sufficient(row.text('state') === 'waiting')
    changed(
      db.update(
        'job.command',
        a.tenant,
        job,
        id(input, 'requestId'),
        'intake.' + op,
        a.actor,
        row.number('revision'),
        Date.now(),
      ),
    )
    if (op === 'approve') {
      sufficient(phase === 'review' && !missing.length)
      this.change('approved', evidenceDigest)
      return this.events.transition(row, row.text('attempt_id'), 'waiting')
    }
    if (op === 'generate') {
      sufficient(phase === 'approved' && !missing.length)
      this.change('report', evidenceDigest)
    } else {
      sufficient((phase === 'review' || phase === 'incomplete') && missing.length)
      this.change(!missing.includes(13) ? 'first' : missing.length === 1 ? 'last' : 'both')
    }
    changed(db.update('job.endWait', Date.now(), a.tenant, job))
    return this.queue(enqueue)
  }
  complete(answer: string, enqueue: (next: string) => void) {
    const { row, a, job, phase, db, events } = this
    const step = phase === 'report' ? 'intake-report' : phase === 'last' ? 'intake-last' : 'intake-first'
    const attempt = row.text('attempt_id'),
      tenant = a.tenant
    const saved = db.one('job.stepInfo', tenant, job, step)
    if (!saved) changed(db.update('job.step', tenant, job, step, 'intake', 'open'))
    changed(
      db.update(
        'job.changeStep',
        'job-' + attempt,
        hash(answer),
        'saved',
        tenant,
        job,
        step,
        saved?.number('revision') ?? 1,
        saved?.text('call_id') ?? null,
      ),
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
    changed(db.update('job.receipt', tenant, attempt, hash(answer), Date.now()))
    if (phase === 'both') {
      this.change('last')
      this.queue(enqueue)
      return
    }
    const status = phase === 'report' ? 'incomplete' : 'review'
    this.change(status)
    changed(db.update('job.step', tenant, job, attempt, 'intake', 'waiting'))
    changed(db.update('job.wait', tenant, job, attempt, Date.now(), status))
    events.transition(row, attempt, 'waiting')
  }
}
