// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class CatalogopsStore {
    private final BoundStatements db;
    CatalogopsStore(BoundStatements db) { this.db = db; }
    record CatalogOpsPendingView(String capability_id, long source_revision, String source_digest, long revision, String title, String reason, String kind, long version, String resource_id, String delivery_mode, String reference_id, long reference_version) {}
    private static CatalogOpsPendingView decodeCatalogOpsPendingView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogOpsPendingView(r.text(1), r.integer(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.text(7), r.integer(8), r.text(9), r.text(10), r.text(11), r.integer(12));
    }
    record CatalogOpsPending(String tenantId, String spaceId, String person, long mine, String kind, String after) {}
    java.util.List<CatalogOpsPendingView> list(CatalogOpsPending q) {
        return db.listBound("catalogOps.pending", "tenant text text text int text text text", CatalogopsStore::decodeCatalogOpsPendingView, q.tenantId(), q.spaceId(), q.spaceId(), q.person(), q.mine(), q.kind(), q.kind(), q.after());
    }
    record CatalogOpsFeedbackView(String requirement_id, String kind, long revision, String target_hash, String reason) {}
    private static CatalogOpsFeedbackView decodeCatalogOpsFeedbackView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogOpsFeedbackView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5));
    }
    record CatalogOpsFeedback(String tenantId, String spaceId, String actor, String creationId, String planId) {}
    java.util.List<CatalogOpsFeedbackView> list(CatalogOpsFeedback q) {
        return db.listBound("catalogOps.feedback", "tenant text text text text", CatalogopsStore::decodeCatalogOpsFeedbackView, q.tenantId(), q.spaceId(), q.actor(), q.creationId(), q.planId());
    }
    record CatalogOpsRecord(String tenantId, String spaceId, String actor, String creationId, String planId, String requirementId, String kind, long revision, String targetHash, String reason, long createdMs) {}
    int write(CatalogOpsRecord q) {
        return db.writeBound("catalogOps.record", "tenant text text text text text text int text text int", q.tenantId(), q.spaceId(), q.actor(), q.creationId(), q.planId(), q.requirementId(), q.kind(), q.revision(), q.targetHash(), q.reason(), q.createdMs());
    }
    record CatalogOpsChangesView(String tenant_id, String space_id, long sequence, String kind, String capability_id, String term, long revision, long changed_ms) {}
    private static CatalogOpsChangesView decodeCatalogOpsChangesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogOpsChangesView(r.text(1), r.text(2), r.integer(3), r.text(4), r.optionalText(5), r.optionalText(6), r.integer(7), r.integer(8));
    }
    record CatalogOpsChanges(String tenantId, String spaceId, long after, long take) {}
    java.util.List<CatalogOpsChangesView> list(CatalogOpsChanges q) {
        return db.listBound("catalogOps.changes", "tenant text int limit", CatalogopsStore::decodeCatalogOpsChangesView, q.tenantId(), q.spaceId(), q.after(), q.take());
    }
    record CatalogOpsWatermarkView(long sequence) {}
    private static CatalogOpsWatermarkView decodeCatalogOpsWatermarkView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogOpsWatermarkView(r.integer(1));
    }
    record CatalogOpsWatermark(String tenantId, String spaceId) {}
    CatalogOpsWatermarkView read(CatalogOpsWatermark q) {
        return db.readBound("catalogOps.watermark", "tenant text", CatalogopsStore::decodeCatalogOpsWatermarkView, q.tenantId(), q.spaceId());
    }
    record CatalogOpsNotify(String tenantId, String spaceId, long sequence, String kind, String capabilityId, String term, long revision, long changedMs) {}
    int write(CatalogOpsNotify q) {
        return db.writeBound("catalogOps.notify", "tenant text int text text? text? int int", q.tenantId(), q.spaceId(), q.sequence(), q.kind(), q.capabilityId(), q.term(), q.revision(), q.changedMs());
    }
    record CatalogOpsTermView(String definition, String state, long revision) {}
    private static CatalogOpsTermView decodeCatalogOpsTermView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogOpsTermView(r.text(1), r.text(2), r.integer(3));
    }
    record CatalogOpsTerm(String tenantId, String spaceId, String term) {}
    CatalogOpsTermView read(CatalogOpsTerm q) {
        return db.readBound("catalogOps.term", "tenant text text", CatalogopsStore::decodeCatalogOpsTermView, q.tenantId(), q.spaceId(), q.term());
    }
    record CatalogOpsTermsView(String space_id, String term, String definition, String state, long revision, long ambiguous) {}
    private static CatalogOpsTermsView decodeCatalogOpsTermsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogOpsTermsView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6));
    }
    record CatalogOpsTerms(String tenantId, String spaceId, long activeOnly, String afterTerm, String afterSpace, long take) {}
    java.util.List<CatalogOpsTermsView> list(CatalogOpsTerms q) {
        return db.listBound("catalogOps.terms", "text tenant text int text text limit", CatalogopsStore::decodeCatalogOpsTermsView, q.spaceId(), q.tenantId(), q.spaceId(), q.activeOnly(), q.afterTerm(), q.afterSpace(), q.take());
    }
    record CatalogOpsInsertTerm(String tenantId, String spaceId, String term, String definition, String actor, String reason, long changedMs) {}
    int write(CatalogOpsInsertTerm q) {
        return db.writeBound("catalogOps.insertTerm", "tenant text text text text text int", q.tenantId(), q.spaceId(), q.term(), q.definition(), q.actor(), q.reason(), q.changedMs());
    }
    record CatalogOpsUpdateTerm(String tenantId, String spaceId, String term, long expectedRevision, String state, String definition, String actor, String reason, long changedMs) {}
    int write(CatalogOpsUpdateTerm q) {
        return db.writeBound("catalogOps.updateTerm", "text text text text int tenant text text int", q.definition(), q.state(), q.actor(), q.reason(), q.changedMs(), q.tenantId(), q.spaceId(), q.term(), q.expectedRevision());
    }
    record CatalogOpsDescriptionView(String source_digest, long source_revision, long revision, String state, String title, String proposer, String reason, String decision_reason) {}
    private static CatalogOpsDescriptionView decodeCatalogOpsDescriptionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogOpsDescriptionView(r.text(1), r.integer(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.text(7), r.optionalText(8));
    }
    record CatalogOpsDescription(String tenantId, String spaceId, String capabilityId) {}
    CatalogOpsDescriptionView read(CatalogOpsDescription q) {
        return db.readBound("catalogOps.description", "tenant text text", CatalogopsStore::decodeCatalogOpsDescriptionView, q.tenantId(), q.spaceId(), q.capabilityId());
    }
    record CatalogOpsApprovedView(String title, long revision) {}
    private static CatalogOpsApprovedView decodeCatalogOpsApprovedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogOpsApprovedView(r.text(1), r.integer(2));
    }
    record CatalogOpsApproved(String tenantId, String spaceId, String capabilityId, String digest) {}
    CatalogOpsApprovedView read(CatalogOpsApproved q) {
        return db.readBound("catalogOps.approved", "tenant text text text", CatalogopsStore::decodeCatalogOpsApprovedView, q.tenantId(), q.spaceId(), q.capabilityId(), q.digest());
    }
    record CatalogOpsPropose(String tenantId, String spaceId, String capabilityId, String digest, long sourceRevision, long revision, String title, String actor, String reason, long proposedMs) {}
    int write(CatalogOpsPropose q) {
        return db.writeBound("catalogOps.propose", "tenant text text text int int text text text int", q.tenantId(), q.spaceId(), q.capabilityId(), q.digest(), q.sourceRevision(), q.revision(), q.title(), q.actor(), q.reason(), q.proposedMs());
    }
    record CatalogOpsDecide(String tenantId, String spaceId, String capabilityId, String digest, long sourceRevision, long expectedRevision, String state, String actor, String reason, long decidedMs) {}
    int write(CatalogOpsDecide q) {
        return db.writeBound("catalogOps.decide", "text text text int tenant text text text int int text", q.state(), q.actor(), q.reason(), q.decidedMs(), q.tenantId(), q.spaceId(), q.capabilityId(), q.digest(), q.sourceRevision(), q.expectedRevision(), q.actor());
    }
}
