import { Database, Failure, changed, conflict, found, type Json, type Row } from '../core/public.ts'
import { terminal, type JobEvents } from './events.ts'

export const purchaseTool = 'purchase_fulfillment'
export const recorded = '办理结果已记录，请核对原业务单。'
export const purchase = (row: Row) => row.fields.tool === purchaseTool

export class PurchaseSteps {
  private readonly db: Database
  private readonly events: JobEvents
  constructor(db: Database, events: JobEvents) {
    this.db = db
    this.events = events
  }
  current(row: Row) {
    return purchase(row) ? this.db.one('job.purchase', row.text('tenant_id'), row.text('job_id')) : null
  }
  dispatch(row: Row) {
    const step = this.current(row)
    return step && !this.db.one('job.stepInfo', row.text('tenant_id'), row.text('job_id'), 'report')
      ? step
      : null
  }
  project(row: Row, result: Json) {
    const step = purchase(row)
      ? this.current(row)
      : this.db.one('job.stepInfo', row.text('tenant_id'), row.text('job_id'), 'tool')
    if (!step) return
    if (purchase(row)) result.purchaseStep = step.text('step_id')
    if (step.fields.call_id != null) result.callId = step.text('call_id')
    if (step.fields.operation_id != null) result.operationId = step.text('operation_id')
  }
  private waitFor(row: Row, step: string, retry = false) {
    const { db, events } = this,
      t = row.text('tenant_id'),
      job = row.text('job_id'),
      prior = row.text('attempt_id')
    const previous = found(db.one('job.execution', t, job, prior))
    if (!retry) changed(db.update('job.attemptState', 'succeeded', 0, t, job, prior))
    const next = Database.id()
    changed(db.update('job.attempt', t, job, next, previous.number('attempt_no') + 1, next, 'waiting'))
    // Retain the same operation and call. Only the confirmation has a new wait.
    const wait = retry ? next : step
    changed(db.update('job.step', t, job, wait, retry ? 'reconfirm' : purchaseTool, 'waiting'))
    changed(db.update('job.wait', t, job, wait, Date.now(), 'waiting'))
    events.transition(row, next, 'waiting')
  }
  planComplete(row: Row) {
    this.waitFor(row, 'purchase')
  }
  retry(row: Row, step: Row) {
    if (step.text('state') !== 'not_delivered' || step.fields.operation_id == null) throw conflict()
    const call = step.text('call_id')
    changed(
      this.db.update(
        'job.changeStep',
        call,
        step.text('operation_id'),
        'renew',
        row.text('tenant_id'),
        row.text('job_id'),
        step.text('step_id'),
        step.number('revision'),
        call,
      ),
    )
    this.waitFor(row, step.text('step_id'), true)
    return call
  }
  result(row: Row, call: string, status: string, operation: string | null, enqueue: () => void) {
    const { db, events } = this,
      t = row.text('tenant_id'),
      job = row.text('job_id'),
      attempt = row.text('attempt_id')
    const step = found(this.current(row)),
      prior = step.text('state'),
      previous = step.fields.operation_id,
      state = row.text('state')
    if (step.fields.call_id != null && step.fields.call_id !== call) throw conflict()
    if (previous != null && previous !== operation) throw conflict()
    if (prior === status && previous === operation) return
    if (terminal.has(prior) || prior === 'not_delivered' || terminal.has(state)) throw conflict()
    changed(
      db.update(
        'job.changeStep',
        call,
        operation,
        status,
        t,
        job,
        step.text('step_id'),
        step.number('revision'),
        call,
      ),
    )
    switch (status) {
      case 'confirmation':
        if (state !== 'waiting' || !['waiting', 'renew'].includes(prior)) throw conflict()
        if (prior !== 'renew') events.transition(row, attempt, 'confirm')
        return
      case 'ready':
        if (!['waiting', 'confirm'].includes(state) || prior !== 'confirmation') throw conflict()
        changed(db.update('job.endWait', Date.now(), t, job))
        enqueue()
        events.transition(row, attempt, 'queued')
        return
      case 'rejected':
      case 'cancelled':
        if (!['waiting', 'confirm'].includes(state)) throw conflict()
        changed(db.update('job.endWait', Date.now(), t, job))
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
  settle(row: Row, step: Row) {
    const attempt = row.text('attempt_id'),
      state = step.text('state')
    if (state === 'succeeded') {
      switch (step.text('step_id')) {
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
