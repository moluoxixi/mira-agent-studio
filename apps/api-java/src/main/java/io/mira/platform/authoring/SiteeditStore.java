// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.authoring;

import io.mira.platform.core.BoundStatements;

final class SiteeditStore {
    private final BoundStatements db;
    SiteeditStore(BoundStatements db) { this.db = db; }
    record SiteeditBegin(String tenantId, String spaceId, String siteId, String editId, long baseVersion, long baseRevision, String actor, String runId, String jobId, String environmentId, String modelId, long modelVer, long expiresMs) {}
    int write(SiteeditBegin q) {
        return db.writeBound("siteedit.begin", "tenant text text text int int text text text text text int int", q.tenantId(), q.spaceId(), q.siteId(), q.editId(), q.baseVersion(), q.baseRevision(), q.actor(), q.runId(), q.jobId(), q.environmentId(), q.modelId(), q.modelVer(), q.expiresMs());
    }
    record SiteeditByIdView(String tenant_id, String space_id, String site_id, String edit_id, long base_version, long base_revision, String actor, String run_id, String job_id, String environment_id, String model_id, long model_ver, long expires_ms, String state, String candidate_id, String candidate_digest) {}
    private static SiteeditByIdView decodeSiteeditByIdView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SiteeditByIdView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.text(7), r.text(8), r.text(9), r.text(10), r.text(11), r.integer(12), r.integer(13), r.text(14), r.optionalText(15), r.optionalText(16));
    }
    record SiteeditById(String tenantId, String spaceId, String siteId, String editId, String actor) {}
    SiteeditByIdView read(SiteeditById q) {
        return db.readBound("siteedit.byId", "tenant text text text text", SiteeditStore::decodeSiteeditByIdView, q.tenantId(), q.spaceId(), q.siteId(), q.editId(), q.actor());
    }
    record SiteeditCheckpoint(String candidateId, String candidateDigest, String tenantId, String spaceId, String editId, String actor, long expiresMs) {}
    int write(SiteeditCheckpoint q) {
        return db.writeBound("siteedit.checkpoint", "text? text? tenant text text text int", q.candidateId(), q.candidateDigest(), q.tenantId(), q.spaceId(), q.editId(), q.actor(), q.expiresMs());
    }
    record SiteeditFail(String tenantId, String spaceId, String editId, String actor) {}
    int write(SiteeditFail q) {
        return db.writeBound("siteedit.fail", "tenant text text text", q.tenantId(), q.spaceId(), q.editId(), q.actor());
    }
    record SiteeditSave(String tenantId, String spaceId, String editId, String actor, long expiresMs) {}
    int write(SiteeditSave q) {
        return db.writeBound("siteedit.save", "tenant text text text int", q.tenantId(), q.spaceId(), q.editId(), q.actor(), q.expiresMs());
    }
}
