import {
  Database,
  asObject,
  Failure,
  bool,
  changed,
  conflict,
  digest,
  found,
  id,
  ids,
  only,
  positive,
  revision,
  space,
  text,
  write,
  type Db03Actor,
  type Json,
  type Routes,
  type Row,
} from '../core/public.ts'
import { plain } from '../content/public.ts'
import { fields, type Selection } from '../release/public.ts'
import { future, summary, terminal } from './events.ts'
import { JobExecution } from './execution.ts'
import { purchase, purchaseTool } from './purchase.ts'
import { collaborative, owner } from './records.ts'
import { JobRecipients } from './recipients.ts'
import { intakeOverhead } from './intake.ts'

type Channel = 'chat' | 'intake' | 'staff' | 'delegate' | 'a2a'

export class Db03Jobs extends JobExecution {
  intakeRemaining(a: Db03Actor, route: Json, text: string, lines: Row[], slots: number) {
    const selected = this.resolveIntake(a, route)
    const fixed = this.agents.instructions(a, space(selected.executor), selected.config) + '\n\n' + text
    const bytes = this.models.remainingInput(a, selected.model, fixed) - intakeOverhead
    return this.files.remaining(a, lines, slots, bytes)
  }
  intakeReport(a: Db03Actor, job: string, input?: Json): Json {
    const row = this.requireJob(a, job)
    const report = this.report(a, row)
    if (!input) return report.view()
    this.latest(row)
    const updated = report.act(input, (execution) => {
      changed(this.db.update('job.rebind', this.authority(a), a.tenant, job, a.actor, row.number('revision')))
      this.runtime.enqueue(a, this.selection(a, row), execution, execution)
    })
    return summary(updated)
  }

  static readonly ROUTES: Routes = {
    jobs: [
      'submit',
      'list',
      'read',
      'events',
      'answer',
      'cancel',
      'retry',
      'supply',
      'resume',
      'upload',
      'download',
      'export',
      'delivery',
      'deliver',
      'inbox',
      'receive',
    ],
  }

  handle(a: Db03Actor, op: string, input: Json) {
    const { access, db } = this
    if (['jobs.delivery', 'jobs.deliver', 'jobs.inbox', 'jobs.receive'].includes(op))
      return new JobRecipients(db, access, this.deployments, this.events, this).handle(a, op, input)
    if (op === 'jobs.submit') return db.transaction(() => this.submit(a, input, 'chat'))
    if (op === 'jobs.upload') return access.command(a, op, input, () => this.files.upload(a, input))
    if (['jobs.cancel', 'jobs.retry', 'jobs.supply', 'jobs.resume'].includes(op)) {
      const response = access.command(a, op, input, () => this.command(a, op, input))
      return db.transaction(() => {
        this.requireJob(a, id(input, 'jobId'))
        return response
      })
    }
    return db.transaction(() => this.read(a, op, input))
  }
  resolveIntake(a: Db03Actor, input: Json) {
    this.access.require(a, 'jobs.submit')
    return this.deployments.resolve(a, input, 'chat')
  }
  private authority(a: Db03Actor) {
    return this.access.putContent(a, 'job-authority', { sessionId: a.sessionId, epoch: a.identityEpoch })
  }

