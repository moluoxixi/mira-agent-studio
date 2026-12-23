import type { ApprovalReceipt } from '@mira/contracts/jobs'
import type { Member } from '@mira/contracts/identity'
import type { Action, Space } from '@mira/domain/types'
import { allow, AppError, check, fingerprint } from '@mira/runner/guards'
import { jobSourcesCurrent } from '../knowledge/public.ts'
import { eligibleForTool } from '../operations/public.ts'
import { approvalRequestId, mayProcess, qualified, subject } from './approvals.ts'
import { type JobRepository, type StoredJob, stamp } from './repository.ts'

// Keep the smallest replay record in the same durable job write as the decision.
// No command body, raw command ID, tool arguments or attachment text is retained.
type Decision = {
  request: string
  reviewer: string
  stepId?: string
  operation?: { service: string; cap: string }
  receipt: ApprovalReceipt
}
export type ApprovalLedger = {
  legacyReview?: string
  approvalCommands?: Record<string, Decision>
}

class ApprovalConflict extends AppError {
  code: 'RECONFIRM_REQUIRED' | 'SUBMISSION_CONFLICT'
  constructor(code: ApprovalConflict['code']) {
    super(
      code === 'RECONFIRM_REQUIRED'
        ? '审批申请已更新或已处理，请刷新后重新核对'
        : '该命令号已对应其他决定，请核对原申请',
      409,
    )
    this.code = code
  }
}

function identifier(value: unknown) {
  check(typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,96}$/.test(value), '审批标识无效')
  return value
}

function canReadReceipt(team: Space, me: Member, item: StoredJob, prior: Decision) {
  if (
    me.id === item.owner ||
    me.id === item.assignment?.by ||
    stamp(me) !== prior.reviewer ||
    !eligibleForTool(team, me, prior.operation)
  )
    return false
  if (!prior.stepId || !prior.operation) return jobSourcesCurrent(team, item, me.id)
  // A business approver may have permission to review, never to execute.
  // Evaluate only the original step as a review. All other steps and current
  // source permissions stay intact. This projection never leaves the check.
  const progress = item.progress
  const original = progress?.steps.find((s) => s.id === prior.stepId)
  if (
    !progress ||
    !original ||
    original.service !== prior.operation.service ||
    original.tool !== prior.operation.cap
  )
    return false
  const steps = progress.steps.map((step) =>
    step === original ? { ...step, status: 'review' as const } : step,
  )
  return jobSourcesCurrent(team, { ...item, progress: { ...progress, steps } }, me.id)
}

export function reviewCommand(repo: JobRepository, team: Space, me: Member, item: StoredJob, x: Action) {
  const versioned = ['approvalRequestId', 'expectedRevision', 'commandId'].some((k) => Object.hasOwn(x, k))
  const id = versioned && identifier(x.approvalRequestId)
  const key = versioned && fingerprint([team.id, me.id, identifier(x.commandId)])
  const request = fingerprint([item.id, id, x.expectedRevision, x.op, x.proof, x.reason])
  if (versioned) {
    check(Number.isSafeInteger(x.expectedRevision) && x.expectedRevision > 0, '审批修订无效')
    check(x.proof === undefined || typeof x.proof === 'string', '审批凭证无效')
    check(x.reason === undefined || typeof x.reason === 'string', '审批意见无效')
  }
  const prior = key && item.approvalCommands?.[key]
  if (prior) {
    // The job may now be waiting on a *different* tool. Revalidate access to
    // the original decision, not the tool currently awaiting approval.
    allow(canReadReceipt(team, me, item, prior), '无权读取原审批决定')
  } else {
    if (versioned && item.status !== 'approval') throw new ApprovalConflict('RECONFIRM_REQUIRED')
    check(item.status === 'approval', '该审批已处理', 409)
    if (
      versioned &&
      item.assignedReviewer === me.id &&
      item.deadline &&
      item.deadline <= Date.now() &&
      qualified(team, me, item)
    )
      throw new ApprovalConflict('RECONFIRM_REQUIRED')
    allow(mayProcess(team, me, item), '请由当前指定且具备相应权限的另一位审批人处理')
  }
  check(
    Object.keys(x).every(
      (k) =>
        [
          'op',
          'team',
          'id',
          'proof',
          'reason',
          'approvalRequestId',
          'expectedRevision',
          'commandId',
        ].includes(k) ||
        // Pre-upgrade task dialogs included an unused schedule field on every action.
        (!versioned && k === 'due'),
    ),
    '审批不可更改操作内容，请驳回后重新申请',
    409,
  )
  if (prior) {
    if (prior.request !== request) throw new ApprovalConflict('SUBMISSION_CONFLICT')
    return { replay: prior.receipt }
  }
  const current = approvalRequestId(item)
  if (!key) {
    if (item.legacyReview !== current) throw new ApprovalConflict('RECONFIRM_REQUIRED')
    return {}
  }
  if (id !== current || x.expectedRevision !== item.updated) throw new ApprovalConflict('RECONFIRM_REQUIRED')
  // Existing installations store requests in jobs.body. Enforce the same
  // actor/team key across jobs while holding the single writer transaction.
  const used = repo.store.db
    .prepare(
      'SELECT 1 FROM jobs WHERE team=? AND id<>? AND instr(body,?) AND json_type(body, ?) IS NOT NULL LIMIT 1',
    )
    .get(team.id, item.id, key, '$.approvalCommands."' + key + '"')
  if (used) throw new ApprovalConflict('SUBMISSION_CONFLICT')
  const op = subject(item)
  const stepId = item.progress?.steps.find((s) => s.status === 'review')?.id
  const commit = () => {
    const receipt: ApprovalReceipt = {
      ok: true,
      decision: x.op === 'approve' ? 'approved' : 'rejected',
      approvalRequestId: current,
      attempt: item.attempt,
    }
    ;(item.approvalCommands ??= {})[key] = {
      request,
      reviewer: stamp(me),
      stepId,
      operation: op && { service: op.service, cap: op.cap },
      receipt,
    }
    return receipt
  }
  return { commit }
}
