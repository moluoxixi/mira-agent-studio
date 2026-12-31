// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.authoring;

import io.mira.platform.core.BoundStatements;

final class SitesStore {
    private final BoundStatements db;
    SitesStore(BoundStatements db) { this.db = db; }
    record SitesStart(String tenantId, String spaceId, String siteId, String author, long identityEpoch, long membershipEpoch) {}
    int write(SitesStart q) {
        return db.writeBound("sites.start", "tenant text text text int int", q.tenantId(), q.spaceId(), q.siteId(), q.author(), q.identityEpoch(), q.membershipEpoch());
    }
    record SitesGetView(String tenant_id, String space_id, String site_id, String author, long identity_epoch, long membership_epoch, long revision, long current_version, Long preview_version, Long live_version, String state) {}
    private static SitesGetView decodeSitesGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SitesGetView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.integer(7), r.integer(8), r.optionalInteger(9), r.optionalInteger(10), r.text(11));
    }
    record SitesGet(String tenantId, String spaceId, String siteId) {}
    SitesGetView read(SitesGet q) {
        return db.readBound("sites.get", "tenant text text", SitesStore::decodeSitesGetView, q.tenantId(), q.spaceId(), q.siteId());
    }
    record SitesList(String tenantId, String spaceId, String author, long review) {}
    java.util.List<SitesGetView> list(SitesList q) {
        return db.listBound("sites.list", "tenant text text int", SitesStore::decodeSitesGetView, q.tenantId(), q.spaceId(), q.author(), q.review());
    }
    record SitesVersionView(String tenant_id, String space_id, String site_id, long version, String job_id, String attempt_id, String content_id, String digest, String origin, long base_version, long created_ms, String actor, String basis_id, String job_state, String last_attempt) {}
    private static SitesVersionView decodeSitesVersionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SitesVersionView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.text(7), r.text(8), r.text(9), r.integer(10), r.integer(11), r.text(12), r.text(13), r.text(14), r.text(15));
    }
    record SitesVersion(String tenantId, String spaceId, String siteId, long version) {}
    SitesVersionView read(SitesVersion q) {
        return db.readBound("sites.version", "tenant text text int", SitesStore::decodeSitesVersionView, q.tenantId(), q.spaceId(), q.siteId(), q.version());
    }
    record SitesCreateVersion(String tenantId, String spaceId, String siteId, long version, String jobId, String attemptId, String contentId, String digest, String origin, long baseVersion, long createdMs) {}
    int write(SitesCreateVersion q) {
        return db.writeBound("sites.createVersion", "tenant text text int text text text text text int int", q.tenantId(), q.spaceId(), q.siteId(), q.version(), q.jobId(), q.attemptId(), q.contentId(), q.digest(), q.origin(), q.baseVersion(), q.createdMs());
    }
    record SitesDraft(String tenantId, String spaceId, String siteId, long revision, String author) {}
    int write(SitesDraft q) {
        return db.writeBound("sites.draft", "tenant text text int text", q.tenantId(), q.spaceId(), q.siteId(), q.revision(), q.author());
    }
    record SitesPreview(String tenantId, String spaceId, String siteId, long currentVersion, String author) {}
    int write(SitesPreview q) {
        return db.writeBound("sites.preview", "tenant text text int text", q.tenantId(), q.spaceId(), q.siteId(), q.currentVersion(), q.author());
    }
    record SitesSubmit(String tenantId, String spaceId, String siteId, long revision, String author) {}
    int write(SitesSubmit q) {
        return db.writeBound("sites.submit", "tenant text text int text", q.tenantId(), q.spaceId(), q.siteId(), q.revision(), q.author());
    }
    record SitesRequest(String tenantId, String spaceId, String siteId, long version, String reviewId, String policyId, String grantId, long createdMs) {}
    int write(SitesRequest q) {
        return db.writeBound("sites.request", "tenant text text int text text text int", q.tenantId(), q.spaceId(), q.siteId(), q.version(), q.reviewId(), q.policyId(), q.grantId(), q.createdMs());
    }
    record SitesPublicationView(String tenant_id, String space_id, String site_id, long version, String review_id, String policy_id, String grant_id, long policy_rev, long grant_rev, String state, long created_ms, Long ended_ms, String author, String digest, String review_state, long valid_from, long expires_ms, String grant_state, String policy_state) {}
    private static SitesPublicationView decodeSitesPublicationView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SitesPublicationView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.text(7), r.integer(8), r.integer(9), r.text(10), r.integer(11), r.optionalInteger(12), r.text(13), r.text(14), r.text(15), r.integer(16), r.integer(17), r.text(18), r.text(19));
    }
    record SitesPublication(String tenantId, String spaceId, String siteId, String state) {}
    SitesPublicationView read(SitesPublication q) {
        return db.readBound("sites.publication", "tenant text text text", SitesStore::decodeSitesPublicationView, q.tenantId(), q.spaceId(), q.siteId(), q.state());
    }
    record SitesDecision(String state, Long endedMs, String tenantId, String spaceId, String reviewId, String previousState) {}
    int write(SitesDecision q) {
        return db.writeBound("sites.decision", "text int? tenant text text text", q.state(), q.endedMs(), q.tenantId(), q.spaceId(), q.reviewId(), q.previousState());
    }
    record SitesReview(String state, long approve, String tenantId, String spaceId, String siteId, long revision, String author) {}
    int write(SitesReview q) {
        return db.writeBound("sites.review", "text int tenant text text int text", q.state(), q.approve(), q.tenantId(), q.spaceId(), q.siteId(), q.revision(), q.author());
    }
    record SitesWithdraw(String tenantId, String spaceId, String siteId, long revision, String author) {}
    int write(SitesWithdraw q) {
        return db.writeBound("sites.withdraw", "tenant text text int text", q.tenantId(), q.spaceId(), q.siteId(), q.revision(), q.author());
    }
}
