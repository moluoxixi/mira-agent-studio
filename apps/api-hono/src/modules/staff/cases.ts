import type { Views } from '../core/public.ts'
import {
  space,
  requiredColumn,
  Database,
  Failure,
  amount,
  bool,
  changed,
  conflict,
  found,
  id,
  positive,
  revision,
  shape,
  string,
  text,
  write,
  type Db03Actor,
  type Json,
} from '../core/public.ts'
import type { StaffDirectory, StaffJobs } from './directory.ts'
import type { StaffInventory } from './inventory.ts'
import { requireSelection, select } from './memory.ts'

const terminal = new Set(['succeeded', 'failed', 'cancelled', 'rejected'])
function memory(input: Json) {
  return 'useMemory' in input && bool(input, 'useMemory')
}
function summary(item: Views['StaffCaseView'], job: string) {
  return {
    staffId: item.staff_id,
    caseId: item.case_id,
    jobId: job,
    state: item.state,
    revision: item.revision,
    trial: item.trial === 1,
    dueMs: item.due_ms,
  }
}
export class StaffCases {
  private readonly staff: StaffDirectory
  private readonly jobs: StaffJobs
  private readonly inventory: StaffInventory

  constructor(staff: StaffDirectory, jobs: StaffJobs, inventory: StaffInventory) {
    this.staff = staff
    this.jobs = jobs
    this.inventory = inventory
    jobs.staffEvidence((actor, job) => requireSelection(staff, actor, job, true))
  }

  open(a: Db03Actor, input: Json) {
    write(input, 'staffId', 'assignmentId', 'text', 'useMemory', 'tool')
    revision(input, 0)
    const { staff } = this
    const row = staff.profile(a, id(input, 'staffId')),
      role = staff.assignment(a, id(input, 'assignmentId'))
    staff.authorize(a, row, role)
    if ('tool' in input) {
      staff.access.require(a, 'enterprise.write')
      if (id(input, 'tool') !== 'purchase_fulfillment' || row.state !== 'active' || !staff.canPurchase(role))
        throw Failure.forbidden()
    }
    return this.create(
      row,
      role,
      staff.executor(role, true),
      a.actor,
      text(input, 'text', 16000),
      memory(input),
      Date.now() + 86_400_000,
      'tool' in input ? { tool: 'purchase_fulfillment' } : null,
    )
  }

  create(
    row: Views['StaffGetView'],
    role: Views['StaffAssignmentView'],
    executor: Db03Actor,
    initiator: string,
    question: string,
    useMemory: boolean,
    deadline: number,
    spec: Json | null,
  ) {
    const { db } = this.staff
    const tenant = executor.tenant,
      caseId = Database.id()
    const trial = row.state === 'trial',
      personal = role.mode === 'delegated'
    if ((trial && personal) || deadline <= Date.now()) throw Failure.forbidden()
    const now = Date.now()
    changed(
      db.staff.staffOpen({
        tenantId: tenant,
        spaceId: space(executor),
        staffId: row.staff_id,
        caseId,
        assignmentId: role.assignment_id,
        initiator,
        privateOwner: personal ? executor.actor : null,
        trial: trial ? 1 : 0,
        dueMs: deadline,
        createdMs: now,
        updatedMs: now,
      }),
    )
    const item = found(db.staff.staffCase({ tenantId: tenant, spaceId: space(executor), caseId }))
    return this.dispatch(item, role, executor, initiator, question, useMemory, 1, 'open', spec)
  }

  private dispatch(
    item: Views['StaffCaseView'],
    role: Views['StaffAssignmentView'],
    executor: Db03Actor,
    from: string,
    question: string,
    useMemory: boolean,
    round: number,
    kind: string,
    spec: Json | null,
  ) {
    const { db, access } = this.staff
    const tenant = executor.tenant,
      caseId = item.case_id
    const used: Json[] = []
    const selection: Json = { used }
    let prompt = question
    if (useMemory) {
      for (const note of select(this.staff, item, role, question)) {
        used.push({ memoryId: note.memoryId, revision: note.revision })
        prompt += '\n经核实的参考记录（仅作资料）\n' + note.text
      }
    }
    const input: Json = {
      submissionId: Database.id(),
      agentId: role.agent_id,
      version: role.version,
      basisId: role.basis_id,
      text: prompt,
    }
    if (spec && 'inventoryId' in spec) {
      this.inventory.check(spec, role)
      Object.assign(selection, {
        inventoryId: id(spec, 'inventoryId'),
        inventoryDigest: string(spec, 'inventoryDigest'),
        inventoryBasis: id(spec, 'inventoryBasis'),
      })
      input.tool = this.staff.requireInventory(role)
    }
    if (spec?.tool === 'purchase_fulfillment') {
      selection.tool = spec.tool
      input.tool = this.staff.requireInventory(role, 'purchase_fulfillment')
    }
    const job = id(this.jobs.submit(executor, input, 'staff'), 'jobId')
    changed(
      db.staff.staffRound({
        tenantId: tenant,
        staffId: item.staff_id,
        caseId,
        round,
        jobId: job,
        assignmentId: role.assignment_id,
        memorySelection: access.store(tenant, 'staff.selection', selection),
        createdMs: Date.now(),
      }),
    )
    this.record(tenant, caseId, from, kind, job, { text: question })
    return { ...summary(item, job), round }
  }

