import { bindingKey, builtin, isToolBinding, isToolSet } from '@mira/contracts/tool-binding'
import { plain } from '../content/public.ts'
import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  asObject,
  bool,
  changed,
  conflict,
  digest,
  found,
  id,
  ids,
  only,
  positive,
  requiredColumn,
  revision,
  space,
  text,
  write,
  type Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import { fields, type Selection } from '../release/public.ts'
import { future, summary, terminal } from './events.ts'
import { JobExecution } from './execution.ts'
import { intakeOverhead } from './intake.ts'
import { purchase, purchaseTool } from './purchase.ts'
import { JobRecipients } from './recipients.ts'
import { collaborative, owner } from './records.ts'
import { JobsStore } from './store.generated.ts'

type Channel = 'chat' | 'intake' | 'staff' | 'delegate' | 'a2a'

export class Jobs extends JobExecution {
  readonly #jobsStore = new JobsStore(this.db)
  intakeRemaining(a: Actor, route: Json, text: string, lines: Views['IntakeLinesView'][], slots: number) {
    const selected = this.resolveIntake(a, route)
    const fixed = this.assets.instructions(a, space(selected.executor), selected.config) + '\n\n' + text
    const bytes = this.models.remainingInput(a, selected.model, fixed) - intakeOverhead
    return this.files.remaining(a, lines, slots, bytes)
  }
  intakeReport(a: Actor, job: string, input?: Json): Json {
    const row = this.requireJob(a, job)
    const report = this.report(a, row)
    if (!input) return report.view()
    this.latest(row)
    const updated = report.act(input, (execution) => {
      changed(
        this.#jobsStore.jobRebind({
          authorityId: this.authority(a),
          tenantId: a.tenant,
          jobId: job,
          actor: a.actor,
          revision: row.revision,
        }),
      )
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

  private requireSelectionTool(selected: Selection, requested: unknown) {
    if (!isToolBinding(requested)) throw Failure.invalid()
    if (
      !this.enterprise ||
      !fields(selected.basis).has('tools') ||
      !isToolSet(selected.config.tools) ||
      !selected.config.tools.some(
        (b) => bindingKey(b) === bindingKey(requested) && digest(b) === digest(requested),
      )
    )
      throw Failure.forbidden()
  }

  // Read the original submission before considering today's route. A replay must never create a new job.
  private pendingUse(a: Actor, input: Json) {
    this.access.require(a, 'jobs.submit')
    const submissionId = id(input, 'submissionId')
    const prior = this.#jobsStore.jobOriginal({
      tenantId: a.tenant,
      actor: a.actor,
      channel: 'chat',
      submissionId,
    })
    if (prior) {
      this.requireJob(a, prior.job_id, true)
      if (prior.digest !== digest(input)) return
      const receipt = this.access.content(a, 'submission', prior.receipt_id)
      return { offer: asObject(receipt.selection), original: prior.job_id }
    }
    this.access.require(a, 'models.use')
    const selected =
      'sessionId' in input
        ? this.binding(
            a,
            found(this.#jobsStore.chatGet({ tenantId: a.tenant, sessionId: id(input, 'sessionId') })),
          )
        : this.deployments.resolve(a, input, 'chat')
    if ('tool' in input) this.requireSelectionTool(selected, input.tool)
    return { offer: selected.summary(), original: null }
  }

