import { savedReview } from '../collaboration/public.ts'
import { plain } from '../content/public.ts'
import type { Views } from '../core/public.ts'
import {
  changed,
  conflict,
  Failure,
  found,
  hash,
  ids,
  requiredColumn,
  space,
  string,
  type Actor,
} from '../core/public.ts'
import { future } from './events.ts'
import { IntakeReport, type Manifest } from './intake.ts'
import { purchase, recorded } from './purchase.ts'
import { collaborative, JobRecords } from './records.ts'
import { JobsStore } from './store.generated.ts'

type Evidence = (actor: Actor, job: string) => void

export class JobExecution extends JobRecords {
  readonly #jobsStore = new JobsStore(this.db)
  private checkManifest?: Manifest
  private checkStaff?: Evidence
  manifest(check: Manifest) {
    this.checkManifest = check
  }
  staffEvidence(check: Evidence) {
    this.checkStaff = check
  }
  override requireJob(a: Actor, job: string, receiptOnly = false) {
    const row = super.requireJob(a, job, receiptOnly)
    if (row.channel === 'intake') {
      if (!this.checkManifest) throw Failure.invisible()
      try {
        this.access.require(a, 'intakes.check')
        this.access.require(a, 'jobs.upload')
        this.checkManifest(a, job)
      } catch (error) {
        if (!(error instanceof Failure) || error.status >= 500) throw error
        throw Failure.invisible()
      }
    }
    return row
  }
  protected report(a: Actor, row: Views['JobGetView']) {
    if (!this.checkManifest) throw Failure.invisible()
    return new IntakeReport(
      this.db,
      this.access,
      this.files,
      this.events,
      a,
      row,
      this.models,
      this.checkManifest,
    )
  }

