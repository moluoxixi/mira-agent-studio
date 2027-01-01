// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  StaffGetView: { tenant_id: 'text', space_id: 'text', staff_id: 'text', principal_id: 'text', title: 'text', supervisor: 'text', supervisor_epoch: 'int', supervisor_membership: 'int', state: 'text', hired_case: 'text?', revision: 'int', created_ms: 'int', updated_ms: 'int' },
  StaffAssignmentView: { tenant_id: 'text', assignment_id: 'text', staff_id: 'text', space_id: 'text', mode: 'text', principal_id: 'text', identity_epoch: 'int', membership_epoch: 'int', supervisor: 'text', basis_id: 'text', agent_id: 'text', version: 'int', grant_rev: 'int', contract_hash: 'text', creator: 'text', revision: 'int', state: 'text', valid_from: 'int', expires_ms: 'int' },
  StaffCaseView: { tenant_id: 'text', space_id: 'text', staff_id: 'text', case_id: 'text', assignment_id: 'text', initiator: 'text', private_owner: 'text?', trial: 'int', state: 'text', revision: 'int', due_ms: 'int', created_ms: 'int', updated_ms: 'int', verified_job: 'text?', verified_by: 'text?', verified_digest: 'text?' },
  StaffRoundsView: { tenant_id: 'text', staff_id: 'text', case_id: 'text', round: 'int', job_id: 'text', assignment_id: 'text', memory_selection: 'text', created_ms: 'int' },
  StaffSelectedView: { staff_id: 'text', assignment_id: 'text', memory_selection: 'text', private_owner: 'text?', state: 'text', due_ms: 'int', case_id: 'text', trial: 'int' },
  StaffActionsView: { actor: 'text', action: 'text', job_id: 'text?', created_ms: 'int', content_id: 'text' },
  StaffMemoryView: { tenant_id: 'text', staff_id: 'text', memory_id: 'text', revision: 'int', private_owner: 'text?', actor: 'text', pinned: 'int', state: 'text', content_id: 'text', changed_ms: 'int' },
  StaffActiveSelectionsView: { case_id: 'text', revision: 'int', memory_selection: 'text' },
  StaffPlanView: { tenant_id: 'text', space_id: 'text', staff_id: 'text', plan_id: 'text', revision: 'int', assignment_id: 'text', author: 'text', recipient: 'text', kind: 'text', source: 'text', enabled: 'int', effective_ms: 'int', superseded_ms: 'int?', next_due: 'int?', last_slot: 'int?', last_decision: 'text?', body_id: 'text' },
  StaffSkippedView: { present: 'int' },
  StaffReceiptView: { tenant_id: 'text', staff_id: 'text', plan_id: 'text', plan_revision: 'int', source: 'text', event_ref: 'text', operation_key: 'text', input_digest: 'text', case_id: 'text', job_id: 'text', due_ms: 'int', created_ms: 'int' },
  StaffTransferPlansView: { plan_id: 'text', revision: 'int', enabled: 'int' },
  StaffInventoryJobView: { space_id: 'text?', state: 'text', assignment_id: 'text' },
  StaffInventoryDueView: { job_id: 'text' },
  RecoveryMemoryView: { object_id: 'text', content_id: 'text', purpose: 'text', digest: 'text', created_ms: 'int', bound: 'int', shared: 'int' },
  ModelPlanImpactView: { plans: 'int' },
  StaffPriorSkipView: { reason: 'text' },
  StaffSkipsView: { skippedCount: 'int', lastSkippedMs: 'int?' },
  StaffCurrentRoundView: { job_id: 'text', memory_selection: 'text' },
  StaffCostVersionsView: { tenant_id: 'text', space_id: 'text', staff_id: 'text', baseline_ver: 'int', sample_from: 'int', sample_to: 'int', sample_count: 'int', duration_ms: 'int', reviewer: 'text', reviewed_ms: 'int', proof_ref: 'text', created_ms: 'int' },
  StaffCostVersionView: { ver: 'int' },
  StaffCostMeasureView: { baseline_ver: 'int?', review_ms: 'int?', duration_ms: 'int?' },
  StaffCostMainView: { origin: 'text', uncertain: 'int' },
} as const