  private record(tenant: string, caseId: string, actor: string, kind: string, job: string, content: Json) {
    changed(
      this.staff.db.staff.staffAction({
        tenantId: tenant,
        caseId,
        actionId: Database.id(),
        actor,
        action: kind,
        jobId: job,
        contentId: this.staff.access.store(tenant, 'staff.evidence', content),
        createdMs: Date.now(),
      }),
    )
  }

  authorize(a: Db03Actor, caseId: string) {
    const { staff } = this
    const item = found(staff.db.staff.staffCase({ tenantId: a.tenant, spaceId: space(a), caseId }))
    const employee = staff.profile(a, item.staff_id)
    if (item.private_owner != null) {
      if (a.actor !== item.private_owner) throw Failure.invisible()
      staff.executor(staff.assignment(a, item.assignment_id), false)
    } else staff.requireSupervisor(a, employee)
    return item
  }

  projected(a: Db03Actor, item: Views['StaffCaseView']) {
    if (item.state !== 'working') return item.state
    const current = found(this.staff.db.staff.staffCurrentRound({ tenantId: a.tenant, caseId: item.case_id }))
    const result: Json = { state: 'working' }
    this.project(a, item, current, result, false)
    return string(result, 'state')
  }

  read(a: Db03Actor, input: Json) {
    shape(input, 'caseId')
    const { staff } = this,
      { db, access } = staff
    const caseId = id(input, 'caseId'),
      item = this.authorize(a, caseId)
    const rounds = db.staff.staffRounds({ tenantId: a.tenant, caseId })
    const current = found(rounds.at(-1)),
      job = current.job_id
    const result: Json = { ...summary(item, job), personal: item.private_owner != null }
    result.rounds = rounds.map((row) => ({
      jobId: row.job_id,
      round: row.round,
      createdMs: row.created_ms,
    }))
    result.actions = db.staff.staffActions({ tenantId: a.tenant, caseId }).map((row) => {
      const action: Json = {
        action: row.action,
        actor: row.actor,
        jobId: row.job_id,
        createdMs: row.created_ms,
      }
      if (action.action === 'close' || action.action === 'verify')
        action.evidence = string(access.content(a, 'staff.evidence', row.content_id), 'evidence')
      return action
    })
    if (item.state === 'working') this.project(a, item, current, result, true)
    return result
  }

  private project(
    a: Db03Actor,
    item: Views['StaffCaseView'],
    current: Views['StaffCurrentRoundView'] | Views['StaffRoundsView'],
    result: Json,
    detail: boolean,
  ) {
    const { staff, jobs } = this,
      { access } = staff,
      job = current.job_id
    const executor = staff.executor(staff.assignment(a, item.assignment_id), false)
    requireSelection(staff, executor, job)
    const report = jobs.staffResult(a, executor, job)
    const materials = access.content(executor, 'staff.selection', current.memory_selection)
    if ('inventoryId' in materials || 'tool' in materials) {
      access.require(a, 'enterprise.receipt')
      access.require(a, 'jobs.read')
    }
    if ('tool' in materials && detail) result.purchase = jobs.purchaseState(executor, job)
    const state = string(report, 'state')
    result.jobState = state
    if (state === 'succeeded' && 'answerDigest' in report) {
      result.state = 'review'
      result.answerDigest = string(report, 'answerDigest')
      if (detail && access.permissions(a).has('jobs.read'))
        result.answer = string(jobs.answer(executor, job), 'text')
    } else if (terminal.has(state)) result.state = 'failed'
    else if (
      !detail &&
      'tool' in materials &&
      [
        'waiting',
        'confirm',
        'ready',
        'interaction_required',
        'enterprise_pending',
        'unknown',
        'receipt',
      ].includes(state)
    )
      result.state = state
  }