  // 重投按提交号读回原始结果，重试使用新的执行号。
  submit(a: Db03Actor, input: Json, channel: Channel): Json {
    const { db, access, files, knowledge } = this
    if (!db.inTransaction()) throw Failure.unavailable()
    access.require(a, 'jobs.submit')
    const submission = id(input, 'submissionId'),
      fingerprint = digest(input),
      t = a.tenant
    const prior = db.one('job.original', t, a.actor, channel, submission)
    if (prior) {
      this.requireJob(a, prior.text('job_id'), true)
      if (fingerprint === prior.text('digest'))
        return access.content(a, 'submission', prior.text('receipt_id'))
    }
    const follow = 'sessionId' in input
    only(
      input,
      'submissionId',
      'text',
      'fileIds',
      'citationIds',
      'tool',
      'needsInput',
      'due',
      'recipient',
      ...(follow ? ['sessionId', 'expectedRound'] : ['agentId', 'version', 'basisId', 'selection']),
    )
    const confirmed = 'selection' in input ? asObject(input.selection) : undefined
    if (confirmed && (channel !== 'chat' || !('basisId' in input))) throw Failure.invalid()
    plain(text(input, 'text', 32000), 32000)
    const job = Database.id(),
      attempt = Database.id(),
      purpose = channel === 'intake' ? 'chat' : channel
    const sessionId = follow ? id(input, 'sessionId') : Database.id(),
      now = Date.now()
    const due = 'due' in input ? positive(input, 'due') : 0
    if (due && (channel !== 'chat' || due <= now || due > now + 365 * 86400000)) throw Failure.invalid()
    const fileIds = 'fileIds' in input ? ids(input, 'fileIds', channel === 'intake' ? 13 : 4) : []
    if (channel === 'intake' && fileIds.length !== 13) throw Failure.invalid()
    const citations = 'citationIds' in input ? ids(input, 'citationIds', 12) : []
    const tool = 'tool' in input ? id(input, 'tool') : null
    const needsInput = 'needsInput' in input && bool(input, 'needsInput')
    if (needsInput && tool) throw Failure.invalid()
    const expectedRound = follow ? positive(input, 'expectedRound') : 0
    if (prior) {
      // Check the shape of the changed request without resolving today's route.
      if (!follow) {
        id(input, 'agentId')
        if ('basisId' in input) id(input, 'basisId')
        if ('version' in input) positive(input, 'version')
      }
      throw new Failure(409, 'SUBMISSION_CONFLICT')
    }
    if ('recipient' in input && (follow || channel !== 'chat')) throw Failure.forbidden()
    access.require(a, 'models.use')
    let round = 1,
      selected: Selection
    if (follow) {
      const session = found(db.one('chat.get', t, sessionId))
      selected = this.binding(a, session)
      this.deployments.checkFollowUp(a, session)
      if (
        channel !== session.text('channel') ||
        selected.basis.text('state') !== 'active' ||
        session.number('round') !== expectedRound
      )
        throw conflict()
      const previous = this.requireJob(a, session.text('latest_job'))
      if (!terminal.has(previous.text('state'))) throw new Failure(409, 'SESSION_BUSY')
      round = session.number('round') + 1
      changed(db.update('chat.advance', job, t, sessionId, round - 1, a.actor))
    } else {
      // Only synthetic machine requests may use the server's automatic selection without a preview.
      if (channel === 'chat' && !confirmed && !(access.rehearsal() && a.sessionId.startsWith('w-')))
        throw new Failure(409, 'ROUTE_REQUIRED')
      selected = this.deployments.resolve(a, input, purpose)
      if (
        confirmed &&
        (selected.id !== id(input, 'basisId') || digest(confirmed) !== digest(selected.summary()))
      )
        throw new Failure(409, 'ROUTE_CHANGED')
      const { basis, release } = selected
      changed(db.update('chat.create', t, sessionId, a.actor, a.space, channel, job, now))
      changed(
        db.update(
          'chat.bind',
          t,
          sessionId,
          selected.id,
          basis.number('grant_rev'),
          selected.agent,
          selected.version,
          a.identityEpoch,
          this.epoch(a),
          purpose,
          basis.text('payer'),
          basis.text('accepted_fields'),
          release.text('environment_id'),
          release.number('environment_rev'),
          selected.choice?.kind ?? null,
          selected.choice?.revision ?? null,
          selected.choice?.expiresMs ?? null,
        ),
      )
    }
    const allowed = fields(selected.basis)
    this.checkCollaboration(a, selected, false)
    if (collaborative(selected) && purpose === 'a2a') throw Failure.forbidden()
    if (fileIds.length && !allowed.has('files')) throw Failure.forbidden()
    if (
      citations.length &&
      (!knowledge || !allowed.has('knowledge') || !('knowledgeRevision' in selected.config))
    )
      throw Failure.forbidden()
    if (citations.length) knowledge?.ready(a, positive(selected.config, 'knowledgeRevision'), 'search')
    if (
      tool &&
      (!this.enterprise ||
        !allowed.has('tools') ||
        !Array.isArray(selected.config.tools) ||
        !selected.config.tools.includes(tool))
    )
      throw Failure.forbidden()
    const review = collaborative(selected) && !!(tool || needsInput)
    if (
      review &&
      tool === 'stock_lookup' &&
      !allowed.has('inventory') &&
      Array.isArray(selected.config.collaborators) &&
      selected.config.collaborators.some((edge) => asObject(edge).inventory === true)
    )
      throw Failure.forbidden()
    const planning = tool === purchaseTool
    if (planning && channel === 'staff' && (fileIds.length || collaborative(selected)))
      throw Failure.forbidden()
    if (planning && !['chat', 'staff'].includes(channel)) throw Failure.forbidden()
    const state = review || planning ? 'queued' : tool ? 'waiting' : needsInput ? 'needs_input' : 'queued'
    changed(
      db.update(
        'job.new',
        t,
        job,
        sessionId,
        a.actor,
        a.space,
        selected.agent,
        selected.version,
        selected.id,
        attempt,
        state,
        now,
        now,
        round,
        channel,
        this.authority(a),
        tool,
        due,
      ),
    )
    changed(db.update('job.attempt', t, job, attempt, 1, job, state))
    changed(db.update('job.input', t, job, 1, access.putContent(a, 'job-input', input), fingerprint))
    if ('recipient' in input)
      new JobRecipients(db, access, this.deployments, this.events, this).designate(
        a,
        job,
        id(input, 'recipient'),
      )
    for (const [index, file] of fileIds.entries()) files.attach(a, job, file, index + 1)
    if (fileIds.length) files.context(a, job)
    for (const citation of citations) {
      if (!knowledge) throw Failure.forbidden()
      knowledge.citation(a, citation, selected.id)
      changed(db.update('kb.lineage', t, citation, 'job', job, now))
    }
    this.events.start(t, job, due ? 'scheduled' : state, attempt, now)
    if (review) {
      changed(db.update('job.step', t, job, 'review', tool ?? 'input', 'open'))
    }
    if (state === 'queued')
      this.runtime.enqueue(
        a,
        selected,
        job,
        review || planning || channel === 'intake' ? job : sessionId,
        due,
      )
    else this.waitFor(t, job, tool, now)
    const receipt = { ...summary(found(db.one('job.get', t, job))), selection: selected.summary() }
    changed(
      db.update(
        'job.submit',
        t,
        a.actor,
        channel,
        submission,
        fingerprint,
        job,
        access.putContent(a, 'submission', receipt),
      ),
    )
    return receipt
  }

