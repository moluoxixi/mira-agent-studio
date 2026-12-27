import {
  Database,
  Failure,
  asObject,
  changed,
  digest,
  expected,
  found,
  hash,
  id,
  list,
  positive,
  revision,
  shape,
  space,
  string,
  text,
  write,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import { AuthoringPart } from './services.ts'

const required = 13
function source(allowed: boolean): asserts allowed {
  if (!allowed) throw new Failure(409, 'INTAKE_SOURCE_CHANGED')
}

function requireFiles(basis: Row) {
  const fields = basis.fields.accepted_fields ?? basis.fields.allowed_fields
  if (typeof fields !== 'string' || !fields.split(',').includes('files')) throw Failure.forbidden()
}
function route(r: Row) {
  return { agentId: r.text('agent_id'), version: r.number('version'), basisId: r.text('basis_id') }
}

function manifest(r: Row, lines: Row[]) {
  return digest({
    ...route(r),
    intakeId: r.text('intake_id'),
    grantRevision: r.number('grant_rev'),
    input: r.text('content_id'),
    actor: r.text('author'),
    space: r.text('space_id'),
    files: lines.map((line) => ({
      position: line.number('position'),
      fileId: line.text('file_id'),
      digest: line.text('digest'),
      size: line.number('size_bytes'),
    })),
  })
}

export function requireManifest(db: Database, a: Db03Actor, job: string) {
  const record = found(db.one('intake.confirmed', a.tenant, a.space, a.actor, job))
  const lines = db.all('intake.lines', a.tenant, a.space, record.text('intake_id'))
  source(
    lines.length === required &&
      record.number('identity_epoch') === a.identityEpoch &&
      record.text('manifest_digest') === manifest(record, lines) &&
      found(db.one('intake.coverage', a.tenant, a.space, job, a.actor)).number('count') === required,
  )
}

// Uploading and checking never allocate a job. Only a confirmed complete manifest can be submitted.
export class Intake extends AuthoringPart {
  private receipt(a: Db03Actor, action: string, request: string) {
    this.access.require(a, action)
    const prior = this.db.one('access.receipt', a.tenant, a.actor, action, request)
    if (!prior) throw new Failure(409, 'DELIVERY_UNKNOWN')
    const scope = hash('command', a.tenant, a.actor, action, request, prior.text('digest'))
    return this.access.config.secrets.open(scope, prior.bytes('receipt'), prior.text('receipt_hash'))
  }

  handle(a: Db03Actor, op: string, input: Json) {
    if (op === 'intakes.list' || op === 'intakes.check') {
      return this.db.transaction(() => {
        this.access.require(a, op)
        if (op === 'intakes.check') {
          if ('creationRequestId' in input) {
            shape(input, 'creationRequestId')
            const saved = this.receipt(a, 'intakes.create', id(input, 'creationRequestId'))
            return this.view(a, this.get(a, id(saved, 'intakeId')))
          }
          if ('uploadRequestId' in input) {
            shape(input, 'intakeId', 'uploadRequestId', 'digest')
            this.access.require(a, 'intakes.upload')
            this.get(a, id(input, 'intakeId'))
            const saved = this.receipt(a, 'jobs.upload', id(input, 'uploadRequestId'))
            const file = this.jobs.file(a, id(saved, 'fileId'))
            source(id(input, 'digest') === file.digest && digest(file) === digest(saved))
            return file
          }
          if ('jobId' in input) {
            shape(input, 'jobId')
            return this.jobs.intakeReport(a, id(input, 'jobId'))
          }
          shape(input, 'intakeId')
          return this.view(a, this.get(a, id(input, 'intakeId')))
        }
        shape(input)
        const items = []
        for (const row of this.db.all('intake.list', a.tenant, a.space, a.actor)) {
          try {
            items.push(this.view(a, this.get(a, row.text('intake_id'))))
          } catch (error) {
            if (!(error instanceof Failure) || error.status >= 500) throw error
          }
        }
        return { items }
      })
    }
    if (op === 'intakes.confirm' && 'jobId' in input) {
      const job = id(input, 'jobId')
      const receipt = this.access.command(a, op, input, () => this.jobs.intakeReport(a, job, input))
      return this.db.transaction(() => {
        this.jobs.requireJob(a, job)
        return receipt
      })
    }
    const receipt = this.access.command(a, op, input, () => ({ intakeId: this.change(a, op, input) }))
    return this.db.transaction(() => {
      this.access.require(a, op)
      return this.view(a, this.get(a, receipt.intakeId))
    })
  }

  private get(a: Db03Actor, key: string) {
    const record = found(this.db.one('intake.get', a.tenant, a.space, key, a.actor))
    if (
      record.number('identity_epoch') !== a.identityEpoch ||
      record.number('membership_epoch') !== this.access.member(a, space(a))
    )
      throw Failure.invisible()
    if (record.fields.job_id != null) {
      this.jobs.requireJob(a, record.text('job_id'))
    } else {
      if (record.number('expires_ms') <= Date.now()) throw new Failure(409, 'INTAKE_EXPIRED')
      const { basis } = this.jobs.resolveIntake(a, route(record))
      requireFiles(basis)
      source(basis.number('grant_rev') === record.number('grant_rev'))
    }
    return record
  }

  private capacity(a: Db03Actor, r: Row, lines: Row[]) {
    const content = this.access.content(a, 'intake.input', r.text('content_id'))
    return this.jobs.intakeRemaining(a, route(r), string(content, 'text'), lines, required)
  }

  private view(a: Db03Actor, r: Row) {
    const key = r.text('intake_id')
    const lines = this.db.all('intake.lines', a.tenant, a.space, key)
    const missing: number[] = [],
      items: Json[] = []
    let position = 1
    for (const line of lines) {
      const meta = this.jobs.file(a, line.text('file_id'))
      source(line.text('digest') === meta.digest && line.number('size_bytes') === meta.size)
      while (position < line.number('position')) missing.push(position++)
      items.push({ ...meta, position: position++ })
    }
    while (position <= required) missing.push(position++)
    return {
      ...route(r),
      intakeId: key,
      revision: r.number('revision'),
      state: r.text('state'),
      expiresAt: r.number('expires_ms'),
      count: lines.length,
      manifestDigest: manifest(r, lines),
      ...(r.fields.job_id != null
        ? { jobId: r.text('job_id'), contextRemaining: 0, modelRemainingBytes: 0 }
        : this.capacity(a, r, lines)),
      items,
      missing,
    }
  }

  private change(a: Db03Actor, op: string, input: Json) {
    const t = a.tenant,
      s = space(a),
      now = Date.now()
    if (op === 'intakes.create') {
      write(input, 'agentId', 'version', 'basisId', 'text')
      revision(input, 0)
      positive(input, 'version')
      const { basis } = this.jobs.resolveIntake(a, input)
      requireFiles(basis)
      const instructions = text(input, 'text', 32000)
      this.jobs.intakeRemaining(a, input, instructions, [], required)
      const key = Database.id(),
        ref = this.access.putContent(a, 'intake.input', { text: instructions })
      changed(
        this.db.update(
          'intake.create',
          t,
          s,
          key,
          a.actor,
          a.identityEpoch,
          this.access.member(a, s),
          basis.text('agent_id'),
          basis.number('version'),
          basis.text('basis_id'),
          basis.number('grant_rev'),
          ref,
          now,
          now + 86400000,
        ),
      )
      return key
    }
    const key = id(input, 'intakeId'),
      r = this.get(a, key)
    if (op === 'intakes.upload') {
      shape(input, 'requestId', 'expectedRevision', 'intakeId', 'items')
      const next = revision(input, r.number('revision')),
        items = list(input, 'items', 12)
      if (!items.length || r.text('state') !== 'preparing') throw Failure.invalid()
      const positions = new Set<number>(),
        files = new Set<string>(),
        digests = new Set<string>()
      for (const item of items.map(asObject)) {
        shape(item, 'position', 'fileId', 'digest')
        const position = positive(item, 'position'),
          file = id(item, 'fileId'),
          sum = id(item, 'digest')
        if (position > required || positions.has(position) || files.has(file) || digests.has(sum))
          throw Failure.invalid()
        positions.add(position)
        files.add(file)
        digests.add(sum)
        const meta = this.jobs.file(a, file)
        source(sum === meta.digest)
        changed(
          this.db.update('intake.add', t, s, key, position, file, sum, positive(meta, 'size'), next, now),
        )
      }
      const lines = this.db.all('intake.lines', t, s, key)
      this.capacity(a, r, lines)
      const ready = lines.length === required
      changed(
        this.db.update('intake.advance', ready ? 'ready' : 'preparing', t, s, key, next - 1, Date.now()),
      )
      return key
    }
    shape(input, 'requestId', 'expectedRevision', 'intakeId', 'manifestDigest')
    const sum = id(input, 'manifestDigest')
    if (r.fields.job_id != null) {
      source(sum === r.text('manifest_digest') && expected(input) + 1 === r.number('revision'))
      return key
    }
    const next = revision(input, r.number('revision'))
    if (r.text('state') !== 'ready') throw new Failure(409, 'INTAKE_INCOMPLETE')
    const checked = this.view(a, r)
    source(sum === checked.manifestDigest && !checked.missing.length)
    this.access.require(a, 'intakes.check')
    this.access.require(a, 'jobs.read')
    const submission = {
      ...route(r),
      submissionId: key,
      text: string(this.access.content(a, 'intake.input', r.text('content_id')), 'text'),
      fileIds: checked.items.map((item) => id(item, 'fileId')),
    }
    const job = id(this.jobs.submit(a, submission, 'intake'), 'jobId')
    changed(this.db.update('intake.advance', 'confirmed', t, s, key, next - 1, Date.now()))
    changed(this.db.update('intake.confirm', t, s, key, next, sum, job, a.actor, now))
    changed(this.db.update('job.step', t, job, 'intake', 'intake', 'both'))
    requireManifest(this.db, a, job)
    return key
  }
}