  protected receipt(a: Actor, row: Views['JobGetView']) {
    const step = found(
      this.#jobsStore.jobStepInfo({
        tenantId: a.tenant,
        jobId: row.job_id,
        stepId: purchase(row) ? 'ship' : 'tool',
      }),
    )
    if (!this.enterprise || step.state !== 'succeeded') throw conflict()
    return this.enterprise.receiptText(a, requiredColumn(step.call_id))
  }
  private execution(tenant: string, execution: string) {
    return found(this.#jobsStore.jobByExecution({ tenantId: tenant, executionId: execution }))
  }
  usage(tenant: string, execution: string) {
    const job = this.execution(tenant, execution)
    return { basisId: job.basis_id, jobId: job.job_id }
  }
  prompt(tenant: string, execution: string) {
    const row = this.execution(tenant, execution)
    return this.question(this.sender(row), row)
  }
  historyPrompt(tenant: string, execution: string, prior: string) {
    const current = this.execution(tenant, execution),
      row = this.execution(tenant, prior)
    if (
      current.session_id !== row.session_id ||
      current.channel !== row.channel ||
      current.round <= row.round ||
      row.state !== 'succeeded'
    )
      throw Failure.forbidden()
    const actor = this.sender(current)
    this.requireJob(actor, current.job_id)
    return this.question(actor, row)
  }
  private question(a: Actor, row: Views['JobGetView']) {
    const job = row.job_id
    this.requireJob(a, job)
    if (row.channel === 'staff') {
      if (!this.checkStaff) throw Failure.forbidden()
      this.checkStaff(a, job)
    }
    if (future(row) || !['queued', 'running', 'succeeded'].includes(row.state)) throw conflict()
    const input = this.input(a, job)
    if (row.channel === 'intake') return this.report(a, row).prompt(string(input, 'text'))
    let text = string(input, 'text') + this.files.context(a, job)
    for (const citation of 'citationIds' in input ? ids(input, 'citationIds', 12) : []) {
      if (!this.knowledge) throw Failure.forbidden()
      const hit = this.knowledge.citation(a, citation)
      text += '\n\n' + string(hit, 'title') + '\n' + plain(string(hit, 'text'), 4096)
    }
    if (purchase(row)) {
      const step = this.purchases.current(row)
      if (!step) return text + '\n\n请核对采购、预留、发货的办理顺序。此轮只做计划。'
      if (this.purchases.dispatch(row)) return text + '\n\n核对当前办理步骤 ' + step.step_id
    }
    if (row.tool != null && !this.preflight(row)) text += '\n\n' + this.receipt(a, row)
    return text
  }
  protected waitFor(t: string, job: string, tool: string | null, now: number) {
    const step = tool ? 'tool' : 'input',
      state = tool ? 'waiting' : 'needs_input'
    changed(this.#jobsStore.jobStep({ tenantId: t, jobId: job, stepId: step, kind: step, state }))
    changed(this.#jobsStore.jobWait({ tenantId: t, jobId: job, stepId: step, enteredMs: now, reason: state }))
  }
  async refresh(tenant: string, execution: string) {
    const a = this.db.transaction(() => this.sender(this.execution(tenant, execution)))
    await this.access.refreshPrincipal(a)
  }
  recheck(tenant: string, execution: string) {
    const row = this.execution(tenant, execution),
      a = this.sender(row)
    this.requireJob(a, row.job_id)
    this.access.require(a, 'models.use')
  }
  async generate(tenant: string, execution: string, context: string) {
    const { db, access, assets, events } = this
    const { a, selected, attempt, job, question, prompt, stage, inventory, purchasing, planning, intake } =
      db.transaction(() => {
        const row = this.execution(tenant, execution),
          a = this.sender(row)
        access.require(a, 'models.use')
        if (row.state !== 'queued') throw conflict()
        const turn = this.question(a, row)
        if (context !== turn && !context.endsWith('用户\n' + turn)) throw Failure.forbidden()
        const selected = this.selection(a, row)
        const instructions = assets.instructions(a, space(selected.executor), selected.config)
        const attempt = row.attempt_id,
          job = row.job_id
        changed(
          this.#jobsStore.jobNode({
            tenantId: tenant,
            attemptId: attempt,
            executionId: execution,
            requestDigest: hash(context),
            sentMs: Date.now(),
          }),
        )
        events.transition(row, attempt, 'running')
        const stage = this.preflight(row)
        return {
          stage,
          inventory:
            !stage && row.tool === 'stock_lookup' && collaborative(selected) ? this.receipt(a, row) : null,
          purchasing: !!this.purchases.dispatch(row),
          intake: row.channel === 'intake',
          planning: purchase(row) && !this.purchases.current(row),
          a,
          selected,
          attempt,
          job,
          question: string(this.input(a, job), 'text'),
          prompt: instructions + '\n\n' + context,
        }
      })
    if (purchasing) {
      if (!this.enterprise) throw Failure.unavailable()
      await this.enterprise.purchaseExecute(a, job, attempt)
      return recorded
    }
    let comments = ''
    if (collaborative(selected)) {
      try {
        comments = await this.collaboration().review(a, selected, execution, job, question, stage, inventory)
      } catch (error) {
        if (error instanceof Failure && error.code === 'REVIEW_BLOCKED')
          db.transaction(() => {
            const row = this.execution(tenant, execution)
            if (row.state === 'running') events.transition(row, attempt, 'rejected')
          })
        throw error
      }
    }
    if (stage) return comments
    const recheck = () => {
      const row = this.execution(tenant, execution)
      if (row.state !== 'running' || attempt !== row.attempt_id) throw conflict()
      access.require(a, 'models.use')
      this.question(a, row)
    }
    const stream =
      !planning && !intake && selected.config.delivery === 'stream'
        ? (part: string) => events.snapshot(a, this.execution(tenant, execution), part, 'partial')
        : null
    return this.models.generate(
      a,
      'job-' + attempt,
      'chat',
      { ...selected.model, jobId: job },
      prompt + comments,
      recheck,
      stream,
      a,
    )
  }
  complete(tenant: string, execution: string, answer: string) {
    const row = this.execution(tenant, execution),
      a = this.sender(row)
    this.question(a, row)
    if (row.state !== 'running') throw conflict()
    const step = this.purchases.dispatch(row)
    if (step) {
      if (answer !== recorded) throw Failure.forbidden()
      return this.purchases.settle(row, step)
    }
    if (this.preflight(row)) {
      if (answer !== savedReview) throw Failure.forbidden()
      const job = row.job_id,
        tool = row.tool == null ? null : row.tool
      changed(
        this.#jobsStore.jobChangeStep({
          callId: null,
          operationId: null,
          state: 'saved',
          tenantId: tenant,
          jobId: job,
          stepId: 'review',
          revision: 1,
          previousCallId: null,
        }),
      )
      if (purchase(row)) return this.purchases.planComplete(row)
      this.waitFor(tenant, job, tool, Date.now())
      this.events.transition(row, row.attempt_id, tool ? 'waiting' : 'needs_input')
      return
    }
    const receipt = found(this.models.delivery({ tenantId: tenant, origin: 'job-' + row.attempt_id }))
    if (
      receipt.state !== 'done' ||
      answer !== this.access.content(a, 'generation', requiredColumn(receipt.response_id)).answer
    )
      throw Failure.forbidden()
    if (row.channel === 'intake')
      return this.report(a, row).complete(answer, (next) => {
        this.runtime.enqueue(a, this.selection(a, row), next, next)
      })
    if (purchase(row) && !this.purchases.current(row)) {
      changed(
        this.#jobsStore.jobReceipt({
          tenantId: tenant,
          attemptId: row.attempt_id,
          answerDigest: hash(answer),
          receivedMs: Date.now(),
        }),
      )
      return this.purchases.planComplete(row)
    }
    this.events.finish(a, row, answer, string(this.selection(a, row).config, 'delivery'))
  }
  failed(tenant: string, execution: string, retryable: boolean) {
    const row = this.execution(tenant, execution)
    if (!['queued', 'running'].includes(row.state)) return
    const step = this.purchases.dispatch(row)
    if (step) return this.purchases.settle(row, step)
    const attempt = row.attempt_id,
      sent = this.models.delivery({ tenantId: tenant, origin: 'job-' + attempt })
    const unknown = sent && ['sent', 'unknown'].includes(sent.state)
    this.events.transition(row, attempt, unknown ? 'unknown' : 'failed', retryable && !sent)
  }
}
