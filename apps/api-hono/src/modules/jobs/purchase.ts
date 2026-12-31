import type { Views } from '../core/public.ts'
import { Database, Failure, changed, conflict, found, type Json } from '../core/public.ts'
import { terminal, type JobEvents } from './events.ts'
import { JobsStore } from './store.generated.ts'

export const purchaseTool = 'purchase_fulfillment'
export const recorded = '办理结果已记录，请核对原业务单。'
export const purchase = (row: Views['JobGetView']) => row.tool === purchaseTool

export class PurchaseSteps {
  readonly #jobsStore: JobsStore
  private readonly events: JobEvents
  constructor(db: Database, events: JobEvents) {
    this.#jobsStore = new JobsStore(db)
    this.events = events
  }
  current(row: Views['JobGetView']) {
    return purchase(row) ? this.#jobsStore.jobPurchase({ tenantId: row.tenant_id, jobId: row.job_id }) : null
  }
  dispatch(row: Views['JobGetView']) {
    const step = this.current(row)
    return step &&
      !this.#jobsStore.jobStepInfo({ tenantId: row.tenant_id, jobId: row.job_id, stepId: 'report' })
      ? step
      : null
  }
  project(row: Views['JobGetView'], result: Json) {
    const step = purchase(row)
      ? this.current(row)
      : this.#jobsStore.jobStepInfo({ tenantId: row.tenant_id, jobId: row.job_id, stepId: 'tool' })
    if (!step) return
    if (purchase(row)) result.purchaseStep = step.step_id
    if (step.call_id != null) result.callId = step.call_id
    if (step.operation_id != null) result.operationId = step.operation_id
  }
  private waitFor(row: Views['JobGetView'], step: string, retry = false) {
    const { events } = this,
      t = row.tenant_id,
      job = row.job_id,
      prior = row.attempt_id
    const previous = found(this.#jobsStore.jobExecution({ tenantId: t, jobId: job, attemptId: prior }))
    if (!retry)
      changed(
        this.#jobsStore.jobAttemptState({
          state: 'succeeded',
          retryable: 0,
          tenantId: t,
          jobId: job,
          attemptId: prior,
        }),
      )
    const next = Database.id()
    changed(
      this.#jobsStore.jobAttempt({
        tenantId: t,
        jobId: job,
        attemptId: next,
        attemptNo: previous.attempt_no + 1,
        executionId: next,
        state: 'waiting',
      }),
    )
    // Retain the same operation and call. Only the confirmation has a new wait.
    const wait = retry ? next : step
    changed(
      this.#jobsStore.jobStep({
        tenantId: t,
        jobId: job,
        stepId: wait,
        kind: retry ? 'reconfirm' : purchaseTool,
        state: 'waiting',
      }),
    )
    changed(
      this.#jobsStore.jobWait({
        tenantId: t,
        jobId: job,
        stepId: wait,
        enteredMs: Date.now(),
        reason: 'waiting',
      }),
    )
    events.transition(row, next, 'waiting')
  }
  planComplete(row: Views['JobGetView']) {
    this.waitFor(row, 'purchase')
  }
  retry(row: Views['JobGetView'], step: Views['JobStepInfoView']) {
    if (step.state !== 'not_delivered' || step.operation_id == null) throw conflict()
    const call = step.call_id
    changed(
      this.#jobsStore.jobChangeStep({
        callId: call,
        operationId: step.operation_id,
        state: 'renew',
        tenantId: row.tenant_id,
        jobId: row.job_id,
        stepId: step.step_id,
        revision: step.revision,
        previousCallId: call,
      }),
    )
    this.waitFor(row, step.step_id, true)
    return call
  }
  result(
    row: Views['JobGetView'],
    call: string,
    status: string,
    operation: string | null,
    enqueue: () => void,
  ) {
    const { events } = this,
      t = row.tenant_id,
      job = row.job_id,
      attempt = row.attempt_id
    const step = found(this.current(row)),
      prior = step.state,
      previous = step.operation_id,
      state = row.state
    if (step.call_id != null && step.call_id !== call) throw conflict()
    if (previous != null && previous !== operation) throw conflict()
    if (prior === status && previous === operation) return
    if (terminal.has(prior) || prior === 'not_delivered' || terminal.has(state)) throw conflict()
    changed(
      this.#jobsStore.jobChangeStep({
        callId: call,
        operationId: operation,
        state: status,
        tenantId: t,
        jobId: job,
        stepId: step.step_id,
        revision: step.revision,
        previousCallId: call,
      }),
    )
    switch (status) {
      case 'confirmation':
        if (state !== 'waiting' || !['waiting', 'renew'].includes(prior)) throw conflict()
        if (prior !== 'renew') events.transition(row, attempt, 'confirm')
        return
      case 'ready':
        if (!['waiting', 'confirm'].includes(state) || prior !== 'confirmation') throw conflict()
        changed(this.#jobsStore.jobEndWait({ closedMs: Date.now(), tenantId: t, jobId: job }))
        enqueue()
        events.transition(row, attempt, 'queued')
        return
      case 'rejected':
      case 'cancelled':
        if (!['waiting', 'confirm'].includes(state)) throw conflict()
        changed(this.#jobsStore.jobEndWait({ closedMs: Date.now(), tenantId: t, jobId: job }))
        events.transition(row, attempt, status)
        return
      case 'sending':
      case 'unknown':
      case 'not_delivered':
      case 'succeeded':
      case 'enterprise_pending':
      case 'failed':
        if (state === 'running') return
        if (!['unknown', 'enterprise_pending'].includes(state)) throw conflict()
        return this.settle(row, found(this.current(row)))
      default:
        throw Failure.invalid()
    }
  }
  settle(row: Views['JobGetView'], step: Views['JobStepInfoView']) {
    const attempt = row.attempt_id,
      state = step.state
    if (state === 'succeeded') {
      switch (step.step_id) {
        case 'purchase':
          return this.waitFor(row, 'reserve')
        case 'reserve':
          return this.waitFor(row, 'ship')
        case 'ship':
          this.events.transition(row, attempt, 'receipt')
          return
        default:
          throw conflict()
      }
    }
    if (state === 'not_delivered' || state === 'failed')
      this.events.transition(row, attempt, 'failed', state === 'not_delivered')
    else
      this.events.transition(row, attempt, state === 'enterprise_pending' ? 'enterprise_pending' : 'unknown')
  }
}