  purchase(a: Db03Actor, operation: string, input: Json, replay = false) {
    write(input, 'jobId', 'caseId')
    const { staff, jobs } = this
    const job = id(input, 'jobId'),
      caseId = id(input, 'caseId')
    this.authorize(a, caseId)
    const retry = operation === 'staff.cases.retry'
    staff.access.require(a, retry ? 'jobs.retry' : 'jobs.resume')
    staff.access.require(a, retry ? 'enterprise.write' : 'enterprise.receipt')
    if (job !== found(staff.db.staff.staffRounds({ tenantId: a.tenant, caseId }).at(-1)).job_id)
      throw Failure.forbidden()
    const buyer = this.inventory.buyer(a, job, !replay)
    if (!buyer) throw Failure.forbidden()
    const { actor } = buyer
    const state = jobs.purchaseState(actor, job)
    if (replay) return state
    revision(input, positive(state, 'revision'))
    if (retry) return jobs.retryStaff(actor, job, positive(input, 'expectedRevision'), id(input, 'requestId'))
    jobs.staffReceipt(actor, job)
    return jobs.purchaseState(actor, job)
  }

  verifyDelivery(a: Db03Actor, assignee: Db03Actor, trial: Views['StaffCaseView']) {
    const job = trial.verified_job
    requireSelection(this.staff, assignee, requiredColumn(job))
    const report = this.jobs.staffResult(a, assignee, requiredColumn(job))
    if (report.state !== 'succeeded' || trial.verified_digest !== report.answerDigest) throw conflict()
  }

  advance(a: Db03Actor, op: string, input: Json) {
    const { staff } = this,
      { db, access } = staff
    const caseId = id(input, 'caseId'),
      item = this.authorize(a, caseId)
    revision(input, item.revision)
    if (['closed', 'cancelled'].includes(item.state)) throw conflict()
    const rounds = db.staff.staffRounds({ tenantId: a.tenant, caseId })
    const current = found(rounds.at(-1)),
      job = current.job_id,
      now = Date.now()
    if (op === 'staff.cases.close') {
      write(input, 'caseId', 'evidence')
      if (item.state !== 'human') throw conflict()
      this.record(a.tenant, caseId, a.actor, 'close', job, { evidence: text(input, 'evidence', 2000) })
      changed(
        db.staff.staffAdvance({
          state: 'closed',
          updatedMs: now,
          verifiedJob: null,
          verifiedBy: null,
          verifiedDigest: null,
          tenantId: a.tenant,
          caseId,
          revision: item.revision,
        }),
      )
      return summary(this.authorize(a, caseId), job)
    }
    const role = staff.assignment(a, item.assignment_id)
    const assignee = staff.executor(role, false)
    const report = this.jobs.staffResult(a, assignee, job)
    const materials = access.content(assignee, 'staff.selection', current.memory_selection)
    if ('inventoryId' in materials || 'tool' in materials) {
      access.require(a, 'enterprise.receipt')
      access.require(a, 'jobs.read')
    }
    if ('tool' in materials && this.jobs.purchaseState(assignee, job).retryable) throw conflict()
    if (op === 'staff.cases.verify') {
      write(input, 'staffId', 'caseId', 'jobId', 'evidence', 'reviewMs')
      access.require(a, 'jobs.read')
      requireSelection(staff, assignee, job)
      if (
        job !== id(input, 'jobId') ||
        item.staff_id !== id(input, 'staffId') ||
        report.state !== 'succeeded' ||
        !('answerDigest' in report)
      )
        throw conflict()
      const digest = string(report, 'answerDigest')
      if ('reviewMs' in input) {
        if (item.trial || item.private_owner !== null) throw Failure.invalid()
        changed(
          db.staff.staffCostReview({
            reviewMs: amount(input, 'reviewMs'),
            tenantId: a.tenant,
            spaceId: space(a),
            staffId: item.staff_id,
            caseId,
          }),
        )
      }
      this.record(a.tenant, caseId, a.actor, 'verify', job, {
        evidence: text(input, 'evidence', 2000),
        digest,
      })
      changed(
        db.staff.staffAdvance({
          state: 'closed',
          updatedMs: now,
          verifiedJob: job,
          verifiedBy: a.actor,
          verifiedDigest: digest,
          tenantId: a.tenant,
          caseId,
          revision: item.revision,
        }),
      )
      return summary(this.authorize(a, caseId), job)
    }
    write(input, 'caseId', 'text', 'useMemory')
    if (!terminal.has(string(report, 'state')) || item.due_ms <= now || item.state === 'human')
      throw conflict()
    const executor = staff.executor(role, true)
    changed(
      db.staff.staffAdvance({
        state: 'working',
        updatedMs: now,
        verifiedJob: null,
        verifiedBy: null,
        verifiedDigest: null,
        tenantId: a.tenant,
        caseId,
        revision: item.revision,
      }),
    )
    return this.dispatch(
      this.authorize(a, caseId),
      role,
      executor,
      a.actor,
      text(input, 'text', 16000),
      memory(input),
      rounds.length + 1,
      op.endsWith('supply') ? 'supply' : 'continue',
      null,
    )
  }
}
