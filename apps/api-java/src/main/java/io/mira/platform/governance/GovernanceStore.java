// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.governance;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;

final class GovernanceStore {
    private final BoundStatements db;
    GovernanceStore(BoundStatements db) { this.db = db; }
    record QualityFeedback(String tenantId, String feedbackId, String jobId, String attemptId, String actor, String category, String contentId, long createdMs) {}
    int write(QualityFeedback q) {
        return db.writeBound("quality.feedback", "tenant text text text text text text int", q.tenantId(), q.feedbackId(), q.jobId(), q.attemptId(), q.actor(), q.category(), q.contentId(), q.createdMs());
    }
    record QualityOpen(String tenantId, String caseId, String feedbackId, String agentId, long version, String basisId) {}
    int write(QualityOpen q) {
        return db.writeBound("quality.open", "tenant text text text int text", q.tenantId(), q.caseId(), q.feedbackId(), q.agentId(), q.version(), q.basisId());
    }
    record QualityCaseView(String tenant_id, String case_id, String feedback_id, String agent_id, long version, String basis_id, String state, long revision, String actor, String job_id, String attempt_id, String category) {}
    private static QualityCaseView decodeQualityCaseView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new QualityCaseView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.text(7), r.integer(8), r.text(9), r.text(10), r.text(11), r.text(12));
    }
    record QualityCase(String tenantId, String caseId) {}
    QualityCaseView read(QualityCase q) {
        return db.readBound("quality.case", "tenant text", GovernanceStore::decodeQualityCaseView, q.tenantId(), q.caseId());
    }
    record QualityListView(String caseId, long version, String state, long revision, String category, String attemptId, long createdMs) {}
    private static QualityListView decodeQualityListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new QualityListView(r.text(1), r.integer(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.integer(7));
    }
    record QualityList(String tenantId, String jobId, String actor) {}
    java.util.List<QualityListView> list(QualityList q) {
        return db.listBound("quality.list", "tenant text text", GovernanceStore::decodeQualityListView, q.tenantId(), q.jobId(), q.actor());
    }
    record QualityRevise(String state, String tenantId, String caseId, long revision) {}
    int write(QualityRevise q) {
        return db.writeBound("quality.revise", "text tenant text int", q.state(), q.tenantId(), q.caseId(), q.revision());
    }
    record QualityAssess(String tenantId, String caseId, long revision, String operator, String decision, Long score, String sampleRef, long createdMs) {}
    int write(QualityAssess q) {
        return db.writeBound("quality.assess", "tenant text int text text int? text? int", q.tenantId(), q.caseId(), q.revision(), q.operator(), q.decision(), q.score(), q.sampleRef(), q.createdMs());
    }
    record VerificationStart(String tenantId, String batchId, String jobId, String attemptId, String actor, String fileId, String sourceDigest, String answerDigest, String sheet, String ruleVersion, long firstRow, long lastRow, long nextRow, long totalRows, long createdMs) {}
    int write(VerificationStart q) {
        return db.writeBound("verification.start", "tenant text text text text text? text text text text int int int int int", q.tenantId(), q.batchId(), q.jobId(), q.attemptId(), q.actor(), q.fileId(), q.sourceDigest(), q.answerDigest(), q.sheet(), q.ruleVersion(), q.firstRow(), q.lastRow(), q.nextRow(), q.totalRows(), q.createdMs());
    }
    record VerificationGetView(String tenant_id, String batch_id, String job_id, String attempt_id, String actor, String file_id, String source_digest, String answer_digest, String sheet, String rule_version, long first_row, long last_row, long next_row, long total_rows, long revision, long created_ms) {}
    private static VerificationGetView decodeVerificationGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new VerificationGetView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.optionalText(6), r.text(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.integer(12), r.integer(13), r.integer(14), r.integer(15), r.integer(16));
    }
    record VerificationGet(String tenantId, String batchId, String actor) {}
    VerificationGetView read(VerificationGet q) {
        return db.readBound("verification.get", "tenant text text", GovernanceStore::decodeVerificationGetView, q.tenantId(), q.batchId(), q.actor());
    }
    record VerificationAdvance(long nextRow, String tenantId, String batchId, long revision, long previousNextRow) {}
    int write(VerificationAdvance q) {
        return db.writeBound("verification.advance", "int tenant text int int", q.nextRow(), q.tenantId(), q.batchId(), q.revision(), q.previousNextRow());
    }
    record VerificationFact(String tenantId, String batchId, long dataRow, long sourceRow, long revision, String state, String reason, String contentId, long createdMs) {}
    int write(VerificationFact q) {
        return db.writeBound("verification.fact", "tenant text int int int text text text? int", q.tenantId(), q.batchId(), q.dataRow(), q.sourceRow(), q.revision(), q.state(), q.reason(), q.contentId(), q.createdMs());
    }
    record VerificationRowsView(long dataRow, long sourceRow, long revision, String state, String reason) {}
    private static VerificationRowsView decodeVerificationRowsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new VerificationRowsView(r.integer(1), r.integer(2), r.integer(3), r.text(4), r.text(5));
    }
    record VerificationRows(String tenantId, String batchId, long dataRow) {}
    java.util.List<VerificationRowsView> list(VerificationRows q) {
        return db.listBound("verification.rows", "tenant text int", GovernanceStore::decodeVerificationRowsView, q.tenantId(), q.batchId(), q.dataRow());
    }
    record VerificationCountsView(String state, long total) {}
    private static VerificationCountsView decodeVerificationCountsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new VerificationCountsView(r.text(1), r.integer(2));
    }
    record VerificationCounts(String tenantId, String batchId) {}
    java.util.List<VerificationCountsView> list(VerificationCounts q) {
        return db.listBound("verification.counts", "tenant text", GovernanceStore::decodeVerificationCountsView, q.tenantId(), q.batchId());
    }
    record GovernancePolicy(String tenantId) {}
    int write(GovernancePolicy q) {
        return db.writeBound("governance.policy", "tenant", q.tenantId());
    }
    record GovernanceBatch(String tenantId, String batchId, long scannedMs, String operator) {}
    int write(GovernanceBatch q) {
        return db.writeBound("governance.batch", "tenant text int text", q.tenantId(), q.batchId(), q.scannedMs(), q.operator());
    }
    record GovernanceScanView(String category, String source, String origin, long occurred, Long expected, Long observed) {}
    private static GovernanceScanView decodeGovernanceScanView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GovernanceScanView(r.text(1), r.text(2), r.text(3), r.integer(4), r.optionalInteger(5), r.optionalInteger(6));
    }
    record GovernanceScan(String tenantId, long sentMs) {}
    java.util.List<GovernanceScanView> list(GovernanceScan q) {
        return db.listBound("governance.scan", "tenant int", GovernanceStore::decodeGovernanceScanView, q.tenantId(), q.sentMs());
    }
    record GovernanceEvent(String tenantId, String batchId, String traceId, String category, long occurredMs) {}
    int write(GovernanceEvent q) {
        return db.writeBound("governance.event", "tenant text text text int", q.tenantId(), q.batchId(), q.traceId(), q.category(), q.occurredMs());
    }
    record GovernanceGap(String tenantId, String traceId, long expectedCount, long observedCount) {}
    int write(GovernanceGap q) {
        return db.writeBound("governance.gap", "tenant text int int", q.tenantId(), q.traceId(), q.expectedCount(), q.observedCount());
    }
    record GovernanceCursor(String tenantId, long scannedMs, String batchId) {}
    int write(GovernanceCursor q) {
        return db.writeBound("governance.cursor", "tenant int text", q.tenantId(), q.scannedMs(), q.batchId());
    }
    record GovernanceImpact(String tenantId, String impactId, String traceId, String sourceRef) {}
    int write(GovernanceImpact q) {
        return db.writeBound("governance.impact", "tenant text text text", q.tenantId(), q.impactId(), q.traceId(), q.sourceRef());
    }
    record GovernanceReview(String tenantId, String impactId, long revision, String reviewer, String decision, long occurredMs) {}
    int write(GovernanceReview q) {
        return db.writeBound("governance.review", "tenant text int text text int", q.tenantId(), q.impactId(), q.revision(), q.reviewer(), q.decision(), q.occurredMs());
    }
    record GovernanceOpen(String tenantId, String incidentId, String impactId, String owner, long updatedMs) {}
    int write(GovernanceOpen q) {
        return db.writeBound("governance.open", "tenant text text text int", q.tenantId(), q.incidentId(), q.impactId(), q.owner(), q.updatedMs());
    }
    record GovernanceFact(String tenantId, String incidentId, long revision, String actor, String decision, long occurredMs) {}
    int write(GovernanceFact q) {
        return db.writeBound("governance.fact", "tenant text int text text int", q.tenantId(), q.incidentId(), q.revision(), q.actor(), q.decision(), q.occurredMs());
    }
    record GovernanceListView(String incidentId, long revision, String state, long updatedMs, String traceId, String category, String latest) {}
    private static GovernanceListView decodeGovernanceListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GovernanceListView(r.text(1), r.integer(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.text(7));
    }
    record GovernanceList(String tenantId, String owner, String incidentId) {}
    java.util.List<GovernanceListView> list(GovernanceList q) {
        return db.listBound("governance.list", "tenant text text", GovernanceStore::decodeGovernanceListView, q.tenantId(), q.owner(), q.incidentId());
    }
    record GovernanceIncidentView(String tenant_id, String incident_id, String impact_id, String owner, long revision, String state, long updated_ms, String source_ref, String trace_id, String category, long occurred_ms, Long expected_count, Long observed_count) {}
    private static GovernanceIncidentView decodeGovernanceIncidentView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GovernanceIncidentView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.integer(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.optionalInteger(12), r.optionalInteger(13));
    }
    record GovernanceIncident(String tenantId, String incidentId, String owner) {}
    GovernanceIncidentView read(GovernanceIncident q) {
        return db.readBound("governance.incident", "tenant text text", GovernanceStore::decodeGovernanceIncidentView, q.tenantId(), q.incidentId(), q.owner());
    }
    record GovernanceFactsView(long revision, String decision, String actor, long occurredMs) {}
    private static GovernanceFactsView decodeGovernanceFactsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GovernanceFactsView(r.integer(1), r.text(2), r.text(3), r.integer(4));
    }
    record GovernanceFacts(String tenantId, String incidentId) {}
    java.util.List<GovernanceFactsView> list(GovernanceFacts q) {
        return db.listBound("governance.facts", "tenant text", GovernanceStore::decodeGovernanceFactsView, q.tenantId(), q.incidentId());
    }
    record GovernanceAdvance(String owner, String state, long updatedMs, String tenantId, String incidentId, String previousOwner, long revision) {}
    int write(GovernanceAdvance q) {
        return db.writeBound("governance.advance", "text text int tenant text text int", q.owner(), q.state(), q.updatedMs(), q.tenantId(), q.incidentId(), q.previousOwner(), q.revision());
    }
    record GovernanceExport(String tenantId, String exportId, String actor, String incidentId, String contentId, long createdMs, long expiresMs) {}
    int write(GovernanceExport q) {
        return db.writeBound("governance.export", "tenant text text text text int int", q.tenantId(), q.exportId(), q.actor(), q.incidentId(), q.contentId(), q.createdMs(), q.expiresMs());
    }
    record NoticesIntent(String tenantId, String noticeId, String recipient, String incidentId, long incidentRev, long createdMs, long expiresMs) {}
    int write(NoticesIntent q) {
        return db.writeBound("notices.intent", "tenant text text text int int int", q.tenantId(), q.noticeId(), q.recipient(), q.incidentId(), q.incidentRev(), q.createdMs(), q.expiresMs());
    }
    record NoticesListView(String noticeId, String incidentId, long revision, long expiresMs, long createdMs, long seen, String latest) {}
    private static NoticesListView decodeNoticesListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new NoticesListView(r.text(1), r.text(2), r.integer(3), r.integer(4), r.integer(5), r.integer(6), r.text(7));
    }
    record NoticesList(Long beforeMs, String afterId, String tenantId, String recipient, long expiresMs) {}
    java.util.List<NoticesListView> list(NoticesList q) {
        return db.listBound("notices.list", "int? text tenant text int", GovernanceStore::decodeNoticesListView, q.beforeMs(), q.afterId(), q.tenantId(), q.recipient(), q.expiresMs());
    }
    record NoticesCurrentView(String incident_id, long incident_rev) {}
    private static NoticesCurrentView decodeNoticesCurrentView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new NoticesCurrentView(r.text(1), r.integer(2));
    }
    record NoticesCurrent(String tenantId, String noticeId, String recipient, long expiresMs) {}
    NoticesCurrentView read(NoticesCurrent q) {
        return db.readBound("notices.current", "tenant text text int", GovernanceStore::decodeNoticesCurrentView, q.tenantId(), q.noticeId(), q.recipient(), q.expiresMs());
    }
    record NoticesSeen(String tenantId, String noticeId, String recipient, long seenMs) {}
    int write(NoticesSeen q) {
        return db.writeBound("notices.seen", "tenant text text int", q.tenantId(), q.noticeId(), q.recipient(), q.seenMs());
    }
    record NoticesRouteGetView(long revision) {}
    private static NoticesRouteGetView decodeNoticesRouteGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new NoticesRouteGetView(r.integer(1));
    }
    record NoticesRouteGet(String tenantId) {}
    NoticesRouteGetView read(NoticesRouteGet q) {
        return db.readBound("notices.routeGet", "tenant", GovernanceStore::decodeNoticesRouteGetView, q.tenantId());
    }
    record NoticesRoute(String tenantId, long enabled, long revision) {}
    int write(NoticesRoute q) {
        return db.writeBound("notices.route", "tenant int int", q.tenantId(), q.enabled(), q.revision());
    }
    record NoticesConsentGet(String tenantId, String actor) {}
    NoticesRouteGetView read(NoticesConsentGet q) {
        return db.readBound("notices.consentGet", "tenant text", GovernanceStore::decodeNoticesRouteGetView, q.tenantId(), q.actor());
    }
    record NoticesConsent(String tenantId, String actor, long enabled, long revision) {}
    int write(NoticesConsent q) {
        return db.writeBound("notices.consent", "tenant text int int", q.tenantId(), q.actor(), q.enabled(), q.revision());
    }
    record NoticesAllowedView(long enabled) {}
    private static NoticesAllowedView decodeNoticesAllowedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new NoticesAllowedView(r.integer(1));
    }
    record NoticesAllowed(String tenantId, String actor) {}
    NoticesAllowedView read(NoticesAllowed q) {
        return db.readBound("notices.allowed", "tenant text", GovernanceStore::decodeNoticesAllowedView, q.tenantId(), q.actor());
    }
    record NoticesDelivery(String tenantId, String noticeId, String deliveryId, long deliveredMs) {}
    int write(NoticesDelivery q) {
        return db.writeBound("notices.delivery", "tenant text text int", q.tenantId(), q.noticeId(), q.deliveryId(), q.deliveredMs());
    }
    record NoticesReceiptView(String deliveryId, String state, long deliveredMs) {}
    private static NoticesReceiptView decodeNoticesReceiptView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new NoticesReceiptView(r.text(1), r.text(2), r.integer(3));
    }
    record NoticesReceipt(String tenantId, String noticeId) {}
    NoticesReceiptView read(NoticesReceipt q) {
        return db.readBound("notices.receipt", "tenant text", GovernanceStore::decodeNoticesReceiptView, q.tenantId(), q.noticeId());
    }
    record RecoveryPolicyView(String tenant_id, String category, long days, long automatic, long revision, long updated_ms, long next_check_ms, String operator) {}
    private static RecoveryPolicyView decodeRecoveryPolicyView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryPolicyView(r.text(1), r.text(2), r.integer(3), r.integer(4), r.integer(5), r.integer(6), r.integer(7), r.text(8));
    }
    record RecoveryPolicy(String tenantId, String category) {}
    RecoveryPolicyView read(RecoveryPolicy q) {
        return db.readBound("recovery.policy", "tenant text", GovernanceStore::decodeRecoveryPolicyView, q.tenantId(), q.category());
    }
    record RecoverySet(String tenantId, String category, long days, long automatic, long updatedMs, long nextCheckMs, String operator, long revision) {}
    int write(RecoverySet q) {
        return db.writeBound("recovery.set", "tenant text int int int int text int", q.tenantId(), q.category(), q.days(), q.automatic(), q.updatedMs(), q.nextCheckMs(), q.operator(), q.revision());
    }
    record RecoveryPlansView(String category, long days, long automatic, long revision) {}
    private static RecoveryPlansView decodeRecoveryPlansView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryPlansView(r.text(1), r.integer(2), r.integer(3), r.integer(4));
    }
    record RecoveryPlans(String tenantId) {}
    java.util.List<RecoveryPlansView> list(RecoveryPlans q) {
        return db.listBound("recovery.plans", "tenant", GovernanceStore::decodeRecoveryPlansView, q.tenantId());
    }
    record RecoveryDue(String tenantId, long nextCheckMs) {}
    java.util.List<RecoveryPolicyView> list(RecoveryDue q) {
        return db.listBound("recovery.due", "tenant int", GovernanceStore::decodeRecoveryPolicyView, q.tenantId(), q.nextCheckMs());
    }
    record RecoveryDelay(long nextCheckMs, String tenantId, String category, long revision, long previousNextCheckMs) {}
    int write(RecoveryDelay q) {
        return db.writeBound("recovery.delay", "int tenant text int int", q.nextCheckMs(), q.tenantId(), q.category(), q.revision(), q.previousNextCheckMs());
    }
    record RecoveryWork(String tenantId, String workId, String category, String actor, long policyRev, String digest, long createdMs, long expiresMs) {}
    int write(RecoveryWork q) {
        return db.writeBound("recovery.work", "tenant text text text int text int int", q.tenantId(), q.workId(), q.category(), q.actor(), q.policyRev(), q.digest(), q.createdMs(), q.expiresMs());
    }
    record RecoveryPlanView(String tenant_id, String work_id, String category, String actor, long policy_rev, String digest, long created_ms, long expires_ms, Long completed_ms, long removed) {}
    private static RecoveryPlanView decodeRecoveryPlanView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryPlanView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.integer(7), r.integer(8), r.optionalInteger(9), r.integer(10));
    }
    record RecoveryPlan(String tenantId, String workId, String actor) {}
    RecoveryPlanView read(RecoveryPlan q) {
        return db.readBound("recovery.plan", "tenant text text", GovernanceStore::decodeRecoveryPlanView, q.tenantId(), q.workId(), q.actor());
    }
    record RecoveryComplete(Long completedMs, long removed, String tenantId, String workId, long expiresMs) {}
    int write(RecoveryComplete q) {
        return db.writeBound("recovery.complete", "int? int tenant text int", q.completedMs(), q.removed(), q.tenantId(), q.workId(), q.expiresMs());
    }
    record RecoveryHold(String tenantId, String holdId, String scope, String objectId, String actor, String reason, long createdMs) {}
    int write(RecoveryHold q) {
        return db.writeBound("recovery.hold", "tenant text text text text text int", q.tenantId(), q.holdId(), q.scope(), q.objectId(), q.actor(), q.reason(), q.createdMs());
    }
    record RecoveryRelease(Long releasedMs, String releasedBy, String tenantId, String holdId, long revision) {}
    int write(RecoveryRelease q) {
        return db.writeBound("recovery.release", "int? text? tenant text int", q.releasedMs(), q.releasedBy(), q.tenantId(), q.holdId(), q.revision());
    }
    record RecoveryHoldsView(String holdId, String category, String objectId, String reason, long revision, long createdMs) {}
    private static RecoveryHoldsView decodeRecoveryHoldsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryHoldsView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6));
    }
    record RecoveryHolds(String tenantId, long createdMs, String holdId) {}
    java.util.List<RecoveryHoldsView> list(RecoveryHolds q) {
        return db.listBound("recovery.holds", "tenant int text", GovernanceStore::decodeRecoveryHoldsView, q.tenantId(), q.createdMs(), q.holdId());
    }
    record RecoveryHoldCursorView(long present) {}
    private static RecoveryHoldCursorView decodeRecoveryHoldCursorView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryHoldCursorView(r.integer(1));
    }
    record RecoveryHoldCursor(String tenantId, long createdMs, String holdId) {}
    RecoveryHoldCursorView read(RecoveryHoldCursor q) {
        return db.readBound("recovery.holdCursor", "tenant int text", GovernanceStore::decodeRecoveryHoldCursorView, q.tenantId(), q.createdMs(), q.holdId());
    }
    record RecoveryRetainedView(String hold_id) {}
    private static RecoveryRetainedView decodeRecoveryRetainedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryRetainedView(r.text(1));
    }
    record RecoveryRetained(String tenantId, String scope, String objectId) {}
    java.util.List<RecoveryRetainedView> list(RecoveryRetained q) {
        return db.listBound("recovery.retained", "tenant text text", GovernanceStore::decodeRecoveryRetainedView, q.tenantId(), q.scope(), q.objectId());
    }
    record RecoveryFilesView(String object_id, String content_id, String purpose, String digest, long created_ms, long bound, long shared) implements Projections.RecoveryTarget {}
    private static RecoveryFilesView decodeRecoveryFilesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryFilesView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.integer(7));
    }
    record RecoveryFiles(String tenantId, long createdMs) {}
    java.util.List<RecoveryFilesView> list(RecoveryFiles q) {
        return db.listBound("recovery.files", "tenant int", GovernanceStore::decodeRecoveryFilesView, q.tenantId(), q.createdMs());
    }
    record RecoveryEvidence(String tenantId, String category, long cutoff) {}
    java.util.List<RecoveryFilesView> list(RecoveryEvidence q) {
        return db.listBound("recovery.evidence", "tenant text int", GovernanceStore::decodeRecoveryFilesView, q.tenantId(), q.category(), q.cutoff());
    }
    record RecoveryEraseUnlinked(String tenantId, String contentId, String purpose, String digest) {}
    int write(RecoveryEraseUnlinked q) {
        return db.writeBound("recovery.eraseUnlinked", "tenant text text text", q.tenantId(), q.contentId(), q.purpose(), q.digest());
    }
    record RecoveryUncertainView(long pending) {}
    private static RecoveryUncertainView decodeRecoveryUncertainView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryUncertainView(r.integer(1));
    }
    record RecoveryUncertain(String tenantId, long nowMs) {}
    RecoveryUncertainView read(RecoveryUncertain q) {
        return db.readBound("recovery.uncertain", "tenant int", GovernanceStore::decodeRecoveryUncertainView, q.tenantId(), q.nowMs());
    }
    record RecoveryUnbind(String tenantId, String fileId, String contentId, String digest) {}
    int write(RecoveryUnbind q) {
        return db.writeBound("recovery.unbind", "tenant text text text tenant text", q.tenantId(), q.fileId(), q.contentId(), q.digest(), q.tenantId(), q.fileId());
    }
    record RecoveryErase(String tenantId, String contentId) {}
    int write(RecoveryErase q) {
        return db.writeBound("recovery.erase", "tenant text", q.tenantId(), q.contentId());
    }
    record RecoveryGc(String tenantId, String objectId, String category, String workId, String objectDigest, long removedMs) {}
    int write(RecoveryGc q) {
        return db.writeBound("recovery.gc", "tenant text text text text int", q.tenantId(), q.objectId(), q.category(), q.workId(), q.objectDigest(), q.removedMs());
    }
    record VerificationBatchesView(String batchId, long revision, long firstRow, long lastRow, long nextRow, String sheet, String fileId, long totalRows, long createdMs) {}
    private static VerificationBatchesView decodeVerificationBatchesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new VerificationBatchesView(r.text(1), r.integer(2), r.integer(3), r.integer(4), r.integer(5), r.text(6), r.optionalText(7), r.integer(8), r.integer(9));
    }
    record VerificationBatches(String tenantId, String jobId, String actor, String attemptId) {}
    java.util.List<VerificationBatchesView> list(VerificationBatches q) {
        return db.listBound("verification.batches", "tenant text text text", GovernanceStore::decodeVerificationBatchesView, q.tenantId(), q.jobId(), q.actor(), q.attemptId());
    }
    record NoticesSettingsView(long enabled, long revision, long consent, long consentRevision) {}
    private static NoticesSettingsView decodeNoticesSettingsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new NoticesSettingsView(r.integer(1), r.integer(2), r.integer(3), r.integer(4));
    }
    record NoticesSettings(String actor, String tenantId) {}
    NoticesSettingsView read(NoticesSettings q) {
        return db.readBound("notices.settings", "text tenant", GovernanceStore::decodeNoticesSettingsView, q.actor(), q.tenantId());
    }
    record QualityEvaluationView(String tenant_id, String case_id, String feedback_id, String agent_id, long version, String basis_id, String state, long revision, String actor, String job_id, String attempt_id, String content_id, String category, String decision, Long score, String sample_ref) {}
    private static QualityEvaluationView decodeQualityEvaluationView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new QualityEvaluationView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.text(7), r.integer(8), r.text(9), r.text(10), r.text(11), r.text(12), r.text(13), r.optionalText(14), r.optionalInteger(15), r.optionalText(16));
    }
    record QualityEvaluation(String tenantId, String caseId) {}
    QualityEvaluationView read(QualityEvaluation q) {
        return db.readBound("quality.evaluation", "tenant text", GovernanceStore::decodeQualityEvaluationView, q.tenantId(), q.caseId());
    }
    record QualityPlan(String tenantId, String caseId, long revision, String originKey, String operator, String sampleRef, String rule, String targetJobId, String targetAttemptId, String agentId, long version, String releaseDigest, String environmentId, long environmentRev, String modelId, long modelVer, long grantRev, long createdMs) {}
    int write(QualityPlan q) {
        return db.writeBound("quality.plan", "tenant text int text text text text text text text int text text int text int int int", q.tenantId(), q.caseId(), q.revision(), q.originKey(), q.operator(), q.sampleRef(), q.rule(), q.targetJobId(), q.targetAttemptId(), q.agentId(), q.version(), q.releaseDigest(), q.environmentId(), q.environmentRev(), q.modelId(), q.modelVer(), q.grantRev(), q.createdMs());
    }
    record QualityRunForVersionView(String tenant_id, String case_id, long revision, String origin_key, String operator, String sample_ref, String rule, String target_job_id, String target_attempt_id, String agent_id, long version, String release_digest, String environment_id, long environment_rev, String model_id, long model_ver, long grant_rev, long created_ms, String state, Long finished_ms) {}
    private static QualityRunForVersionView decodeQualityRunForVersionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new QualityRunForVersionView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.text(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.text(12), r.text(13), r.integer(14), r.text(15), r.integer(16), r.integer(17), r.integer(18), r.text(19), r.optionalInteger(20));
    }
    record QualityRunForVersion(String tenantId, String caseId, long version) {}
    QualityRunForVersionView read(QualityRunForVersion q) {
        return db.readBound("quality.runForVersion", "tenant text int", GovernanceStore::decodeQualityRunForVersionView, q.tenantId(), q.caseId(), q.version());
    }
    record QualityRuns(String tenantId, String caseId) {}
    java.util.List<QualityRunForVersionView> list(QualityRuns q) {
        return db.listBound("quality.runs", "tenant text", GovernanceStore::decodeQualityRunForVersionView, q.tenantId(), q.caseId());
    }
    record QualityComplete(String state, Long finishedMs, String tenantId, String caseId, long revision) {}
    int write(QualityComplete q) {
        return db.writeBound("quality.complete", "text int? tenant text int", q.state(), q.finishedMs(), q.tenantId(), q.caseId(), q.revision());
    }
    record TraceSearchView(String job_id) {}
    private static TraceSearchView decodeTraceSearchView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceSearchView(r.text(1));
    }
    record TraceSearch(String tenantId, String actor, String space, String kind, String value, String after) {}
    java.util.List<TraceSearchView> list(TraceSearch q) {
        return db.listBound("trace.search", "tenant text text? text text text", GovernanceStore::decodeTraceSearchView, q.tenantId(), q.actor(), q.space(), q.kind(), q.value(), q.after());
    }
    record TraceSourceView(String source_ref, String category) {}
    private static TraceSourceView decodeTraceSourceView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceSourceView(r.text(1), r.text(2));
    }
    record TraceSource(String tenantId, String owner, String traceId) {}
    TraceSourceView read(TraceSource q) {
        return db.readBound("trace.source", "tenant text text", GovernanceStore::decodeTraceSourceView, q.tenantId(), q.owner(), q.traceId());
    }
    record TraceBasisView(String submission_id, String grant_id, long grant_rev) {}
    private static TraceBasisView decodeTraceBasisView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceBasisView(r.text(1), r.text(2), r.integer(3));
    }
    record TraceBasis(String tenantId, String jobId) {}
    TraceBasisView read(TraceBasis q) {
        return db.readBound("trace.basis", "tenant text", GovernanceStore::decodeTraceBasisView, q.tenantId(), q.jobId());
    }
    record TraceAttemptsView(String attempt_id, long attempt_no, String state, String run_id, String run_state, Long started_ms, String resource_key, String origin, String model_state, String model_id, Long model_ver, Long created_ms, String phase, Long updated_ms) {}
    private static TraceAttemptsView decodeTraceAttemptsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceAttemptsView(r.text(1), r.integer(2), r.text(3), r.optionalText(4), r.optionalText(5), r.optionalInteger(6), r.optionalText(7), r.optionalText(8), r.optionalText(9), r.optionalText(10), r.optionalInteger(11), r.optionalInteger(12), r.optionalText(13), r.optionalInteger(14));
    }
    record TraceAttempts(String tenantId, String jobId) {}
    java.util.List<TraceAttemptsView> list(TraceAttempts q) {
        return db.listBound("trace.attempts", "tenant text", GovernanceStore::decodeTraceAttemptsView, q.tenantId(), q.jobId());
    }
    record TraceStepsView(String step_id, String kind, String call_id, String operation_id, String state) {}
    private static TraceStepsView decodeTraceStepsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceStepsView(r.text(1), r.text(2), r.optionalText(3), r.optionalText(4), r.text(5));
    }
    record TraceSteps(String tenantId, String jobId) {}
    java.util.List<TraceStepsView> list(TraceSteps q) {
        return db.listBound("trace.steps", "tenant text", GovernanceStore::decodeTraceStepsView, q.tenantId(), q.jobId());
    }
    record TraceAlertsView(String kind, String origin_ref, String alert_id) {}
    private static TraceAlertsView decodeTraceAlertsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceAlertsView(r.text(1), r.text(2), r.text(3));
    }
    record TraceAlerts(String tenantId, String originRefs) {}
    java.util.List<TraceAlertsView> list(TraceAlerts q) {
        return db.listBound("trace.alerts", "tenant text", GovernanceStore::decodeTraceAlertsView, q.tenantId(), q.originRefs());
    }
    record TraceIncidentsView(String incident_id, String state, String category, String trace_id, long occurred_ms) {}
    private static TraceIncidentsView decodeTraceIncidentsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceIncidentsView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5));
    }
    record TraceIncidents(String tenantId, String owner, String traceIds) {}
    java.util.List<TraceIncidentsView> list(TraceIncidents q) {
        return db.listBound("trace.incidents", "tenant text text", GovernanceStore::decodeTraceIncidentsView, q.tenantId(), q.owner(), q.traceIds());
    }
    record TraceNoticesView(String notice_id, long created_ms, long expires_ms, Long seen_ms, String inbox_state, String external_state) {}
    private static TraceNoticesView decodeTraceNoticesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceNoticesView(r.text(1), r.integer(2), r.integer(3), r.optionalInteger(4), r.optionalText(5), r.optionalText(6));
    }
    record TraceNotices(String tenantId, String incidentId, String recipient) {}
    java.util.List<TraceNoticesView> list(TraceNotices q) {
        return db.listBound("trace.notices", "tenant text text", GovernanceStore::decodeTraceNoticesView, q.tenantId(), q.incidentId(), q.recipient());
    }
    record TraceExport(String tenantId, String exportId, String actor, String jobId, String digest, long createdMs) {}
    int write(TraceExport q) {
        return db.writeBound("trace.export", "tenant text text text text int", q.tenantId(), q.exportId(), q.actor(), q.jobId(), q.digest(), q.createdMs());
    }
    record TracePending(String tenantId, String actor, String spaceId, String jobId) {}
    java.util.List<TraceSearchView> list(TracePending q) {
        return db.listBound("trace.pending", "tenant text text? text", GovernanceStore::decodeTraceSearchView, q.tenantId(), q.actor(), q.spaceId(), q.jobId());
    }
    record ReminderRouteView(String tenant_id, String receiver_ref, long enabled, long revision) {}
    private static ReminderRouteView decodeReminderRouteView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ReminderRouteView(r.text(1), r.text(2), r.integer(3), r.integer(4));
    }
    record ReminderRoute(String tenantId) {}
    ReminderRouteView read(ReminderRoute q) {
        return db.readBound("reminder.route", "tenant", GovernanceStore::decodeReminderRouteView, q.tenantId());
    }
    record ReminderSetRoute(String tenantId, String receiverRef, long enabled, long revision) {}
    int write(ReminderSetRoute q) {
        return db.writeBound("reminder.setRoute", "tenant text int int", q.tenantId(), q.receiverRef(), q.enabled(), q.revision());
    }
    record ReminderConsentView(String tenant_id, String actor, long route_revision, long enabled, long expires_ms, long revision) {}
    private static ReminderConsentView decodeReminderConsentView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ReminderConsentView(r.text(1), r.text(2), r.integer(3), r.integer(4), r.integer(5), r.integer(6));
    }
    record ReminderConsent(String tenantId, String actor) {}
    ReminderConsentView read(ReminderConsent q) {
        return db.readBound("reminder.consent", "tenant text", GovernanceStore::decodeReminderConsentView, q.tenantId(), q.actor());
    }
    record ReminderSetConsent(String tenantId, String actor, long routeRevision, long enabled, long expiresMs, long revision) {}
    int write(ReminderSetConsent q) {
        return db.writeBound("reminder.setConsent", "tenant text int int int int", q.tenantId(), q.actor(), q.routeRevision(), q.enabled(), q.expiresMs(), q.revision());
    }
    record ReminderItemView(String tenant_id, String notice_id, String delivery_id, String recipient, String receiver_ref, long route_revision, long consent_revision, String state, long created_ms, Long checked_ms, Long delivered_ms) {}
    private static ReminderItemView decodeReminderItemView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ReminderItemView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.integer(6), r.integer(7), r.text(8), r.integer(9), r.optionalInteger(10), r.optionalInteger(11));
    }
    record ReminderItem(String tenantId, String noticeId, String recipient) {}
    ReminderItemView read(ReminderItem q) {
        return db.readBound("reminder.item", "tenant text text", GovernanceStore::decodeReminderItemView, q.tenantId(), q.noticeId(), q.recipient());
    }
    record ReminderPrepare(String tenantId, String noticeId, String deliveryId, String recipient, String receiverRef, long routeRevision, long consentRevision, long createdMs) {}
    int write(ReminderPrepare q) {
        return db.writeBound("reminder.prepare", "tenant text text text text int int int", q.tenantId(), q.noticeId(), q.deliveryId(), q.recipient(), q.receiverRef(), q.routeRevision(), q.consentRevision(), q.createdMs());
    }
    record ReminderClaim(String tenantId, String noticeId) {}
    int write(ReminderClaim q) {
        return db.writeBound("reminder.claim", "tenant text", q.tenantId(), q.noticeId());
    }
    record ReminderObserve(String state, Long checkedMs, Long deliveredMs, String tenantId, String noticeId, String deliveryId) {}
    int write(ReminderObserve q) {
        return db.writeBound("reminder.observe", "text int? int? tenant text text", q.state(), q.checkedMs(), q.deliveredMs(), q.tenantId(), q.noticeId(), q.deliveryId());
    }
    record ReminderPendingView(String notice_id) {}
    private static ReminderPendingView decodeReminderPendingView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ReminderPendingView(r.text(1));
    }
    record ReminderPending(String tenantId, String recipient, long expiresMs) {}
    java.util.List<ReminderPendingView> list(ReminderPending q) {
        return db.listBound("reminder.pending", "tenant text int", GovernanceStore::decodeReminderPendingView, q.tenantId(), q.recipient(), q.expiresMs());
    }
    record TraceChargeView(String origin_key, String purpose, long reserved_ms) {}
    private static TraceChargeView decodeTraceChargeView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceChargeView(r.text(1), r.text(2), r.integer(3));
    }
    record TraceCharge(String tenantId, String origin, String reference) {}
    TraceChargeView read(TraceCharge q) {
        return db.readBound("trace.charge", "tenant text? tenant text?", GovernanceStore::decodeTraceChargeView, q.tenantId(), q.origin(), q.tenantId(), q.reference());
    }
    record TraceExecutionOwnerView(String job_id, String attempt_id) {}
    private static TraceExecutionOwnerView decodeTraceExecutionOwnerView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceExecutionOwnerView(r.text(1), r.text(2));
    }
    record TraceExecutionOwner(String tenantId, String origin) {}
    java.util.List<TraceExecutionOwnerView> list(TraceExecutionOwner q) {
        return db.listBound("trace.executionOwner", "tenant text", GovernanceStore::decodeTraceExecutionOwnerView, q.tenantId(), q.origin());
    }
    record TraceToolOwnerView(String step_id, String operation_id) {}
    private static TraceToolOwnerView decodeTraceToolOwnerView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceToolOwnerView(r.text(1), r.optionalText(2));
    }
    record TraceToolOwner(String tenantId, String callId, String jobId) {}
    TraceToolOwnerView read(TraceToolOwner q) {
        return db.readBound("trace.toolOwner", "tenant text text", GovernanceStore::decodeTraceToolOwnerView, q.tenantId(), q.callId(), q.jobId());
    }
    record TraceSentAttemptView(String attempt_id) {}
    private static TraceSentAttemptView decodeTraceSentAttemptView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TraceSentAttemptView(r.text(1));
    }
    record TraceSentAttempt(String tenantId, String job, long sent) {}
    java.util.List<TraceSentAttemptView> list(TraceSentAttempt q) {
        return db.listBound("trace.sentAttempt", "tenant text int", GovernanceStore::decodeTraceSentAttemptView, q.tenantId(), q.job(), q.sent());
    }
    record TraceCitationOwners(String tenantId, String actor, String spaceId, String jobIds) {}
    java.util.List<TraceSearchView> list(TraceCitationOwners q) {
        return db.listBound("trace.citationOwners", "text tenant text text", GovernanceStore::decodeTraceSearchView, q.jobIds(), q.tenantId(), q.actor(), q.spaceId());
    }
    record LogReadView(String traceId, long occurredMs, String category, String state) {}
    private static LogReadView decodeLogReadView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new LogReadView(r.text(1), r.integer(2), r.text(3), r.text(4));
    }
    record LogRead(String tenantId, long occurredMs) {}
    java.util.List<LogReadView> list(LogRead q) {
        return db.listBound("log.read", "tenant int", GovernanceStore::decodeLogReadView, q.tenantId(), q.occurredMs());
    }
    record LogReadAt(String tenantId, long occurredMs) {}
    java.util.List<LogReadView> list(LogReadAt q) {
        return db.listBound("log.readAt", "tenant int", GovernanceStore::decodeLogReadView, q.tenantId(), q.occurredMs());
    }
    record LogExport(String tenantId, String traceId) {}
    LogReadView read(LogExport q) {
        return db.readBound("log.export", "tenant text", GovernanceStore::decodeLogReadView, q.tenantId(), q.traceId());
    }
}
