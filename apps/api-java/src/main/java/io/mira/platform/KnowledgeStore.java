// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class KnowledgeStore {
    private final BoundStatements db;
    KnowledgeStore(BoundStatements db) { this.db = db; }
    record KbPackage(String provider, String digest, long installedMs) {}
    int write(KbPackage q) {
        return db.writeBound("kb.package", "text text int", q.provider(), q.digest(), q.installedMs());
    }
    record KbTest(String tenantId, String runId, String provider, String packageDigest, String sourceId, String sourceDigest, long expectedRevision, String actor, String spaceId, long membershipEpoch, long grantRev, long expiresMs) {}
    int write(KbTest q) {
        return db.writeBound("kb.test", "tenant text text text text text int text text int int int", q.tenantId(), q.runId(), q.provider(), q.packageDigest(), q.sourceId(), q.sourceDigest(), q.expectedRevision(), q.actor(), q.spaceId(), q.membershipEpoch(), q.grantRev(), q.expiresMs());
    }
    record KbProofView(String tenant_id, String run_id, String provider, String package_digest, String source_id, String source_digest, long expected_revision, String actor, String space_id, long membership_epoch, long grant_rev, long expires_ms, Long used_ms) {}
    private static KbProofView decodeKbProofView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new KbProofView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.text(8), r.text(9), r.integer(10), r.integer(11), r.integer(12), r.optionalInteger(13));
    }
    record KbProof(String tenantId, String runId, String actor, String spaceId, long expectedRevision, long expiresMs) {}
    KbProofView read(KbProof q) {
        return db.readBound("kb.proof", "tenant text text text int int", KnowledgeStore::decodeKbProofView, q.tenantId(), q.runId(), q.actor(), q.spaceId(), q.expectedRevision(), q.expiresMs());
    }
    record KbConsume(Long usedMs, String tenantId, String runId) {}
    int write(KbConsume q) {
        return db.writeBound("kb.consume", "int? tenant text", q.usedMs(), q.tenantId(), q.runId());
    }
    record KbBindingView(String tenant_id, String binding_id, String source_id, String source_identity, String source_digest, long revision, String connection_id, long conn_rev, String verification_id, String state) {}
    private static KbBindingView decodeKbBindingView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new KbBindingView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.integer(6), r.text(7), r.integer(8), r.text(9), r.text(10));
    }
    record KbBinding(String tenantId) {}
    KbBindingView read(KbBinding q) {
        return db.readBound("kb.binding", "tenant", KnowledgeStore::decodeKbBindingView, q.tenantId());
    }
    record KbCreate(String tenantId, String bindingId, String sourceId, String sourceIdentity, String sourceDigest, String connectionId, long connRev, String verificationId) {}
    int write(KbCreate q) {
        return db.writeBound("kb.create", "tenant text text text text text int text", q.tenantId(), q.bindingId(), q.sourceId(), q.sourceIdentity(), q.sourceDigest(), q.connectionId(), q.connRev(), q.verificationId());
    }
    record KbRepair(String sourceId, String sourceDigest, String connectionId, long connRev, String verificationId, String tenantId, String sourceIdentity, long revision) {}
    int write(KbRepair q) {
        return db.writeBound("kb.repair", "text text text int text tenant text int", q.sourceId(), q.sourceDigest(), q.connectionId(), q.connRev(), q.verificationId(), q.tenantId(), q.sourceIdentity(), q.revision());
    }
    record KbDisable(String tenantId, long revision) {}
    int write(KbDisable q) {
        return db.writeBound("kb.disable", "tenant int", q.tenantId(), q.revision());
    }
    record KbScope(String tenantId, String bindingId, long revision, String spaceId, long expiresMs) {}
    int write(KbScope q) {
        return db.writeBound("kb.scope", "tenant text int text int", q.tenantId(), q.bindingId(), q.revision(), q.spaceId(), q.expiresMs());
    }
    record KbAuthorize(String tenantId, String bindingId, long revision, String spaceId, String action) {}
    int write(KbAuthorize q) {
        return db.writeBound("kb.authorize", "tenant text int text text", q.tenantId(), q.bindingId(), q.revision(), q.spaceId(), q.action());
    }
    record KbAllowView(long present) {}
    private static KbAllowView decodeKbAllowView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new KbAllowView(r.integer(1));
    }
    record KbAllow(String tenantId, String bindingId, long revision, String spaceId, String action, long expiresMs) {}
    KbAllowView read(KbAllow q) {
        return db.readBound("kb.allow", "tenant text? int text text int", KnowledgeStore::decodeKbAllowView, q.tenantId(), q.bindingId(), q.revision(), q.spaceId(), q.action(), q.expiresMs());
    }
    record KbEvent(String tenantId, String bindingId, long revision, String actor, String action, long occurredMs) {}
    int write(KbEvent q) {
        return db.writeBound("kb.event", "tenant text int text text int", q.tenantId(), q.bindingId(), q.revision(), q.actor(), q.action(), q.occurredMs());
    }
    record KbUse(String tenantId, String useId, String actor, String spaceId, long membershipEpoch, String action, String sourceId, String sourceDigest, long revision, long grantRev, long createdMs) {}
    int write(KbUse q) {
        return db.writeBound("kb.use", "tenant text text text int text text text int int int", q.tenantId(), q.useId(), q.actor(), q.spaceId(), q.membershipEpoch(), q.action(), q.sourceId(), q.sourceDigest(), q.revision(), q.grantRev(), q.createdMs());
    }
    record KbFinish(String state, String resultId, String tenantId, String useId) {}
    int write(KbFinish q) {
        return db.writeBound("kb.finish", "text text? tenant text", q.state(), q.resultId(), q.tenantId(), q.useId());
    }
    record KbReadView(String tenant_id, String use_id, String actor, String space_id, long membership_epoch, String action, String source_id, String source_digest, long revision, long grant_rev, String state, String result_id, long created_ms) implements Projections.StoredAsset {}
    private static KbReadView decodeKbReadView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new KbReadView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.text(7), r.text(8), r.integer(9), r.integer(10), r.text(11), r.optionalText(12), r.integer(13));
    }
    record KbRead(String tenantId, String useId, String actor, String spaceId) {}
    KbReadView read(KbRead q) {
        return db.readBound("kb.read", "tenant text text text", KnowledgeStore::decodeKbReadView, q.tenantId(), q.useId(), q.actor(), q.spaceId());
    }
    record KbSnapshot(String tenantId, String citationId, String useId, String contentId, String digest) {}
    int write(KbSnapshot q) {
        return db.writeBound("kb.snapshot", "tenant text text text text", q.tenantId(), q.citationId(), q.useId(), q.contentId(), q.digest());
    }
    record KbCiteView(String tenant_id, String use_id, String actor, String space_id, long membership_epoch, String action, String source_id, String source_digest, long revision, long grant_rev, String state, String result_id, long created_ms, String content_id, String digest) implements Projections.StoredAsset {}
    private static KbCiteView decodeKbCiteView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new KbCiteView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.text(7), r.text(8), r.integer(9), r.integer(10), r.text(11), r.optionalText(12), r.integer(13), r.text(14), r.text(15));
    }
    record KbCite(String tenantId, String citationId, String actor, String spaceId) {}
    KbCiteView read(KbCite q) {
        return db.readBound("kb.cite", "tenant text text text", KnowledgeStore::decodeKbCiteView, q.tenantId(), q.citationId(), q.actor(), q.spaceId());
    }
    record KbLineage(String tenantId, String citationId, String subjectKind, String subjectId, long createdMs) {}
    int write(KbLineage q) {
        return db.writeBound("kb.lineage", "tenant text text text int", q.tenantId(), q.citationId(), q.subjectKind(), q.subjectId(), q.createdMs());
    }
    record KbFolder(String tenantId, String bindingId, String folderId) {}
    int write(KbFolder q) {
        return db.writeBound("kb.folder", "tenant text text", q.tenantId(), q.bindingId(), q.folderId());
    }
    record KbDoc(String tenantId, String docId, String folderId, String remoteDigest) {}
    int write(KbDoc q) {
        return db.writeBound("kb.doc", "tenant text text? text", q.tenantId(), q.docId(), q.folderId(), q.remoteDigest());
    }
    record KbPage(String tenantId, String docId, String docVer, String contentId, long createdMs) {}
    int write(KbPage q) {
        return db.writeBound("kb.page", "tenant text text text int", q.tenantId(), q.docId(), q.docVer(), q.contentId(), q.createdMs());
    }
    record KbVersion(String tenantId, String docId, String docVer) {}
    KbAllowView read(KbVersion q) {
        return db.readBound("kb.version", "tenant text text", KnowledgeStore::decodeKbAllowView, q.tenantId(), q.docId(), q.docVer());
    }
    record KbIssue(String tenantId, String docId, String docVer, String spaceId, String actor, long issuedMs) {}
    int write(KbIssue q) {
        return db.writeBound("kb.issue", "tenant text text text text int", q.tenantId(), q.docId(), q.docVer(), q.spaceId(), q.actor(), q.issuedMs());
    }
    record KbUnissue(Long revokedMs, String tenantId, String docId, String docVer, String spaceId) {}
    int write(KbUnissue q) {
        return db.writeBound("kb.unissue", "int? tenant text text text", q.revokedMs(), q.tenantId(), q.docId(), q.docVer(), q.spaceId());
    }
    record RecoveryKnowledgeView(String object_id, String content_id, String purpose, String digest, long created_ms, long bound, long shared) implements Projections.RecoveryTarget {}
    private static RecoveryKnowledgeView decodeRecoveryKnowledgeView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryKnowledgeView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.integer(7));
    }
    record RecoveryKnowledge(String tenantId, String category, long cutoff) {}
    java.util.List<RecoveryKnowledgeView> list(RecoveryKnowledge q) {
        return db.listBound("recovery.knowledge", "tenant text int", KnowledgeStore::decodeRecoveryKnowledgeView, q.tenantId(), q.category(), q.cutoff());
    }
    record KbChatSourcesView(String citation_id) {}
    private static KbChatSourcesView decodeKbChatSourcesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new KbChatSourcesView(r.text(1));
    }
    record KbChatSources(String tenantId, String jobIds) {}
    java.util.List<KbChatSourcesView> list(KbChatSources q) {
        return db.listBound("kb.chatSources", "tenant text", KnowledgeStore::decodeKbChatSourcesView, q.tenantId(), q.jobIds());
    }
    record KbCitesView(String citation_id, String content_id, String digest, long revision, String source_id, String source_digest, long membership_epoch, long grant_rev, String subject_id) implements Projections.StoredAsset {}
    private static KbCitesView decodeKbCitesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new KbCitesView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.integer(7), r.integer(8), r.optionalText(9));
    }
    record KbCites(String tenantId, String actor, String spaceId, String citationIds) {}
    java.util.List<KbCitesView> list(KbCites q) {
        return db.listBound("kb.cites", "tenant text text text", KnowledgeStore::decodeKbCitesView, q.tenantId(), q.actor(), q.spaceId(), q.citationIds());
    }
    record KbInterrupted(String tenantId) {}
    int write(KbInterrupted q) {
        return db.writeBound("kb.interrupted", "tenant", q.tenantId());
    }
    record IndexKnowledgeView(long position, String space_id, long expires_ms, String binding_id, long revision, String source_id, String source_digest) {}
    private static IndexKnowledgeView decodeIndexKnowledgeView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexKnowledgeView(r.integer(1), r.text(2), r.integer(3), r.text(4), r.integer(5), r.text(6), r.text(7));
    }
    record IndexKnowledge(String tenantId, long after) {}
    java.util.List<IndexKnowledgeView> list(IndexKnowledge q) {
        return db.listBound("index.knowledge", "tenant int", KnowledgeStore::decodeIndexKnowledgeView, q.tenantId(), q.after());
    }
    record KbTraceJobsView(String actor, String space_id, String job_id) {}
    private static KbTraceJobsView decodeKbTraceJobsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new KbTraceJobsView(r.text(1), r.text(2), r.text(3));
    }
    record KbTraceJobs(String tenantId, String useId, String after, long take) {}
    java.util.List<KbTraceJobsView> list(KbTraceJobs q) {
        return db.listBound("kb.traceJobs", "tenant text text tenant text limit", KnowledgeStore::decodeKbTraceJobsView, q.tenantId(), q.useId(), q.after(), q.tenantId(), q.useId(), q.take());
    }
}