  cancelInbound(a: Db03Actor, jobId: string, requestId: string) {
    this.access.require(a, 'jobs.cancel')
    const row = this.requireJob(a, jobId)
    if (row.text('channel') !== 'a2a') throw Failure.invisible()
    if (row.text('state') !== 'cancelled')
      this.command(a, 'jobs.cancel', { requestId, jobId, expectedRevision: row.number('revision') })
  }
  staffReceipt(a: Db03Actor, jobId: string) {
    if (!a.sessionId.startsWith('staff:')) throw Failure.forbidden()
    const row = this.requireJob(a, jobId)
    if (row.text('channel') !== 'staff') throw Failure.invisible()
    this.command(a, 'jobs.resume', {
      requestId: Database.id(),
      jobId,
      expectedRevision: row.number('revision'),
      receiptOnly: true,
    })
  }
  purchaseState(a: Db03Actor, job: string) {
    const row = this.toolJob(a, job, purchaseTool)
    this.latest(row)
    const result = summary(row)
    this.purchases.project(row, result)
    if (row.text('state') === 'failed')
      result.retryable =
        found(this.db.one('job.execution', a.tenant, job, row.text('attempt_id'))).number('retryable') === 1
    return result
  }
  retryStaff(a: Db03Actor, jobId: string, expectedRevision: number, requestId: string) {
    if (!a.sessionId.startsWith('staff:')) throw Failure.forbidden()
    if (this.toolJob(a, jobId, purchaseTool).text('channel') !== 'staff') throw Failure.invisible()
    return this.command(a, 'jobs.retry', { requestId, jobId, expectedRevision })
  }
  private latest(row: Row) {
    const session = found(this.db.one('chat.get', row.text('tenant_id'), row.text('session_id')))
    if (row.text('job_id') !== session.text('latest_job')) throw conflict()
  }
  private command(a: Db03Actor, op: string, input: Json): Json {
    const { db, access, events, runtime } = this
    write(input, 'jobId', ...(op === 'jobs.supply' ? ['text'] : op === 'jobs.resume' ? ['receiptOnly'] : []))
    const job = id(input, 'jobId'),
      t = a.tenant,
      row = this.requireJob(a, job)
    this.latest(row)
    revision(input, row.number('revision'))
    const state = row.text('state')
    let attempt = row.text('attempt_id')
    const current = found(db.one('job.execution', t, job, attempt))
    let execution = current.text('execution_id')
    const now = Date.now()
    changed(
      db.update('job.command', t, job, id(input, 'requestId'), op, a.actor, row.number('revision'), now),
    )
    if (op === 'jobs.cancel') {
      const step = this.purchases.dispatch(row)
      if (step && (state !== 'waiting' || step.fields.call_id != null)) throw conflict()
      if (state === 'queued' || state === 'running') runtime.cancel(t, execution)
      else if (state !== 'needs_input' && state !== 'waiting') throw conflict()
      db.update('job.endWait', now, t, job)
      if (this.reviewStep(row)) this.agents.collaboration().cancel(t, job)
      return summary(events.transition(row, attempt, 'cancelled'))
    }
    if (future(row)) throw conflict()
    if (op === 'jobs.supply') {
      if (state !== 'needs_input') throw conflict()
      const material = { text: plain(text(input, 'text', 32000), 32000) }
      changed(
        db.update('job.input', t, job, 2, access.putContent(a, 'job-input', material), digest(material)),
      )
    } else {
      if (op === 'jobs.retry') {
        if (state !== 'failed' || current.number('retryable') !== 1) throw conflict()
        const step = this.purchases.dispatch(row)
        if (step) {
          if (!this.enterprise) throw Failure.unavailable()
          changed(db.update('job.rebind', this.authority(a), t, job, a.actor, row.number('revision')))
          const call = this.purchases.retry(row, step)
          this.enterprise.purchaseRetry(a, job, call)
          return this.purchaseState(a, job)
        }
      } else {
        if (state !== 'receipt') throw conflict()
        const receipt = this.receipt(a, row)
        if ('receiptOnly' in input && bool(input, 'receiptOnly')) {
          if (this.reviewStep(row)) throw new Failure(409, 'REVIEW_REQUIRED')
          if (db.all('job.files', t, job).length) throw new Failure(409, 'ATTACHMENTS_REQUIRED')
          events.finish(a, row, receipt, 'receipt')
          return summary(found(db.one('job.get', t, job)))
        }
        if (purchase(row)) changed(db.update('job.step', t, job, 'report', 'report', 'open'))
      }
    }
    if (op !== 'jobs.supply' || this.reviewStep(row)) {
      attempt = Database.id()
      execution = attempt
      changed(
        db.update('job.attempt', t, job, attempt, current.number('attempt_no') + 1, execution, 'queued'),
      )
    }
    db.update('job.endWait', now, t, job)
    changed(db.update('job.rebind', this.authority(a), t, job, a.actor, row.number('revision')))
    const planning = purchase(row) && !this.purchases.current(row)
    const scope = this.preflight(row) || planning ? job : row.text('session_id')
    runtime.enqueue(
      a,
      this.selection(a, row),
      execution,
      row.text('channel') === 'intake' ? execution : scope,
    )
    return summary(events.transition(row, attempt, 'queued'))
  }
  requireTool(a: Db03Actor, job: string, tool: string) {
    const row = this.toolJob(a, job, tool)
    if (future(row)) throw conflict()
    if (purchase(row)) return this.latest(row)
    if (
      ![
        'waiting',
        'confirm',
        'ready',
        'interaction_required',
        'enterprise_pending',
        'unknown',
        'receipt',
        'succeeded',
      ].includes(row.text('state'))
    )
      throw conflict()
  }
  requireReceipt(a: Db03Actor, job: string, tool: string) {
    this.toolJob(a, job, tool)
  }
  private toolJob(a: Db03Actor, job: string, tool: string) {
    const row = this.requireJob(a, job)
    const selected = this.selection(a, row)
    if (
      tool !== row.fields.tool ||
      !fields(selected.basis).has('tools') ||
      !Array.isArray(selected.config.tools) ||
      !selected.config.tools.includes(tool)
    )
      throw Failure.forbidden()
    return row
  }
  toolResult(a: Db03Actor, job: string, call: string, status: string, operationId: string | null) {
    const { db } = this,
      t = a.tenant
    const row = found(db.one('job.get', t, job))
    owner(a, row)
    if (purchase(row))
      return this.purchases.result(row, call, status, operationId, () => {
        this.purchaseState(a, job)
        changed(db.update('job.rebind', this.authority(a), t, job, a.actor, row.number('revision')))
        const attempt = row.text('attempt_id')
        this.runtime.enqueue(a, this.selection(a, row), attempt, attempt)
      })
    const step = found(db.one('job.stepInfo', t, job, 'tool'))
    if (step.fields.call_id != null && step.text('call_id') !== call) throw conflict()
    if (step.text('state') === status && step.fields.operation_id === operationId) return
    if (terminal.has(step.text('state'))) throw conflict()
    let state = status
    if (status === 'confirmation') state = 'confirm'
    else if (status === 'succeeded') state = 'receipt'
    else if (status === 'sending') state = 'waiting'
    else if (
      ![
        'ready',
        'interaction_required',
        'enterprise_pending',
        'unknown',
        'rejected',
        'failed',
        'cancelled',
      ].includes(status)
    )
      throw Failure.invalid()
    changed(
      db.update('job.changeStep', call, operationId, status, t, job, 'tool', step.number('revision'), call),
    )
    if (row.text('state') === 'cancelled') return
    if (terminal.has(state) && this.reviewStep(row)) this.agents.collaboration().cancel(t, job)
    if (row.text('state') !== state) this.events.transition(row, row.text('attempt_id'), state)
    if (terminal.has(status)) db.update('job.endWait', Date.now(), t, job)
  }
}
