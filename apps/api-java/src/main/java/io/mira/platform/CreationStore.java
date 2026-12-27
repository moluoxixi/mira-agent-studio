// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class CreationStore {
    private final BoundStatements db;
    CreationStore(BoundStatements db) { this.db = db; }
    record CreationGetView(long revision, String kind, String phase, String content_id, Long batch, String origin_key, String billing, Long max_e8, Long send_deadline, String delivery, String response_id, Long amount_e8) {}
    private static CreationGetView decodeCreationGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CreationGetView(r.integer(1), r.text(2), r.text(3), r.text(4), r.optionalInteger(5), r.optionalText(6), r.optionalText(7), r.optionalInteger(8), r.optionalInteger(9), r.optionalText(10), r.optionalText(11), r.optionalInteger(12));
    }
    record CreationGet(String tenantId, String spaceId, String actor, String creationId, long identityEpoch, long membershipEpoch) {}
    CreationGetView read(CreationGet q) {
        return db.readBound("creation.get", "tenant text text text int int", CreationStore::decodeCreationGetView, q.tenantId(), q.spaceId(), q.actor(), q.creationId(), q.identityEpoch(), q.membershipEpoch());
    }
    record CreationModelView(long context_limit, String target_ref) {}
    private static CreationModelView decodeCreationModelView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CreationModelView(r.integer(1), r.text(2));
    }
    record CreationModel(String tenantId, String modelId, long modelVersion) {}
    CreationModelView read(CreationModel q) {
        return db.readBound("creation.model", "tenant text int", CreationStore::decodeCreationModelView, q.tenantId(), q.modelId(), q.modelVersion());
    }
    record CreationPendingView(String origin_key, String state, Long send_deadline) {}
    private static CreationPendingView decodeCreationPendingView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CreationPendingView(r.text(1), r.text(2), r.optionalInteger(3));
    }
    record CreationPending(String tenantId, String spaceId, String actor, String agentId, String draftId) {}
    CreationPendingView read(CreationPending q) {
        return db.readBound("creation.pending", "tenant text text text? text", CreationStore::decodeCreationPendingView, q.tenantId(), q.spaceId(), q.actor(), q.agentId(), q.draftId());
    }
    record CreationAppend(String tenantId, String spaceId, String actor, String creationId, long expectedRevision, long identityEpoch, long membershipEpoch, String kind, String phase, String contentId, String draftId, Long batch, String origin, long changedMs) {}
    int write(CreationAppend q) {
        return db.writeBound("creation.append", "tenant text text text int int int text text text text? int? text? int tenant text text int int text int int tenant text text text", q.tenantId(), q.spaceId(), q.actor(), q.creationId(), q.expectedRevision(), q.identityEpoch(), q.membershipEpoch(), q.kind(), q.phase(), q.contentId(), q.draftId(), q.batch(), q.origin(), q.changedMs(), q.tenantId(), q.spaceId(), q.actor(), q.membershipEpoch(), q.expectedRevision(), q.kind(), q.identityEpoch(), q.membershipEpoch(), q.tenantId(), q.spaceId(), q.actor(), q.creationId());
    }
    record CreationDependencyView(String tenant_id, String space_id, String dependency_id, String author, long author_epoch, long author_membership, String creation_id, long creation_revision, long draft_revision, String plan_id, String requirement_id, long requirement_revision, String kind, String assignee, long assignee_epoch, long assignee_membership, String scope_ref, String scope_digest, long revision, String phase, String result_ref, String reason, Long accepted_revision, Long accepted_draft, long changed_ms) {}
    private static CreationDependencyView decodeCreationDependencyView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CreationDependencyView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.text(7), r.integer(8), r.integer(9), r.text(10), r.text(11), r.integer(12), r.text(13), r.text(14), r.integer(15), r.integer(16), r.text(17), r.text(18), r.integer(19), r.text(20), r.optionalText(21), r.optionalText(22), r.optionalInteger(23), r.optionalInteger(24), r.integer(25));
    }
    record CreationDependency(String tenantId, String spaceId, String dependencyId) {}
    CreationDependencyView read(CreationDependency q) {
        return db.readBound("creation.dependency", "tenant text text", CreationStore::decodeCreationDependencyView, q.tenantId(), q.spaceId(), q.dependencyId());
    }
    record CreationAssign(String tenantId, String spaceId, String dependencyId, String author, long authorEpoch, long authorMembership, String creationId, long creationRevision, long draftRevision, String planId, String requirementId, long requirementRevision, String kind, String assignee, long assigneeEpoch, long assigneeMembership, String scopeRef, String scopeDigest, long changedMs) {}
    int write(CreationAssign q) {
        return db.writeBound("creation.assign", "tenant text text text int int text int int text text int text text int int text text int", q.tenantId(), q.spaceId(), q.dependencyId(), q.author(), q.authorEpoch(), q.authorMembership(), q.creationId(), q.creationRevision(), q.draftRevision(), q.planId(), q.requirementId(), q.requirementRevision(), q.kind(), q.assignee(), q.assigneeEpoch(), q.assigneeMembership(), q.scopeRef(), q.scopeDigest(), q.changedMs());
    }
    record CreationAssigneePageView(String dependency_id, long revision, String phase, String kind, String author) {}
    private static CreationAssigneePageView decodeCreationAssigneePageView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CreationAssigneePageView(r.text(1), r.integer(2), r.text(3), r.text(4), r.text(5));
    }
    record CreationAssigneePage(String tenantId, String spaceId, String assignee, long identityEpoch, long membershipEpoch, String afterId) {}
    java.util.List<CreationAssigneePageView> list(CreationAssigneePage q) {
        return db.listBound("creation.assigneePage", "tenant text text int int text", CreationStore::decodeCreationAssigneePageView, q.tenantId(), q.spaceId(), q.assignee(), q.identityEpoch(), q.membershipEpoch(), q.afterId());
    }
    record CreationAuthorPage(String tenantId, String spaceId, String author, String creationId, long identityEpoch, long membershipEpoch, String afterId) {}
    java.util.List<CreationAssigneePageView> list(CreationAuthorPage q) {
        return db.listBound("creation.authorPage", "tenant text text text int int text", CreationStore::decodeCreationAssigneePageView, q.tenantId(), q.spaceId(), q.author(), q.creationId(), q.identityEpoch(), q.membershipEpoch(), q.afterId());
    }
    record CreationOpenGapsView(String requirement_id, String kind) {}
    private static CreationOpenGapsView decodeCreationOpenGapsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CreationOpenGapsView(r.text(1), r.text(2));
    }
    record CreationOpenGaps(String tenantId, String spaceId, String author, String creationId, String planId) {}
    java.util.List<CreationOpenGapsView> list(CreationOpenGaps q) {
        return db.listBound("creation.openGaps", "tenant text text text text", CreationStore::decodeCreationOpenGapsView, q.tenantId(), q.spaceId(), q.author(), q.creationId(), q.planId());
    }
    record CreationOpenDependencyView(String dependency_id) {}
    private static CreationOpenDependencyView decodeCreationOpenDependencyView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CreationOpenDependencyView(r.text(1));
    }
    record CreationOpenDependency(String tenantId, String spaceId, String author, String creationId, String planId, String requirementId, String kind) {}
    CreationOpenDependencyView read(CreationOpenDependency q) {
        return db.readBound("creation.openDependency", "tenant text text text text text text", CreationStore::decodeCreationOpenDependencyView, q.tenantId(), q.spaceId(), q.author(), q.creationId(), q.planId(), q.requirementId(), q.kind());
    }
    record CreationAdoptionsView(Long accepted_revision, Long accepted_draft) {}
    private static CreationAdoptionsView decodeCreationAdoptionsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CreationAdoptionsView(r.optionalInteger(1), r.optionalInteger(2));
    }
    record CreationAdoptions(String tenantId, String spaceId, String author, String creationId, String planId) {}
    java.util.List<CreationAdoptionsView> list(CreationAdoptions q) {
        return db.listBound("creation.adoptions", "tenant text text text text", CreationStore::decodeCreationAdoptionsView, q.tenantId(), q.spaceId(), q.author(), q.creationId(), q.planId());
    }
    record CreationConfirmedView(String result_ref, String content_id) {}
    private static CreationConfirmedView decodeCreationConfirmedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CreationConfirmedView(r.optionalText(1), r.text(2));
    }
    record CreationConfirmed(String tenantId, String spaceId, String actor, String creationId, long identityEpoch, long membershipEpoch, String requirementId, String kind) {}
    CreationConfirmedView read(CreationConfirmed q) {
        return db.readBound("creation.confirmed", "tenant text text text int int text text", CreationStore::decodeCreationConfirmedView, q.tenantId(), q.spaceId(), q.actor(), q.creationId(), q.identityEpoch(), q.membershipEpoch(), q.requirementId(), q.kind());
    }
    record CreationAdvance(String phase, String resultRef, String reason, Long acceptedRevision, Long acceptedDraft, long changedMs, String tenantId, String spaceId, String dependencyId, long revision) {}
    int write(CreationAdvance q) {
        return db.writeBound("creation.advance", "text text? text? int? int? int tenant text text int", q.phase(), q.resultRef(), q.reason(), q.acceptedRevision(), q.acceptedDraft(), q.changedMs(), q.tenantId(), q.spaceId(), q.dependencyId(), q.revision());
    }
    record MatchingLatestView(long requirement_revision, String plan_id, long creation_revision, long draft_revision, String content_id) {}
    private static MatchingLatestView decodeMatchingLatestView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new MatchingLatestView(r.integer(1), r.text(2), r.integer(3), r.integer(4), r.text(5));
    }
    record MatchingLatest(String tenantId, String spaceId, String actor, String creationId, long identityEpoch, long membershipEpoch) {}
    MatchingLatestView read(MatchingLatest q) {
        return db.readBound("matching.latest", "tenant text text text int int", CreationStore::decodeMatchingLatestView, q.tenantId(), q.spaceId(), q.actor(), q.creationId(), q.identityEpoch(), q.membershipEpoch());
    }
    record MatchingRecord(String tenantId, String spaceId, String actor, String creationId, long identityEpoch, long membershipEpoch, long requirementRevision, String planId, long creationRevision, long draftRevision, String contentId, long createdMs) {}
    int write(MatchingRecord q) {
        return db.writeBound("matching.record", "tenant text text text int int int text int int text int", q.tenantId(), q.spaceId(), q.actor(), q.creationId(), q.identityEpoch(), q.membershipEpoch(), q.requirementRevision(), q.planId(), q.creationRevision(), q.draftRevision(), q.contentId(), q.createdMs());
    }
    record MatchingDraftView(String creation_id, long creation_revision, long requirement_revision, String plan_id, long draft_revision, long identity_epoch, long membership_epoch, String content_id) {}
    private static MatchingDraftView decodeMatchingDraftView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new MatchingDraftView(r.text(1), r.integer(2), r.integer(3), r.text(4), r.integer(5), r.integer(6), r.integer(7), r.text(8));
    }
    record MatchingDraft(String tenantId, String spaceId, String actor, String draftId) {}
    MatchingDraftView read(MatchingDraft q) {
        return db.readBound("matching.draft", "tenant text text text", CreationStore::decodeMatchingDraftView, q.tenantId(), q.spaceId(), q.actor(), q.draftId());
    }
}