  async handle(a: Actor, op: string, input: Json) {
    if (op === 'jobs.submit' && this.enterprise) {
      const pending = this.db.transaction(() => this.pendingUse(a, input))
      if (pending) {
        const { offer, original } = pending
        let allowed
        try {
          allowed = await this.enterprise.checkOffers(a, [offer])
        } catch (error) {
          if (!(error instanceof Failure) || error.status !== 503 || !original) throw error
          // The original job can still be tracked without disclosing an unverified binding.
          return this.db.transaction(() => {
            this.access.require(a, 'jobs.submit')
            return summary(this.requireJob(a, original, true))
          })
        }
        if (!allowed(offer)) throw Failure.invisible()
        return this.db.transaction(() => {
          const receipt = this.submit(a, input, 'chat')
          if (!allowed(asObject(receipt.selection))) throw Failure.invisible()
          return receipt
        })
      }
    }
    if (
      this.enterprise &&
      [
        'jobs.retry',
        'jobs.resume',
        'jobs.supply',
        'jobs.read',
        'jobs.answer',
        'jobs.export',
        'jobs.events',
      ].includes(op)
    ) {
      const selected = this.db.transaction(() => {
        this.access.require(a, op === 'jobs.answer' ? 'jobs.read' : op)
        const row = this.requireJob(a, id(input, 'jobId'))
        return row.tool == null ? null : this.toolBinding(a, row.job_id, row.tool)
      })
      if (selected && (!builtin(selected) || ['jobs.retry', 'jobs.resume', 'jobs.supply'].includes(op)))
        await this.enterprise.checkUse(a, selected)
    }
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
  resolveIntake(a: Actor, input: Json) {
    this.access.require(a, 'jobs.submit')
    return this.deployments.resolve(a, input, 'chat')
  }
  private authority(a: Actor) {
    return this.access.putContent(a, 'job-authority', { sessionId: a.sessionId, epoch: a.identityEpoch })
  }

  // 重投按提交号读回原始结果，重试使用新的执行号。
  submit(a: Actor, input: Json, channel: Channel): Json {
    const { db, access, files, knowledge } = this
    if (!db.inTransaction()) throw Failure.unavailable()
    access.require(a, 'jobs.submit')
    const submission = id(input, 'submissionId'),
      fingerprint = digest(input),
      t = a.tenant
    const prior = this.#jobsStore.jobOriginal({
      tenantId: t,
      actor: a.actor,
      channel,
      submissionId: submission,
    })
    if (prior) {
      this.requireJob(a, prior.job_id, true)
      if (fingerprint === prior.digest) return access.content(a, 'submission', prior.receipt_id)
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
    if ('tool' in input && !isToolBinding(input.tool)) throw Failure.invalid()
    const tool = isToolBinding(input.tool) ? bindingKey(input.tool) : null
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
      const session = found(this.#jobsStore.chatGet({ tenantId: t, sessionId }))
      selected = this.binding(a, session)
      this.deployments.checkFollowUp(a, session)
      if (channel !== session.channel || selected.basis.state !== 'active' || session.round !== expectedRound)
        throw conflict()
      const previous = this.requireJob(a, session.latest_job)
      if (!terminal.has(previous.state)) throw new Failure(409, 'SESSION_BUSY')
      round = session.round + 1
      changed(
        this.#jobsStore.chatAdvance({
          latestJob: job,
          tenantId: t,
          sessionId,
          round: round - 1,
          actor: a.actor,
        }),
      )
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
      changed(
        this.#jobsStore.chatCreate({
          tenantId: t,
          sessionId,
          actor: a.actor,
          spaceId: a.space,
          channel,
          latestJob: job,
          createdMs: now,
        }),
      )
      changed(
        this.#jobsStore.chatBind({
          tenantId: t,
          sessionId,
          basisId: selected.id,
          grantRev: basis.grant_rev,
          agentId: selected.agent,
          version: selected.version,
          identityEpoch: a.identityEpoch,
          membershipEpoch: this.epoch(a),
          purpose,
          payer: basis.payer,
          fields: requiredColumn(basis.accepted_fields),
          environmentId: release.environment_id,
          environmentRev: release.environment_rev,
          choiceKind: selected.choice?.kind ?? null,
          choiceRevision: selected.choice?.revision ?? null,
          pilotExpiresMs: selected.choice?.expiresMs ?? null,
        }),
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
    if (tool) this.requireSelectionTool(selected, input.tool)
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
      this.#jobsStore.jobNew({
        tenantId: t,
        jobId: job,
        sessionId,
        actor: a.actor,
        spaceId: a.space,
        agentId: selected.agent,
        version: selected.version,
        basisId: selected.id,
        attemptId: attempt,
        state,
        createdMs: now,
        updatedMs: now,
        round,
        channel,
        authorityId: this.authority(a),
        tool,
        dueMs: due,
      }),
    )
    changed(
      this.#jobsStore.jobAttempt({
        tenantId: t,
        jobId: job,
        attemptId: attempt,
        attemptNo: 1,
        executionId: job,
        state,
      }),
    )
    changed(
      this.#jobsStore.jobInput({
        tenantId: t,
        jobId: job,
        ordinal: 1,
        contentId: access.putContent(a, 'job-input', input),
        digest: fingerprint,
      }),
    )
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
      knowledge.linkJob(a, citation, selected.id, job, now)
    }
    this.events.start(t, job, due ? 'scheduled' : state, attempt, now)
    if (review) {
      changed(
        this.#jobsStore.jobStep({
          tenantId: t,
          jobId: job,
          stepId: 'review',
          kind: tool ?? 'input',
          state: 'open',
        }),
      )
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
    const receipt = {
      ...summary(found(this.#jobsStore.jobGet({ tenantId: t, jobId: job }))),
      selection: selected.summary(),
    }
    changed(
      this.#jobsStore.jobSubmit({
        tenantId: t,
        actor: a.actor,
        channel,
        submissionId: submission,
        digest: fingerprint,
        jobId: job,
        receiptId: access.putContent(a, 'submission', receipt),
      }),
    )
    return receipt
  }

  cancelInbound(a: Actor, jobId: string, requestId: string) {
    this.access.require(a, 'jobs.cancel')
    const row = this.requireJob(a, jobId)
    if (row.channel !== 'a2a') throw Failure.invisible()
    if (row.state !== 'cancelled')
      this.command(a, 'jobs.cancel', { requestId, jobId, expectedRevision: row.revision })
  }
  staffReceipt(a: Actor, jobId: string) {
    if (!a.sessionId.startsWith('staff:')) throw Failure.forbidden()
    const row = this.requireJob(a, jobId)
    if (row.channel !== 'staff') throw Failure.invisible()
    this.command(a, 'jobs.resume', {
      requestId: Database.id(),
      jobId,
      expectedRevision: row.revision,
      receiptOnly: true,
    })
  }
  purchaseState(a: Actor, job: string) {
    const row = this.toolJob(a, job, purchaseTool)
    this.latest(row)
    const result = summary(row)
    this.purchases.project(row, result)
    if (row.state === 'failed')
      result.retryable =
        found(this.#jobsStore.jobExecution({ tenantId: a.tenant, jobId: job, attemptId: row.attempt_id }))
          .retryable === 1
    return result
  }
  retryStaff(a: Actor, jobId: string, expectedRevision: number, requestId: string) {
    if (!a.sessionId.startsWith('staff:')) throw Failure.forbidden()
    if (this.toolJob(a, jobId, purchaseTool).channel !== 'staff') throw Failure.invisible()
    return this.command(a, 'jobs.retry', { requestId, jobId, expectedRevision })
  }
  private latest(row: Views['JobGetView']) {
    const session = found(this.#jobsStore.chatGet({ tenantId: row.tenant_id, sessionId: row.session_id }))
    if (row.job_id !== session.latest_job) throw conflict()
  }
  private command(a: Actor, op: string, input: Json): Json {
    const { access, events, runtime } = this
    write(input, 'jobId', ...(op === 'jobs.supply' ? ['text'] : op === 'jobs.resume' ? ['receiptOnly'] : []))
    const job = id(input, 'jobId'),
      t = a.tenant,
      row = this.requireJob(a, job)
    this.latest(row)
    revision(input, row.revision)
    const state = row.state
    let attempt = row.attempt_id
    const current = found(this.#jobsStore.jobExecution({ tenantId: t, jobId: job, attemptId: attempt }))
    let execution = current.execution_id
    const now = Date.now()
    changed(
      this.#jobsStore.jobCommand({
        tenantId: t,
        jobId: job,
        requestId: id(input, 'requestId'),
        action: op,
        actor: a.actor,
        expectedRevision: row.revision,
        createdMs: now,
      }),
    )
    if (op === 'jobs.cancel') {
      const step = this.purchases.dispatch(row)
      if (step && (state !== 'waiting' || step.call_id != null)) throw conflict()
      if (state === 'ready') {
        if (!this.enterprise) throw conflict()
        this.enterprise.cancelRead(a, job)
        return summary(found(this.#jobsStore.jobGet({ tenantId: t, jobId: job })))
      }
      if (state === 'queued' || state === 'running') runtime.cancel(t, execution)
      else if (state !== 'needs_input' && state !== 'waiting') throw conflict()
      this.#jobsStore.jobEndWait({ closedMs: now, tenantId: t, jobId: job })
      if (this.reviewStep(row)) this.collaboration().cancel(t, job)
      return summary(events.transition(row, attempt, 'cancelled'))
    }
    if (future(row)) throw conflict()
    if (op === 'jobs.supply') {
      if (state !== 'needs_input') throw conflict()
      const material = { text: plain(text(input, 'text', 32000), 32000) }
      changed(
        this.#jobsStore.jobInput({
          tenantId: t,
          jobId: job,
          ordinal: 2,
          contentId: access.putContent(a, 'job-input', material),
          digest: digest(material),
        }),
      )
    } else {
      if (op === 'jobs.retry') {
        if (state !== 'failed' || current.retryable !== 1) throw conflict()
        const step = this.purchases.dispatch(row)
        if (step) {
          if (!this.enterprise) throw Failure.unavailable()
          changed(
            this.#jobsStore.jobRebind({
              authorityId: this.authority(a),
              tenantId: t,
              jobId: job,
              actor: a.actor,
              revision: row.revision,
            }),
          )
          const call = this.purchases.retry(row, step)
          this.enterprise.purchaseRetry(a, job, requiredColumn(call))
          return this.purchaseState(a, job)
        }
      } else {
        if (state !== 'receipt') throw conflict()
        const receipt = this.receipt(a, row)
        if ('receiptOnly' in input && bool(input, 'receiptOnly')) {
          if (this.reviewStep(row)) throw new Failure(409, 'REVIEW_REQUIRED')
          if (this.#jobsStore.jobFiles({ tenantId: t, jobId: job }).length)
            throw new Failure(409, 'ATTACHMENTS_REQUIRED')
          events.finish(a, row, receipt, 'receipt')
          return summary(found(this.#jobsStore.jobGet({ tenantId: t, jobId: job })))
        }
        if (purchase(row))
          changed(
            this.#jobsStore.jobStep({
              tenantId: t,
              jobId: job,
              stepId: 'report',
              kind: 'report',
              state: 'open',
            }),
          )
      }
    }
    if (op !== 'jobs.supply' || this.reviewStep(row)) {
      attempt = Database.id()
      execution = attempt
      changed(
        this.#jobsStore.jobAttempt({
          tenantId: t,
          jobId: job,
          attemptId: attempt,
          attemptNo: current.attempt_no + 1,
          executionId: execution,
          state: 'queued',
        }),
      )
    }
    this.#jobsStore.jobEndWait({ closedMs: now, tenantId: t, jobId: job })
    changed(
      this.#jobsStore.jobRebind({
        authorityId: this.authority(a),
        tenantId: t,
        jobId: job,
        actor: a.actor,
        revision: row.revision,
      }),
    )
    const planning = purchase(row) && !this.purchases.current(row)
    const scope = this.preflight(row) || planning ? job : row.session_id
    runtime.enqueue(a, this.selection(a, row), execution, row.channel === 'intake' ? execution : scope)
    return summary(events.transition(row, attempt, 'queued'))
  }
  requireTool(a: Actor, job: string, tool: string) {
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
      ].includes(row.state)
    )
      throw conflict()
  }
  toolBinding(a: Actor, job: string, tool: string) {
    const row = this.toolJob(a, job, tool)
    const items = this.selection(a, row).config.tools
    if (!isToolSet(items)) throw Failure.forbidden()
    const item = items.find((t) => bindingKey(t) === tool)
    if (!item) throw Failure.forbidden()
    return item
  }
  requireReceipt(a: Actor, job: string, tool: string) {
    this.toolJob(a, job, tool)
  }
  private toolJob(a: Actor, job: string, tool: string) {
    const row = this.requireJob(a, job)
    if (tool !== row.tool) throw Failure.forbidden()
    return row
  }
  toolResult(a: Actor, job: string, call: string, status: string, operationId: string | null) {
    const t = a.tenant
    const row = found(this.#jobsStore.jobGet({ tenantId: t, jobId: job }))
    owner(a, row)
    if (purchase(row))
      return this.purchases.result(row, call, status, operationId, () => {
        this.purchaseState(a, job)
        changed(
          this.#jobsStore.jobRebind({
            authorityId: this.authority(a),
            tenantId: t,
            jobId: job,
            actor: a.actor,
            revision: row.revision,
          }),
        )
        const attempt = row.attempt_id
        this.runtime.enqueue(a, this.selection(a, row), attempt, attempt)
      })
    const step = found(this.#jobsStore.jobStepInfo({ tenantId: t, jobId: job, stepId: 'tool' }))
    if (step.call_id != null && step.call_id !== call) throw conflict()
    if (step.state === status && step.operation_id === operationId) return
    if (terminal.has(step.state)) throw conflict()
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
      this.#jobsStore.jobChangeStep({
        callId: call,
        operationId,
        state: status,
        tenantId: t,
        jobId: job,
        stepId: 'tool',
        revision: step.revision,
        previousCallId: call,
      }),
    )
    if (row.state === 'cancelled') return
    if (terminal.has(state) && this.reviewStep(row)) this.collaboration().cancel(t, job)
    if (row.state !== state) this.events.transition(row, row.attempt_id, state)
    if (terminal.has(status)) this.#jobsStore.jobEndWait({ closedMs: Date.now(), tenantId: t, jobId: job })
  }

  sessionForInbound(q: Readonly<{ tenantId: string; sessionId: string }>) {
    return this.#jobsStore.chatGet(q)
  }

  startIntake(a: Actor, jobId: string) {
    changed(
      this.#jobsStore.jobStep({ tenantId: a.tenant, jobId, stepId: 'intake', kind: 'intake', state: 'both' }),
    )
  }
}
