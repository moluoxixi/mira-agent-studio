import type { Views } from '../core/public.ts'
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
  type Actor,
  type Json,
} from '../core/public.ts'
import { AuthoringPart } from './services.ts'
import { IntakeStore } from './store.generated.ts'

const required = 13
function source(allowed: boolean): asserts allowed {
  if (!allowed) throw new Failure(409, 'INTAKE_SOURCE_CHANGED')
}

function requireFiles(basis: Views['GrantGetView']) {
  const fields = basis.accepted_fields ?? basis.allowed_fields
  if (typeof fields !== 'string' || !fields.split(',').includes('files')) throw Failure.forbidden()
}
function route(r: Views['IntakeGetView']) {
  return { agentId: r.agent_id, version: r.version, basisId: r.basis_id }
}

function manifest(r: Views['IntakeGetView'], lines: Views['IntakeLinesView'][]) {
  return digest({
    ...route(r),
    intakeId: r.intake_id,
    grantRevision: r.grant_rev,
    input: r.content_id,
    actor: r.author,
    space: r.space_id,
    files: lines.map((line) => ({
      position: line.position,
      fileId: line.file_id,
      digest: line.digest,
      size: line.size_bytes,
    })),
  })
}

export function requireManifest(db: Database, a: Actor, job: string) {
  const store = new IntakeStore(db)
  const record = found(
    store.intakeConfirmed({ tenantId: a.tenant, spaceId: space(a), actor: a.actor, jobId: job }),
  )
  const lines = store.intakeLines({ tenantId: a.tenant, spaceId: space(a), intakeId: record.intake_id })
  source(
    lines.length === required &&
      record.identity_epoch === a.identityEpoch &&
      record.manifest_digest === manifest(record, lines) &&
      found(store.intakeCoverage({ tenantId: a.tenant, spaceId: space(a), jobId: job, actor: a.actor }))
        .count === required,
  )
  return {
    intakeId: record.intake_id,
    digest: record.manifest_digest,
    batches: lines.map((line) => line.batch_revision),
  }
}

// Uploading and checking never allocate a job. Only a confirmed complete manifest can be submitted.
export class Intake extends AuthoringPart {
  readonly #intakeStore = new IntakeStore(this.db)
  private receipt(a: Actor, action: string, request: string) {
    this.access.require(a, action)
    const prior = this.access.priorReceipt({
      tenantId: a.tenant,
      actor: a.actor,
      action,
      requestId: request,
    })
    if (!prior) throw new Failure(409, 'DELIVERY_UNKNOWN')
    const scope = hash('command', a.tenant, a.actor, action, request, prior.digest)
    return this.access.config.secrets.open(scope, prior.receipt, prior.receipt_hash)
  }

