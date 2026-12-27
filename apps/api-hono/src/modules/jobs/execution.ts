import { savedReview } from '../collaboration/public.ts'
import { plain } from '../content/public.ts'
import {
  Failure,
  changed,
  conflict,
  found,
  hash,
  ids,
  space,
  string,
  type Db03Actor,
  type Row,
} from '../core/public.ts'
import { future } from './events.ts'
import { purchase, recorded } from './purchase.ts'
import { collaborative, JobRecords } from './records.ts'
import { IntakeReport } from './intake.ts'

type Evidence = (actor: Db03Actor, job: string) => void

export class JobExecution extends JobRecords {
  private checkManifest?: Evidence
  private checkStaff?: Evidence
  manifest(check: Evidence) {
    this.checkManifest = check
  }
  staffEvidence(check: Evidence) {
    this.checkStaff = check
  }
  override requireJob(a: Db03Actor, job: string, receiptOnly = false) {
    const row = super.requireJob(a, job, receiptOnly)
    if (row.text('channel') === 'intake') {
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
  protected report(a: Db03Actor, row: Row) {
    return new IntakeReport(this.db, this.access, this.files, this.events, a, row)
  }

  protected receipt(a: Db03Actor, row: Row) {
    const step = found(
      this.db.one('job.stepInfo', a.tenant, row.text('job_id'), purchase(row) ? 'ship' : 'tool'),
    )
    if (!this.enterprise || step.text('state') !== 'succeeded') throw conflict()
    return this.enterprise.receiptText(a, step.text('call_id'))
  }
  private execution(tenant: string, execution: string) {
    return found(this.db.one('job.byExecution', tenant, execution))
  }
  prompt(tenant: string, execution: string) {
    const row = this.execution(tenant, execution)
    return this.question(this.sender(row), row)
  }
  historyPrompt(tenant: string, execution: string, prior: string) {
    const current = this.execution(tenant, execution),
      row = this.execution(tenant, prior)
    if (
      current.text('session_id') !== row.text('session_id') ||
      current.text('channel') !== row.text('channel') ||
      current.number('round') <= row.number('round') ||
      row.text('state') !== 'succeeded'
    )
      throw Failure.forbidden()
    const actor = this.sender(current)
    this.requireJob(actor, current.text('job_id'))
    return this.question(actor, row)
  }
  private question(a: Db03Actor, row: Row) {
    const job = row.text('job_id')
    this.requireJob(a, job)
    if (row.text('channel') === 'staff') {
      if (!this.checkStaff) throw Failure.forbidden()
      this.checkStaff(a, job)
    }
    if (future(row) || !['queued', 'running', 'succeeded'].includes(row.text('state'))) throw conflict()
    const input = this.input(a, job)
    if (row.text('channel') === 'intake') return this.report(a, row).prompt(string(input, 'text'))
    let text = string(input, 'text') + this.files.context(a, job)
    for (const citation of 'citationIds' in input ? ids(input, 'citationIds', 12) : []) {
      if (!this.knowledge) throw Failure.forbidden()
      const hit = this.knowledge.citation(a, citation)
      text += '\n\n' + string(hit, 'title') + '\n' + plain(string(hit, 'text'), 4096)
    }
    if (purchase(row)) {
      const step = this.purchases.current(row)
      if (!step) return text + '\n\n请核对采购、预留、发货的办理顺序。此轮只做计划。'
      if (this.purchases.dispatch(row)) return text + '\n\n核对当前办理步骤 ' + step.text('step_id')
    }
    if (row.fields.tool != null && !this.preflight(row)) text += '\n\n' + this.receipt(a, row)
    return text
  }
  protected waitFor(t: string, job: string, tool: string | null, now: number) {
    const step = tool ? 'tool' : 'input',
      state = tool ? 'waiting' : 'needs_input'
    changed(this.db.update('job.step', t, job, step, step, state))
    changed(this.db.update('job.wait', t, job, step, now, state))
  }
  async refresh(tenant: string, execution: string) {
    const a = this.db.transaction(() => this.sender(this.execution(tenant, execution)))
    await this.access.refreshPrincipal(a)
  }
  recheck(tenant: string, execution: string) {
    const row = this.execution(tenant, execution),
      a = this.sender(row)
    this.requireJob(a, row.text('job_id'))
    this.access.require(a, 'models.use')
  }
  async generate(tenant: string, execution: string, context: string) {
    const { db, access, agents, events } = this
    const { a, selected, attempt, job, question, prompt, stage, inventory, purchasing, planning, intake } =
      db.transaction(() => {
        const row = this.execution(tenant, execution),
          a = this.sender(row)
        access.require(a, 'models.use')
        if (row.text('state') !== 'queued') throw conflict()
        const turn = this.question(a, row)
        if (context !== turn && !context.endsWith('用户\n' + turn)) throw Failure.forbidden()
        const selected = this.selection(a, row)
        const instructions = agents.instructions(a, space(selected.executor), selected.config)
        const attempt = row.text('attempt_id'),
          job = row.text('job_id')
        changed(db.update('job.node', tenant, attempt, execution, hash(context), Date.now()))
        events.transition(row, attempt, 'running')
        const stage = this.preflight(row)
        return {
          stage,
          inventory:
            !stage && row.fields.tool === 'stock_lookup' && collaborative(selected)
              ? this.receipt(a, row)
              : null,
          purchasing: !!this.purchases.dispatch(row),
          intake: row.text('channel') === 'intake',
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
        comments = await agents
          .collaboration()
          .review(a, selected, execution, job, question, stage, inventory)
      } catch (error) {
        if (error instanceof Failure && error.code === 'REVIEW_BLOCKED')
          db.transaction(() => {
            const row = this.execution(tenant, execution)
            if (row.text('state') === 'running') events.transition(row, attempt, 'rejected')
          })
        throw error
      }
    }
    if (stage) return comments
    const recheck = () => {
      const row = this.execution(tenant, execution)
      if (row.text('state') !== 'running' || attempt !== row.text('attempt_id')) throw conflict()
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
    if (row.text('state') !== 'running') throw conflict()
    const step = this.purchases.dispatch(row)
    if (step) {
      if (answer !== recorded) throw Failure.forbidden()
      return this.purchases.settle(row, step)
    }
    if (this.preflight(row)) {
      if (answer !== savedReview) throw Failure.forbidden()
      const job = row.text('job_id'),
        tool = row.fields.tool == null ? null : row.text('tool')
      changed(this.db.update('job.changeStep', null, null, 'saved', tenant, job, 'review', 1, null))
      if (purchase(row)) return this.purchases.planComplete(row)
      this.waitFor(tenant, job, tool, Date.now())
      this.events.transition(row, row.text('attempt_id'), tool ? 'waiting' : 'needs_input')
      return
    }
    const receipt = found(this.db.one('model.delivery', tenant, 'job-' + row.text('attempt_id')))
    if (
      receipt.text('state') !== 'done' ||
      answer !== this.access.content(a, 'generation', receipt.text('response_id')).answer
    )
      throw Failure.forbidden()
    if (row.text('channel') === 'intake')
      return this.report(a, row).complete(answer, (next) => {
        this.runtime.enqueue(a, this.selection(a, row), next, next)
      })
    if (purchase(row) && !this.purchases.current(row)) {
      changed(this.db.update('job.receipt', tenant, row.text('attempt_id'), hash(answer), Date.now()))
      return this.purchases.planComplete(row)
    }
    this.events.finish(a, row, answer, string(this.selection(a, row).config, 'delivery'))
  }
  failed(tenant: string, execution: string, retryable: boolean) {
    const row = this.execution(tenant, execution)
    if (!['queued', 'running'].includes(row.text('state'))) return
    const step = this.purchases.dispatch(row)
    if (step) return this.purchases.settle(row, step)
    const attempt = row.text('attempt_id'),
      sent = this.db.one('model.delivery', tenant, 'job-' + attempt)
    const unknown = sent && ['sent', 'unknown'].includes(sent.text('state'))
    this.events.transition(row, attempt, unknown ? 'unknown' : 'failed', retryable && !sent)
  }
}
