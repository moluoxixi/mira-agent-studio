// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.staff;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;
import io.mira.platform.projection.Projections.ModelPlanImpactView;

final class StaffStore {
    private final BoundStatements db;
    StaffStore(BoundStatements db) { this.db = db; }
    record StaffGetView(String tenant_id, String space_id, String staff_id, String principal_id, String title, String supervisor, long supervisor_epoch, long supervisor_membership, String state, String hired_case, long revision, long created_ms, long updated_ms) {}
    private static StaffGetView decodeStaffGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffGetView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.integer(8), r.text(9), r.optionalText(10), r.integer(11), r.integer(12), r.integer(13));
    }
    record StaffGet(String tenantId, String spaceId, String staffId) {}
    StaffGetView read(StaffGet q) {
        return db.readBound("staff.get", "tenant text text", StaffStore::decodeStaffGetView, q.tenantId(), q.spaceId(), q.staffId());
    }
    record StaffList(String tenantId, String spaceId) {}
    java.util.List<StaffGetView> list(StaffList q) {
        return db.listBound("staff.list", "tenant text", StaffStore::decodeStaffGetView, q.tenantId(), q.spaceId());
    }
    record StaffCreate(String tenantId, String spaceId, String staffId, String principalId, String title, String supervisor, long supervisorEpoch, long supervisorMembership, long createdMs, long updatedMs) {}
    int write(StaffCreate q) {
        return db.writeBound("staff.create", "tenant text text text text text int int int int", q.tenantId(), q.spaceId(), q.staffId(), q.principalId(), q.title(), q.supervisor(), q.supervisorEpoch(), q.supervisorMembership(), q.createdMs(), q.updatedMs());
    }
    record StaffState(String state, String hiredCase, long updatedMs, String tenantId, String staffId, long revision) {}
    int write(StaffState q) {
        return db.writeBound("staff.state", "text text? int tenant text int", q.state(), q.hiredCase(), q.updatedMs(), q.tenantId(), q.staffId(), q.revision());
    }
    record StaffTransfer(String supervisor, long supervisorEpoch, long supervisorMembership, long updatedMs, String tenantId, String staffId, long revision) {}
    int write(StaffTransfer q) {
        return db.writeBound("staff.transfer", "text int int int tenant text int", q.supervisor(), q.supervisorEpoch(), q.supervisorMembership(), q.updatedMs(), q.tenantId(), q.staffId(), q.revision());
    }
    record StaffStop(String tenantId, String staffId) {}
    int write(StaffStop q) {
        return db.writeBound("staff.stop", "tenant text", q.tenantId(), q.staffId());
    }
    record StaffPause(String tenantId, String staffId) {}
    int write(StaffPause q) {
        return db.writeBound("staff.pause", "tenant text", q.tenantId(), q.staffId());
    }
    record StaffTakeover(long updatedMs, String tenantId, String staffId) {}
    int write(StaffTakeover q) {
        return db.writeBound("staff.takeover", "int tenant text", q.updatedMs(), q.tenantId(), q.staffId());
    }
    record StaffExpireCases(long updatedMs, String tenantId, long expiresMs) {}
    int write(StaffExpireCases q) {
        return db.writeBound("staff.expireCases", "int tenant int", q.updatedMs(), q.tenantId(), q.expiresMs());
    }
    record StaffOverdueCases(long updatedMs, String tenantId, long dueMs) {}
    int write(StaffOverdueCases q) {
        return db.writeBound("staff.overdueCases", "int tenant int", q.updatedMs(), q.tenantId(), q.dueMs());
    }
    record StaffAssign(String tenantId, String assignmentId, String staffId, String spaceId, String mode, String principalId, long identityEpoch, long membershipEpoch, String supervisor, String basisId, String agentId, long version, long grantRev, String contractHash, String creator, long validFrom, long expiresMs) {}
    int write(StaffAssign q) {
        return db.writeBound("staff.assign", "tenant text text text text text int int text text text int int text text int int", q.tenantId(), q.assignmentId(), q.staffId(), q.spaceId(), q.mode(), q.principalId(), q.identityEpoch(), q.membershipEpoch(), q.supervisor(), q.basisId(), q.agentId(), q.version(), q.grantRev(), q.contractHash(), q.creator(), q.validFrom(), q.expiresMs());
    }
    record StaffReplace(String tenantId, String staffId, String mode, String principalId, String agentId) {}
    int write(StaffReplace q) {
        return db.writeBound("staff.replace", "tenant text text text text", q.tenantId(), q.staffId(), q.mode(), q.principalId(), q.agentId());
    }
    record StaffAssignmentView(String tenant_id, String assignment_id, String staff_id, String space_id, String mode, String principal_id, long identity_epoch, long membership_epoch, String supervisor, String basis_id, String agent_id, long version, long grant_rev, String contract_hash, String creator, long revision, String state, long valid_from, long expires_ms) {}
    private static StaffAssignmentView decodeStaffAssignmentView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffAssignmentView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.integer(8), r.text(9), r.text(10), r.text(11), r.integer(12), r.integer(13), r.text(14), r.text(15), r.integer(16), r.text(17), r.integer(18), r.integer(19));
    }
    record StaffAssignment(String tenantId, String assignmentId, String spaceId) {}
    StaffAssignmentView read(StaffAssignment q) {
        return db.readBound("staff.assignment", "tenant text text", StaffStore::decodeStaffAssignmentView, q.tenantId(), q.assignmentId(), q.spaceId());
    }
    record StaffAssignments(String tenantId, String staffId, long expiresMs) {}
    java.util.List<StaffAssignmentView> list(StaffAssignments q) {
        return db.listBound("staff.assignments", "tenant text int", StaffStore::decodeStaffAssignmentView, q.tenantId(), q.staffId(), q.expiresMs());
    }
    record StaffOpen(String tenantId, String spaceId, String staffId, String caseId, String assignmentId, String initiator, String privateOwner, long trial, long dueMs, long createdMs, long updatedMs) {}
    int write(StaffOpen q) {
        return db.writeBound("staff.open", "tenant text text text text text text? int int int int", q.tenantId(), q.spaceId(), q.staffId(), q.caseId(), q.assignmentId(), q.initiator(), q.privateOwner(), q.trial(), q.dueMs(), q.createdMs(), q.updatedMs());
    }
    record StaffCaseView(String tenant_id, String space_id, String staff_id, String case_id, String assignment_id, String initiator, String private_owner, long trial, String state, long revision, long due_ms, long created_ms, long updated_ms, String verified_job, String verified_by, String verified_digest) {}
    private static StaffCaseView decodeStaffCaseView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffCaseView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.optionalText(7), r.integer(8), r.text(9), r.integer(10), r.integer(11), r.integer(12), r.integer(13), r.optionalText(14), r.optionalText(15), r.optionalText(16));
    }
    record StaffCase(String tenantId, String spaceId, String caseId) {}
    StaffCaseView read(StaffCase q) {
        return db.readBound("staff.case", "tenant text text", StaffStore::decodeStaffCaseView, q.tenantId(), q.spaceId(), q.caseId());
    }
    record StaffCases(String tenantId, String staffId, String privateOwner) {}
    java.util.List<StaffCaseView> list(StaffCases q) {
        return db.listBound("staff.cases", "tenant text text?", StaffStore::decodeStaffCaseView, q.tenantId(), q.staffId(), q.privateOwner());
    }
    record StaffAdvance(String state, long updatedMs, String verifiedJob, String verifiedBy, String verifiedDigest, String tenantId, String caseId, long revision) {}
    int write(StaffAdvance q) {
        return db.writeBound("staff.advance", "text int text? text? text? tenant text int", q.state(), q.updatedMs(), q.verifiedJob(), q.verifiedBy(), q.verifiedDigest(), q.tenantId(), q.caseId(), q.revision());
    }
    record StaffRound(String tenantId, String staffId, String caseId, long round, String jobId, String assignmentId, String memorySelection, long createdMs) {}
    int write(StaffRound q) {
        return db.writeBound("staff.round", "tenant text text int text text text int", q.tenantId(), q.staffId(), q.caseId(), q.round(), q.jobId(), q.assignmentId(), q.memorySelection(), q.createdMs());
    }
    record StaffRoundsView(String tenant_id, String staff_id, String case_id, long round, String job_id, String assignment_id, String memory_selection, long created_ms) implements Projections.StaffRound {}
    private static StaffRoundsView decodeStaffRoundsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffRoundsView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.text(7), r.integer(8));
    }
    record StaffRounds(String tenantId, String caseId) {}
    java.util.List<StaffRoundsView> list(StaffRounds q) {
        return db.listBound("staff.rounds", "tenant text", StaffStore::decodeStaffRoundsView, q.tenantId(), q.caseId());
    }
    record StaffSelectedView(String staff_id, String assignment_id, String memory_selection, String private_owner, String state, long due_ms, String case_id, long trial) {}
    private static StaffSelectedView decodeStaffSelectedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffSelectedView(r.text(1), r.text(2), r.text(3), r.optionalText(4), r.text(5), r.integer(6), r.text(7), r.integer(8));
    }
    record StaffSelected(String tenantId, String jobId, String spaceId) {}
    StaffSelectedView read(StaffSelected q) {
        return db.readBound("staff.selected", "tenant text text", StaffStore::decodeStaffSelectedView, q.tenantId(), q.jobId(), q.spaceId());
    }
    record StaffAction(String tenantId, String caseId, String actionId, String actor, String action, String jobId, String contentId, long createdMs) {}
    int write(StaffAction q) {
        return db.writeBound("staff.action", "tenant text text text text text? text int", q.tenantId(), q.caseId(), q.actionId(), q.actor(), q.action(), q.jobId(), q.contentId(), q.createdMs());
    }
    record StaffActionsView(String actor, String action, String job_id, long created_ms, String content_id) {}
    private static StaffActionsView decodeStaffActionsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffActionsView(r.text(1), r.text(2), r.optionalText(3), r.integer(4), r.text(5));
    }
    record StaffActions(String tenantId, String caseId) {}
    java.util.List<StaffActionsView> list(StaffActions q) {
        return db.listBound("staff.actions", "tenant text", StaffStore::decodeStaffActionsView, q.tenantId(), q.caseId());
    }
    record StaffMemoryView(String tenant_id, String staff_id, String memory_id, long revision, String private_owner, String actor, long pinned, String state, String content_id, long changed_ms) {}
    private static StaffMemoryView decodeStaffMemoryView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffMemoryView(r.text(1), r.text(2), r.text(3), r.integer(4), r.optionalText(5), r.text(6), r.integer(7), r.text(8), r.text(9), r.integer(10));
    }
    record StaffMemory(String tenantId, String staffId, String memoryId) {}
    StaffMemoryView read(StaffMemory q) {
        return db.readBound("staff.memory", "tenant text text", StaffStore::decodeStaffMemoryView, q.tenantId(), q.staffId(), q.memoryId());
    }
    record StaffActiveSelectionsView(String case_id, long revision, String memory_selection) {}
    private static StaffActiveSelectionsView decodeStaffActiveSelectionsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffActiveSelectionsView(r.text(1), r.integer(2), r.text(3));
    }
    record StaffActiveSelections(String tenantId, String staffId, String privateOwner) {}
    java.util.List<StaffActiveSelectionsView> list(StaffActiveSelections q) {
        return db.listBound("staff.activeSelections", "tenant text text?", StaffStore::decodeStaffActiveSelectionsView, q.tenantId(), q.staffId(), q.privateOwner());
    }
    record StaffMemories(String tenantId, String staffId, String privateOwner) {}
    java.util.List<StaffMemoryView> list(StaffMemories q) {
        return db.listBound("staff.memories", "tenant text text?", StaffStore::decodeStaffMemoryView, q.tenantId(), q.staffId(), q.privateOwner());
    }
    record StaffSaveMemory(String tenantId, String staffId, String memoryId, long revision, String privateOwner, String actor, long pinned, String state, String contentId, long changedMs) {}
    int write(StaffSaveMemory q) {
        return db.writeBound("staff.saveMemory", "tenant text text int text? text int text text int", q.tenantId(), q.staffId(), q.memoryId(), q.revision(), q.privateOwner(), q.actor(), q.pinned(), q.state(), q.contentId(), q.changedMs());
    }
    record StaffArchiveMemory(String tenantId, String staffId, String memoryId, long revision) {}
    int write(StaffArchiveMemory q) {
        return db.writeBound("staff.archiveMemory", "tenant text text int", q.tenantId(), q.staffId(), q.memoryId(), q.revision());
    }
    record StaffPlanView(String tenant_id, String space_id, String staff_id, String plan_id, long revision, String assignment_id, String author, String recipient, String kind, String source, long enabled, long effective_ms, Long superseded_ms, Long next_due, Long last_slot, String last_decision, String body_id) {}
    private static StaffPlanView decodeStaffPlanView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffPlanView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.text(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.integer(12), r.optionalInteger(13), r.optionalInteger(14), r.optionalInteger(15), r.optionalText(16), r.text(17));
    }
    record StaffPlan(String tenantId, String spaceId, String planId) {}
    StaffPlanView read(StaffPlan q) {
        return db.readBound("staff.plan", "tenant text text", StaffStore::decodeStaffPlanView, q.tenantId(), q.spaceId(), q.planId());
    }
    record StaffPlans(String tenantId, String staffId) {}
    java.util.List<StaffPlanView> list(StaffPlans q) {
        return db.listBound("staff.plans", "tenant text", StaffStore::decodeStaffPlanView, q.tenantId(), q.staffId());
    }
    record StaffDue(String tenantId, long nextDue) {}
    java.util.List<StaffPlanView> list(StaffDue q) {
        return db.listBound("staff.due", "tenant int", StaffStore::decodeStaffPlanView, q.tenantId(), q.nextDue());
    }
    record StaffBeginPlan(String tenantId, String spaceId, String staffId, String planId, long revision, String assignmentId, String author, String recipient, String kind, String source, long enabled, long effectiveMs, Long nextDue, String bodyId) {}
    int write(StaffBeginPlan q) {
        return db.writeBound("staff.beginPlan", "tenant text text text int text text text text text int int int? text", q.tenantId(), q.spaceId(), q.staffId(), q.planId(), q.revision(), q.assignmentId(), q.author(), q.recipient(), q.kind(), q.source(), q.enabled(), q.effectiveMs(), q.nextDue(), q.bodyId());
    }
    record StaffEndPlan(Long supersededMs, String tenantId, String planId, long revision) {}
    int write(StaffEndPlan q) {
        return db.writeBound("staff.endPlan", "int? tenant text int", q.supersededMs(), q.tenantId(), q.planId(), q.revision());
    }
    record StaffCursor(Long lastSlot, Long nextDue, String lastDecision, String tenantId, String planId, long revision) {}
    int write(StaffCursor q) {
        return db.writeBound("staff.cursor", "int? int? text? tenant text int", q.lastSlot(), q.nextDue(), q.lastDecision(), q.tenantId(), q.planId(), q.revision());
    }
    record StaffSkippedView(long present) {}
    private static StaffSkippedView decodeStaffSkippedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffSkippedView(r.integer(1));
    }
    record StaffSkipped(String tenantId, String staffId, String planId, long lastSlot) {}
    StaffSkippedView read(StaffSkipped q) {
        return db.readBound("staff.skipped", "tenant text text int", StaffStore::decodeStaffSkippedView, q.tenantId(), q.staffId(), q.planId(), q.lastSlot());
    }
    record StaffSuspendPlan(String lastDecision, String tenantId, String planId, long revision) {}
    int write(StaffSuspendPlan q) {
        return db.writeBound("staff.suspendPlan", "text? tenant text int", q.lastDecision(), q.tenantId(), q.planId(), q.revision());
    }
    record StaffReceiptView(String tenant_id, String staff_id, String plan_id, long plan_revision, String source, String event_ref, String operation_key, String input_digest, String case_id, String job_id, long due_ms, long created_ms) {}
    private static StaffReceiptView decodeStaffReceiptView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffReceiptView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.text(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.integer(12));
    }
    record StaffReceipt(String tenantId, String staffId, String planId, String source, String eventRef) {}
    StaffReceiptView read(StaffReceipt q) {
        return db.readBound("staff.receipt", "tenant text text text text", StaffStore::decodeStaffReceiptView, q.tenantId(), q.staffId(), q.planId(), q.source(), q.eventRef());
    }
    record StaffAccept(String tenantId, String staffId, String planId, long planRevision, String source, String eventRef, String operationKey, String inputDigest, String caseId, String jobId, long dueMs, long createdMs) {}
    int write(StaffAccept q) {
        return db.writeBound("staff.accept", "tenant text text int text text text text text text int int", q.tenantId(), q.staffId(), q.planId(), q.planRevision(), q.source(), q.eventRef(), q.operationKey(), q.inputDigest(), q.caseId(), q.jobId(), q.dueMs(), q.createdMs());
    }
    record StaffRevoke(String tenantId, String assignmentId) {}
    int write(StaffRevoke q) {
        return db.writeBound("staff.revoke", "tenant text", q.tenantId(), q.assignmentId());
    }
    record StaffStopPlan(String tenantId, String assignmentId) {}
    int write(StaffStopPlan q) {
        return db.writeBound("staff.stopPlan", "tenant text", q.tenantId(), q.assignmentId());
    }
    record StaffOpenWork(String tenantId, String staffId) {}
    StaffSkippedView read(StaffOpenWork q) {
        return db.readBound("staff.openWork", "tenant text", StaffStore::decodeStaffSkippedView, q.tenantId(), q.staffId());
    }
    record StaffTransferPlansView(String plan_id, long revision, long enabled) {}
    private static StaffTransferPlansView decodeStaffTransferPlansView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffTransferPlansView(r.text(1), r.integer(2), r.integer(3));
    }
    record StaffTransferPlans(String tenantId, String staffId) {}
    java.util.List<StaffTransferPlansView> list(StaffTransferPlans q) {
        return db.listBound("staff.transferPlans", "tenant text", StaffStore::decodeStaffTransferPlansView, q.tenantId(), q.staffId());
    }
    record StaffClosePrivate(long updatedMs, String tenantId, String staffId) {}
    int write(StaffClosePrivate q) {
        return db.writeBound("staff.closePrivate", "int tenant text", q.updatedMs(), q.tenantId(), q.staffId());
    }
    record StaffExpirePlans(String tenantId, long expiresMs) {}
    int write(StaffExpirePlans q) {
        return db.writeBound("staff.expirePlans", "tenant int", q.tenantId(), q.expiresMs());
    }
    record StaffInventoryJobView(String space_id, String state, String assignment_id) {}
    private static StaffInventoryJobView decodeStaffInventoryJobView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffInventoryJobView(r.optionalText(1), r.text(2), r.text(3));
    }
    record StaffInventoryJob(String tenantId, String jobId) {}
    StaffInventoryJobView read(StaffInventoryJob q) {
        return db.readBound("staff.inventoryJob", "tenant text", StaffStore::decodeStaffInventoryJobView, q.tenantId(), q.jobId());
    }
    record StaffInventoryDueView(String job_id) {}
    private static StaffInventoryDueView decodeStaffInventoryDueView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffInventoryDueView(r.text(1));
    }
    record StaffInventoryDue(String tenantId) {}
    java.util.List<StaffInventoryDueView> list(StaffInventoryDue q) {
        return db.listBound("staff.inventoryDue", "tenant", StaffStore::decodeStaffInventoryDueView, q.tenantId());
    }
    record StaffInventoryReview(long updatedMs, String tenantId, String jobId) {}
    int write(StaffInventoryReview q) {
        return db.writeBound("staff.inventoryReview", "int tenant text", q.updatedMs(), q.tenantId(), q.jobId());
    }
    record StaffInventorySuspend(String tenantId, String jobId) {}
    int write(StaffInventorySuspend q) {
        return db.writeBound("staff.inventorySuspend", "tenant text", q.tenantId(), q.jobId());
    }
    record RecoveryMemoryView(String object_id, String content_id, String purpose, String digest, long created_ms, long bound, long shared) implements Projections.RecoveryTarget {}
    private static RecoveryMemoryView decodeRecoveryMemoryView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryMemoryView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.integer(7));
    }
    record RecoveryMemory(String tenantId, String category, long cutoff) {}
    java.util.List<RecoveryMemoryView> list(RecoveryMemory q) {
        return db.listBound("recovery.memory", "tenant text int", StaffStore::decodeRecoveryMemoryView, q.tenantId(), q.category(), q.cutoff());
    }
    private static ModelPlanImpactView decodeModelPlanImpactView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelPlanImpactView(r.integer(1));
    }
    record ModelPlanImpact(String tenantId, String modelId, long modelVer, long expiresMs) {}
    ModelPlanImpactView read(ModelPlanImpact q) {
        return db.readBound("model.planImpact", "tenant text int int", StaffStore::decodeModelPlanImpactView, q.tenantId(), q.modelId(), q.modelVer(), q.expiresMs());
    }
    record StaffSkipSlot(String tenantId, String staffId, String planId, long planRevision, long dueMs, long recordedMs, String reason) {}
    int write(StaffSkipSlot q) {
        return db.writeBound("staff.skipSlot", "tenant text text int int int text", q.tenantId(), q.staffId(), q.planId(), q.planRevision(), q.dueMs(), q.recordedMs(), q.reason());
    }
    record StaffPriorSkipView(String reason) {}
    private static StaffPriorSkipView decodeStaffPriorSkipView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffPriorSkipView(r.text(1));
    }
    record StaffPriorSkip(String tenantId, String staffId, String planId, long dueMs) {}
    StaffPriorSkipView read(StaffPriorSkip q) {
        return db.readBound("staff.priorSkip", "tenant text text int", StaffStore::decodeStaffPriorSkipView, q.tenantId(), q.staffId(), q.planId(), q.dueMs());
    }
    record StaffSkipsView(long skippedCount, Long lastSkippedMs) {}
    private static StaffSkipsView decodeStaffSkipsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffSkipsView(r.integer(1), r.optionalInteger(2));
    }
    record StaffSkips(String tenantId, String staffId, String planId) {}
    StaffSkipsView read(StaffSkips q) {
        return db.readBound("staff.skips", "tenant text text", StaffStore::decodeStaffSkipsView, q.tenantId(), q.staffId(), q.planId());
    }
    record StaffCurrentRoundView(String job_id, String memory_selection) implements Projections.StaffRound {}
    private static StaffCurrentRoundView decodeStaffCurrentRoundView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffCurrentRoundView(r.text(1), r.text(2));
    }
    record StaffCurrentRound(String tenantId, String caseId) {}
    StaffCurrentRoundView read(StaffCurrentRound q) {
        return db.readBound("staff.currentRound", "tenant text", StaffStore::decodeStaffCurrentRoundView, q.tenantId(), q.caseId());
    }
    record StaffCostVersionsView(String tenant_id, String space_id, String staff_id, long baseline_ver, long sample_from, long sample_to, long sample_count, long duration_ms, String reviewer, long reviewed_ms, String proof_ref, long created_ms) {}
    private static StaffCostVersionsView decodeStaffCostVersionsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffCostVersionsView(r.text(1), r.text(2), r.text(3), r.integer(4), r.integer(5), r.integer(6), r.integer(7), r.integer(8), r.text(9), r.integer(10), r.text(11), r.integer(12));
    }
    record StaffCostVersions(String tenantId, String spaceId, String staffId) {}
    java.util.List<StaffCostVersionsView> list(StaffCostVersions q) {
        return db.listBound("staff.costVersions", "tenant text text", StaffStore::decodeStaffCostVersionsView, q.tenantId(), q.spaceId(), q.staffId());
    }
    record StaffCostVersionView(long ver) {}
    private static StaffCostVersionView decodeStaffCostVersionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffCostVersionView(r.integer(1));
    }
    record StaffCostVersion(String tenantId, String spaceId, String staffId) {}
    StaffCostVersionView read(StaffCostVersion q) {
        return db.readBound("staff.costVersion", "tenant text text", StaffStore::decodeStaffCostVersionView, q.tenantId(), q.spaceId(), q.staffId());
    }
    record StaffCostRecord(String tenantId, String spaceId, String staffId, long baselineVer, long sampleFrom, long sampleTo, long sampleCount, long durationMs, String reviewer, long reviewedMs, String proofRef, long createdMs) {}
    int write(StaffCostRecord q) {
        return db.writeBound("staff.costRecord", "tenant text text int int int int int text int text int", q.tenantId(), q.spaceId(), q.staffId(), q.baselineVer(), q.sampleFrom(), q.sampleTo(), q.sampleCount(), q.durationMs(), q.reviewer(), q.reviewedMs(), q.proofRef(), q.createdMs());
    }
    record StaffCostReview(Long reviewMs, String tenantId, String spaceId, String staffId, String caseId) {}
    int write(StaffCostReview q) {
        return db.writeBound("staff.costReview", "int? tenant text text text", q.reviewMs(), q.tenantId(), q.spaceId(), q.staffId(), q.caseId());
    }
    record StaffCostMeasureView(Long baseline_ver, Long review_ms, Long duration_ms) {}
    private static StaffCostMeasureView decodeStaffCostMeasureView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffCostMeasureView(r.optionalInteger(1), r.optionalInteger(2), r.optionalInteger(3));
    }
    record StaffCostMeasure(String tenantId, String spaceId, String staffId, String caseId) {}
    StaffCostMeasureView read(StaffCostMeasure q) {
        return db.readBound("staff.costMeasure", "tenant text text text", StaffStore::decodeStaffCostMeasureView, q.tenantId(), q.spaceId(), q.staffId(), q.caseId());
    }
    record StaffCostMainView(String origin, long uncertain) implements Projections.CostOrigin {}
    private static StaffCostMainView decodeStaffCostMainView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new StaffCostMainView(r.text(1), r.integer(2));
    }
    record StaffCostMain(String tenantId, String jobId) {}
    java.util.List<StaffCostMainView> list(StaffCostMain q) {
        return db.listBound("staff.costMain", "tenant text", StaffStore::decodeStaffCostMainView, q.tenantId(), q.jobId());
    }
}