  handle(a: Actor, op: string, input: Json) {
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
        for (const row of this.#intakeStore.intakeList({
          tenantId: a.tenant,
          spaceId: space(a),
          author: a.actor,
        })) {
          try {
            items.push(this.view(a, this.get(a, row.intake_id)))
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

  private get(a: Actor, key: string) {
    const record = found(
      this.#intakeStore.intakeGet({ tenantId: a.tenant, spaceId: space(a), intakeId: key, author: a.actor }),
    )
    if (
      record.identity_epoch !== a.identityEpoch ||
      record.membership_epoch !== this.access.member(a, space(a))
    )
      throw Failure.invisible()
    if (record.job_id != null) {
      this.jobs.requireJob(a, record.job_id)
    } else {
      if (record.expires_ms <= Date.now()) throw new Failure(409, 'INTAKE_EXPIRED')
      const { basis } = this.jobs.resolveIntake(a, route(record))
      requireFiles(basis)
      source(basis.grant_rev === record.grant_rev)
    }
    return record
  }

  private capacity(a: Actor, r: Views['IntakeGetView'], lines: Views['IntakeLinesView'][]) {
    const content = this.access.content(a, 'intake.input', r.content_id)
    return this.jobs.intakeRemaining(a, route(r), string(content, 'text'), lines, required)
  }

  private view(a: Actor, r: Views['IntakeGetView']) {
    const key = r.intake_id
    const lines = this.#intakeStore.intakeLines({ tenantId: a.tenant, spaceId: space(a), intakeId: key })
    const missing: number[] = [],
      items: Json[] = []
    let position = 1
    for (const line of lines) {
      const meta = this.jobs.file(a, line.file_id)
      source(line.digest === meta.digest && line.size_bytes === meta.size)
      while (position < line.position) missing.push(position++)
      items.push({ ...meta, position: position++ })
    }
    while (position <= required) missing.push(position++)
    return {
      ...route(r),
      intakeId: key,
      revision: r.revision,
      state: r.state,
      expiresAt: r.expires_ms,
      count: lines.length,
      manifestDigest: manifest(r, lines),
      ...(r.job_id != null
        ? { jobId: r.job_id, contextRemaining: 0, modelRemainingBytes: 0 }
        : this.capacity(a, r, lines)),
      items,
      missing,
    }
  }

  private change(a: Actor, op: string, input: Json) {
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
        this.#intakeStore.intakeCreate({
          tenantId: t,
          spaceId: s,
          intakeId: key,
          author: a.actor,
          identityEpoch: a.identityEpoch,
          membershipEpoch: this.access.member(a, s),
          agentId: basis.agent_id,
          version: basis.version,
          basisId: basis.basis_id,
          grantRev: basis.grant_rev,
          contentId: ref,
          createdMs: now,
          expiresMs: now + 86400000,
        }),
      )
      return key
    }
    const key = id(input, 'intakeId'),
      r = this.get(a, key)
    if (op === 'intakes.upload') {
      shape(input, 'requestId', 'expectedRevision', 'intakeId', 'items')
      const next = revision(input, r.revision),
        items = list(input, 'items', 12)
      if (!items.length || r.state !== 'preparing') throw Failure.invalid()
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
          this.#intakeStore.intakeAdd({
            tenantId: t,
            spaceId: s,
            intakeId: key,
            position,
            fileId: file,
            digest: sum,
            sizeBytes: positive(meta, 'size'),
            batchRevision: next,
            verifiedMs: now,
          }),
        )
      }
      const lines = this.#intakeStore.intakeLines({ tenantId: t, spaceId: s, intakeId: key })
      this.capacity(a, r, lines)
      const ready = lines.length === required
      changed(
        this.#intakeStore.intakeAdvance({
          state: ready ? 'ready' : 'preparing',
          tenantId: t,
          spaceId: s,
          intakeId: key,
          revision: next - 1,
          expiresMs: Date.now(),
        }),
      )
      return key
    }
    shape(input, 'requestId', 'expectedRevision', 'intakeId', 'manifestDigest')
    const sum = id(input, 'manifestDigest')
    if (r.job_id != null) {
      source(sum === r.manifest_digest && expected(input) + 1 === r.revision)
      return key
    }
    const next = revision(input, r.revision)
    if (r.state !== 'ready') throw new Failure(409, 'INTAKE_INCOMPLETE')
    const checked = this.view(a, r)
    source(sum === checked.manifestDigest && !checked.missing.length)
    this.access.require(a, 'intakes.check')
    this.access.require(a, 'jobs.read')
    const submission = {
      ...route(r),
      submissionId: key,
      text: string(this.access.content(a, 'intake.input', r.content_id), 'text'),
      fileIds: checked.items.map((item) => id(item, 'fileId')),
    }
    const job = id(this.jobs.submit(a, submission, 'intake'), 'jobId')
    changed(
      this.#intakeStore.intakeAdvance({
        state: 'confirmed',
        tenantId: t,
        spaceId: s,
        intakeId: key,
        revision: next - 1,
        expiresMs: Date.now(),
      }),
    )
    changed(
      this.#intakeStore.intakeConfirm({
        tenantId: t,
        spaceId: s,
        intakeId: key,
        revision: next,
        manifestDigest: sum,
        jobId: job,
        actor: a.actor,
        confirmedMs: now,
      }),
    )
    this.jobs.startIntake(a, job)
    requireManifest(this.db, a, job)
    return key
  }
}