export class StaffStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  staffGet(q: Readonly<{ tenantId: string, spaceId: string, staffId: string }>) {
    return this.#db.readBound('staff.get', 'tenant text text', [q.tenantId, q.spaceId, q.staffId], views.StaffGetView)
  }
  staffList(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.listBound('staff.list', 'tenant text', [q.tenantId, q.spaceId], views.StaffGetView)
  }
  staffCreate(q: Readonly<{ tenantId: string, spaceId: string, staffId: string, principalId: string, title: string, supervisor: string, supervisorEpoch: number, supervisorMembership: number, createdMs: number, updatedMs: number }>) {
    return this.#db.writeBound('staff.create', 'tenant text text text text text int int int int', [q.tenantId, q.spaceId, q.staffId, q.principalId, q.title, q.supervisor, q.supervisorEpoch, q.supervisorMembership, q.createdMs, q.updatedMs])
  }
  staffState(q: Readonly<{ state: string, hiredCase: string | null, updatedMs: number, tenantId: string, staffId: string, revision: number }>) {
    return this.#db.writeBound('staff.state', 'text text? int tenant text int', [q.state, q.hiredCase, q.updatedMs, q.tenantId, q.staffId, q.revision])
  }
  staffTransfer(q: Readonly<{ supervisor: string, supervisorEpoch: number, supervisorMembership: number, updatedMs: number, tenantId: string, staffId: string, revision: number }>) {
    return this.#db.writeBound('staff.transfer', 'text int int int tenant text int', [q.supervisor, q.supervisorEpoch, q.supervisorMembership, q.updatedMs, q.tenantId, q.staffId, q.revision])
  }
  staffStop(q: Readonly<{ tenantId: string, staffId: string }>) {
    return this.#db.writeBound('staff.stop', 'tenant text', [q.tenantId, q.staffId])
  }
  staffPause(q: Readonly<{ tenantId: string, staffId: string }>) {
    return this.#db.writeBound('staff.pause', 'tenant text', [q.tenantId, q.staffId])
  }
  staffTakeover(q: Readonly<{ updatedMs: number, tenantId: string, staffId: string }>) {
    return this.#db.writeBound('staff.takeover', 'int tenant text', [q.updatedMs, q.tenantId, q.staffId])
  }
  staffExpireCases(q: Readonly<{ updatedMs: number, tenantId: string, expiresMs: number }>) {
    return this.#db.writeBound('staff.expireCases', 'int tenant int', [q.updatedMs, q.tenantId, q.expiresMs])
  }
  staffOverdueCases(q: Readonly<{ updatedMs: number, tenantId: string, dueMs: number }>) {
    return this.#db.writeBound('staff.overdueCases', 'int tenant int', [q.updatedMs, q.tenantId, q.dueMs])
  }
  staffAssign(q: Readonly<{ tenantId: string, assignmentId: string, staffId: string, spaceId: string, mode: string, principalId: string, identityEpoch: number, membershipEpoch: number, supervisor: string, basisId: string, agentId: string, version: number, grantRev: number, contractHash: string, creator: string, validFrom: number, expiresMs: number }>) {
    return this.#db.writeBound('staff.assign', 'tenant text text text text text int int text text text int int text text int int', [q.tenantId, q.assignmentId, q.staffId, q.spaceId, q.mode, q.principalId, q.identityEpoch, q.membershipEpoch, q.supervisor, q.basisId, q.agentId, q.version, q.grantRev, q.contractHash, q.creator, q.validFrom, q.expiresMs])
  }
  staffReplace(q: Readonly<{ tenantId: string, staffId: string, mode: string, principalId: string, agentId: string }>) {
    return this.#db.writeBound('staff.replace', 'tenant text text text text', [q.tenantId, q.staffId, q.mode, q.principalId, q.agentId])
  }
  staffAssignment(q: Readonly<{ tenantId: string, assignmentId: string, spaceId: string }>) {
    return this.#db.readBound('staff.assignment', 'tenant text text', [q.tenantId, q.assignmentId, q.spaceId], views.StaffAssignmentView)
  }
  staffAssignments(q: Readonly<{ tenantId: string, staffId: string, expiresMs: number }>) {
    return this.#db.listBound('staff.assignments', 'tenant text int', [q.tenantId, q.staffId, q.expiresMs], views.StaffAssignmentView)
  }
  staffOpen(q: Readonly<{ tenantId: string, spaceId: string, staffId: string, caseId: string, assignmentId: string, initiator: string, privateOwner: string | null, trial: number, dueMs: number, createdMs: number, updatedMs: number }>) {
    return this.#db.writeBound('staff.open', 'tenant text text text text text text? int int int int', [q.tenantId, q.spaceId, q.staffId, q.caseId, q.assignmentId, q.initiator, q.privateOwner, q.trial, q.dueMs, q.createdMs, q.updatedMs])
  }
  staffCase(q: Readonly<{ tenantId: string, spaceId: string, caseId: string }>) {
    return this.#db.readBound('staff.case', 'tenant text text', [q.tenantId, q.spaceId, q.caseId], views.StaffCaseView)
  }
  staffCases(q: Readonly<{ tenantId: string, staffId: string, privateOwner: string | null }>) {
    return this.#db.listBound('staff.cases', 'tenant text text?', [q.tenantId, q.staffId, q.privateOwner], views.StaffCaseView)
  }
  staffAdvance(q: Readonly<{ state: string, updatedMs: number, verifiedJob: string | null, verifiedBy: string | null, verifiedDigest: string | null, tenantId: string, caseId: string, revision: number }>) {
    return this.#db.writeBound('staff.advance', 'text int text? text? text? tenant text int', [q.state, q.updatedMs, q.verifiedJob, q.verifiedBy, q.verifiedDigest, q.tenantId, q.caseId, q.revision])
  }
  staffRound(q: Readonly<{ tenantId: string, staffId: string, caseId: string, round: number, jobId: string, assignmentId: string, memorySelection: string, createdMs: number }>) {
    return this.#db.writeBound('staff.round', 'tenant text text int text text text int', [q.tenantId, q.staffId, q.caseId, q.round, q.jobId, q.assignmentId, q.memorySelection, q.createdMs])
  }
  staffRounds(q: Readonly<{ tenantId: string, caseId: string }>) {
    return this.#db.listBound('staff.rounds', 'tenant text', [q.tenantId, q.caseId], views.StaffRoundsView)
  }
  staffSelected(q: Readonly<{ tenantId: string, jobId: string, spaceId: string }>) {
    return this.#db.readBound('staff.selected', 'tenant text text', [q.tenantId, q.jobId, q.spaceId], views.StaffSelectedView)
  }
  staffAction(q: Readonly<{ tenantId: string, caseId: string, actionId: string, actor: string, action: string, jobId: string | null, contentId: string, createdMs: number }>) {
    return this.#db.writeBound('staff.action', 'tenant text text text text text? text int', [q.tenantId, q.caseId, q.actionId, q.actor, q.action, q.jobId, q.contentId, q.createdMs])
  }
  staffActions(q: Readonly<{ tenantId: string, caseId: string }>) {
    return this.#db.listBound('staff.actions', 'tenant text', [q.tenantId, q.caseId], views.StaffActionsView)
  }
  staffMemory(q: Readonly<{ tenantId: string, staffId: string, memoryId: string }>) {
    return this.#db.readBound('staff.memory', 'tenant text text', [q.tenantId, q.staffId, q.memoryId], views.StaffMemoryView)
  }
  staffActiveSelections(q: Readonly<{ tenantId: string, staffId: string, privateOwner: string | null }>) {
    return this.#db.listBound('staff.activeSelections', 'tenant text text?', [q.tenantId, q.staffId, q.privateOwner], views.StaffActiveSelectionsView)
  }
  staffMemories(q: Readonly<{ tenantId: string, staffId: string, privateOwner: string | null }>) {
    return this.#db.listBound('staff.memories', 'tenant text text?', [q.tenantId, q.staffId, q.privateOwner], views.StaffMemoryView)
  }
  staffSaveMemory(q: Readonly<{ tenantId: string, staffId: string, memoryId: string, revision: number, privateOwner: string | null, actor: string, pinned: number, state: string, contentId: string, changedMs: number }>) {
    return this.#db.writeBound('staff.saveMemory', 'tenant text text int text? text int text text int', [q.tenantId, q.staffId, q.memoryId, q.revision, q.privateOwner, q.actor, q.pinned, q.state, q.contentId, q.changedMs])
  }
  staffArchiveMemory(q: Readonly<{ tenantId: string, staffId: string, memoryId: string, revision: number }>) {
    return this.#db.writeBound('staff.archiveMemory', 'tenant text text int', [q.tenantId, q.staffId, q.memoryId, q.revision])
  }
  staffPlan(q: Readonly<{ tenantId: string, spaceId: string, planId: string }>) {
    return this.#db.readBound('staff.plan', 'tenant text text', [q.tenantId, q.spaceId, q.planId], views.StaffPlanView)
  }
  staffPlans(q: Readonly<{ tenantId: string, staffId: string }>) {
    return this.#db.listBound('staff.plans', 'tenant text', [q.tenantId, q.staffId], views.StaffPlanView)
  }
  staffDue(q: Readonly<{ tenantId: string, nextDue: number }>) {
    return this.#db.listBound('staff.due', 'tenant int', [q.tenantId, q.nextDue], views.StaffPlanView)
  }
  staffBeginPlan(q: Readonly<{ tenantId: string, spaceId: string, staffId: string, planId: string, revision: number, assignmentId: string, author: string, recipient: string, kind: string, source: string, enabled: number, effectiveMs: number, nextDue: number | null, bodyId: string }>) {
    return this.#db.writeBound('staff.beginPlan', 'tenant text text text int text text text text text int int int? text', [q.tenantId, q.spaceId, q.staffId, q.planId, q.revision, q.assignmentId, q.author, q.recipient, q.kind, q.source, q.enabled, q.effectiveMs, q.nextDue, q.bodyId])
  }
  staffEndPlan(q: Readonly<{ supersededMs: number | null, tenantId: string, planId: string, revision: number }>) {
    return this.#db.writeBound('staff.endPlan', 'int? tenant text int', [q.supersededMs, q.tenantId, q.planId, q.revision])
  }
  staffCursor(q: Readonly<{ lastSlot: number | null, nextDue: number | null, lastDecision: string | null, tenantId: string, planId: string, revision: number }>) {
    return this.#db.writeBound('staff.cursor', 'int? int? text? tenant text int', [q.lastSlot, q.nextDue, q.lastDecision, q.tenantId, q.planId, q.revision])
  }
  staffSkipped(q: Readonly<{ tenantId: string, staffId: string, planId: string, lastSlot: number }>) {
    return this.#db.readBound('staff.skipped', 'tenant text text int', [q.tenantId, q.staffId, q.planId, q.lastSlot], views.StaffSkippedView)
  }
  staffSuspendPlan(q: Readonly<{ lastDecision: string | null, tenantId: string, planId: string, revision: number }>) {
    return this.#db.writeBound('staff.suspendPlan', 'text? tenant text int', [q.lastDecision, q.tenantId, q.planId, q.revision])
  }
  staffReceipt(q: Readonly<{ tenantId: string, staffId: string, planId: string, source: string, eventRef: string }>) {
    return this.#db.readBound('staff.receipt', 'tenant text text text text', [q.tenantId, q.staffId, q.planId, q.source, q.eventRef], views.StaffReceiptView)
  }
  staffAccept(q: Readonly<{ tenantId: string, staffId: string, planId: string, planRevision: number, source: string, eventRef: string, operationKey: string, inputDigest: string, caseId: string, jobId: string, dueMs: number, createdMs: number }>) {
    return this.#db.writeBound('staff.accept', 'tenant text text int text text text text text text int int', [q.tenantId, q.staffId, q.planId, q.planRevision, q.source, q.eventRef, q.operationKey, q.inputDigest, q.caseId, q.jobId, q.dueMs, q.createdMs])
  }
  staffRevoke(q: Readonly<{ tenantId: string, assignmentId: string }>) {
    return this.#db.writeBound('staff.revoke', 'tenant text', [q.tenantId, q.assignmentId])
  }
  staffStopPlan(q: Readonly<{ tenantId: string, assignmentId: string }>) {
    return this.#db.writeBound('staff.stopPlan', 'tenant text', [q.tenantId, q.assignmentId])
  }
  staffOpenWork(q: Readonly<{ tenantId: string, staffId: string }>) {
    return this.#db.readBound('staff.openWork', 'tenant text', [q.tenantId, q.staffId], views.StaffSkippedView)
  }
  staffTransferPlans(q: Readonly<{ tenantId: string, staffId: string }>) {
    return this.#db.listBound('staff.transferPlans', 'tenant text', [q.tenantId, q.staffId], views.StaffTransferPlansView)
  }
  staffClosePrivate(q: Readonly<{ updatedMs: number, tenantId: string, staffId: string }>) {
    return this.#db.writeBound('staff.closePrivate', 'int tenant text', [q.updatedMs, q.tenantId, q.staffId])
  }
  staffExpirePlans(q: Readonly<{ tenantId: string, expiresMs: number }>) {
    return this.#db.writeBound('staff.expirePlans', 'tenant int', [q.tenantId, q.expiresMs])
  }
  staffInventoryJob(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.readBound('staff.inventoryJob', 'tenant text', [q.tenantId, q.jobId], views.StaffInventoryJobView)
  }
  staffInventoryDue(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('staff.inventoryDue', 'tenant', [q.tenantId], views.StaffInventoryDueView)
  }
  staffInventoryReview(q: Readonly<{ updatedMs: number, tenantId: string, jobId: string }>) {
    return this.#db.writeBound('staff.inventoryReview', 'int tenant text', [q.updatedMs, q.tenantId, q.jobId])
  }
  staffInventorySuspend(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.writeBound('staff.inventorySuspend', 'tenant text', [q.tenantId, q.jobId])
  }
  recoveryMemory(q: Readonly<{ tenantId: string, category: string, cutoff: number }>) {
    return this.#db.listBound('recovery.memory', 'tenant text int', [q.tenantId, q.category, q.cutoff], views.RecoveryMemoryView)
  }
  modelPlanImpact(q: Readonly<{ tenantId: string, modelId: string, modelVer: number, expiresMs: number }>) {
    return this.#db.readBound('model.planImpact', 'tenant text int int', [q.tenantId, q.modelId, q.modelVer, q.expiresMs], views.ModelPlanImpactView)
  }
  staffSkipSlot(q: Readonly<{ tenantId: string, staffId: string, planId: string, planRevision: number, dueMs: number, recordedMs: number, reason: string }>) {
    return this.#db.writeBound('staff.skipSlot', 'tenant text text int int int text', [q.tenantId, q.staffId, q.planId, q.planRevision, q.dueMs, q.recordedMs, q.reason])
  }
  staffPriorSkip(q: Readonly<{ tenantId: string, staffId: string, planId: string, dueMs: number }>) {
    return this.#db.readBound('staff.priorSkip', 'tenant text text int', [q.tenantId, q.staffId, q.planId, q.dueMs], views.StaffPriorSkipView)
  }
  staffSkips(q: Readonly<{ tenantId: string, staffId: string, planId: string }>) {
    return this.#db.readBound('staff.skips', 'tenant text text', [q.tenantId, q.staffId, q.planId], views.StaffSkipsView)
  }
  staffCurrentRound(q: Readonly<{ tenantId: string, caseId: string }>) {
    return this.#db.readBound('staff.currentRound', 'tenant text', [q.tenantId, q.caseId], views.StaffCurrentRoundView)
  }
  staffCostVersions(q: Readonly<{ tenantId: string, spaceId: string, staffId: string }>) {
    return this.#db.listBound('staff.costVersions', 'tenant text text', [q.tenantId, q.spaceId, q.staffId], views.StaffCostVersionsView)
  }
  staffCostVersion(q: Readonly<{ tenantId: string, spaceId: string, staffId: string }>) {
    return this.#db.readBound('staff.costVersion', 'tenant text text', [q.tenantId, q.spaceId, q.staffId], views.StaffCostVersionView)
  }
  staffCostRecord(q: Readonly<{ tenantId: string, spaceId: string, staffId: string, baselineVer: number, sampleFrom: number, sampleTo: number, sampleCount: number, durationMs: number, reviewer: string, reviewedMs: number, proofRef: string, createdMs: number }>) {
    return this.#db.writeBound('staff.costRecord', 'tenant text text int int int int int text int text int', [q.tenantId, q.spaceId, q.staffId, q.baselineVer, q.sampleFrom, q.sampleTo, q.sampleCount, q.durationMs, q.reviewer, q.reviewedMs, q.proofRef, q.createdMs])
  }
  staffCostReview(q: Readonly<{ reviewMs: number | null, tenantId: string, spaceId: string, staffId: string, caseId: string }>) {
    return this.#db.writeBound('staff.costReview', 'int? tenant text text text', [q.reviewMs, q.tenantId, q.spaceId, q.staffId, q.caseId])
  }
  staffCostMeasure(q: Readonly<{ tenantId: string, spaceId: string, staffId: string, caseId: string }>) {
    return this.#db.readBound('staff.costMeasure', 'tenant text text text', [q.tenantId, q.spaceId, q.staffId, q.caseId], views.StaffCostMeasureView)
  }
  staffCostMain(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.listBound('staff.costMain', 'tenant text', [q.tenantId, q.jobId], views.StaffCostMainView)
  }
}
