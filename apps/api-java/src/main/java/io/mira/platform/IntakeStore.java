// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class IntakeStore {
    private final BoundStatements db;
    IntakeStore(BoundStatements db) { this.db = db; }
    record IntakeCreate(String tenantId, String spaceId, String intakeId, String author, long identityEpoch, long membershipEpoch, String agentId, long version, String basisId, long grantRev, String contentId, long createdMs, long expiresMs) {}
    int write(IntakeCreate q) {
        return db.writeBound("intake.create", "tenant text text text int int text int text int text int int", q.tenantId(), q.spaceId(), q.intakeId(), q.author(), q.identityEpoch(), q.membershipEpoch(), q.agentId(), q.version(), q.basisId(), q.grantRev(), q.contentId(), q.createdMs(), q.expiresMs());
    }
    record IntakeGetView(String tenant_id, String space_id, String intake_id, String author, long identity_epoch, long membership_epoch, String agent_id, long version, String basis_id, long grant_rev, String content_id, long created_ms, long expires_ms, long revision, String state, String job_id, String manifest_digest) {}
    private static IntakeGetView decodeIntakeGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IntakeGetView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.text(7), r.integer(8), r.text(9), r.integer(10), r.text(11), r.integer(12), r.integer(13), r.integer(14), r.text(15), r.optionalText(16), r.optionalText(17));
    }
    record IntakeGet(String tenantId, String spaceId, String intakeId, String author) {}
    IntakeGetView read(IntakeGet q) {
        return db.readBound("intake.get", "tenant text text text", IntakeStore::decodeIntakeGetView, q.tenantId(), q.spaceId(), q.intakeId(), q.author());
    }
    record IntakeListView(String intake_id) {}
    private static IntakeListView decodeIntakeListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IntakeListView(r.text(1));
    }
    record IntakeList(String tenantId, String spaceId, String author) {}
    java.util.List<IntakeListView> list(IntakeList q) {
        return db.listBound("intake.list", "tenant text text", IntakeStore::decodeIntakeListView, q.tenantId(), q.spaceId(), q.author());
    }
    record IntakeLinesView(String tenant_id, String space_id, String intake_id, long position, String file_id, String digest, long size_bytes, long batch_revision, long verified_ms) implements Projections.Attachment {}
    private static IntakeLinesView decodeIntakeLinesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IntakeLinesView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.integer(7), r.integer(8), r.integer(9));
    }
    record IntakeLines(String tenantId, String spaceId, String intakeId) {}
    java.util.List<IntakeLinesView> list(IntakeLines q) {
        return db.listBound("intake.lines", "tenant text text", IntakeStore::decodeIntakeLinesView, q.tenantId(), q.spaceId(), q.intakeId());
    }
    record IntakeAdd(String tenantId, String spaceId, String intakeId, long position, String fileId, String digest, long sizeBytes, long batchRevision, long verifiedMs) {}
    int write(IntakeAdd q) {
        return db.writeBound("intake.add", "tenant text text int text text int int int", q.tenantId(), q.spaceId(), q.intakeId(), q.position(), q.fileId(), q.digest(), q.sizeBytes(), q.batchRevision(), q.verifiedMs());
    }
    record IntakeAdvance(String state, String tenantId, String spaceId, String intakeId, long revision, long expiresMs) {}
    int write(IntakeAdvance q) {
        return db.writeBound("intake.advance", "text tenant text text int int", q.state(), q.tenantId(), q.spaceId(), q.intakeId(), q.revision(), q.expiresMs());
    }
    record IntakeConfirm(String tenantId, String spaceId, String intakeId, long revision, String manifestDigest, String jobId, String actor, long confirmedMs) {}
    int write(IntakeConfirm q) {
        return db.writeBound("intake.confirm", "tenant text text int text text text int", q.tenantId(), q.spaceId(), q.intakeId(), q.revision(), q.manifestDigest(), q.jobId(), q.actor(), q.confirmedMs());
    }
    record IntakeConfirmed(String tenantId, String spaceId, String actor, String jobId) {}
    IntakeGetView read(IntakeConfirmed q) {
        return db.readBound("intake.confirmed", "tenant text text text", IntakeStore::decodeIntakeGetView, q.tenantId(), q.spaceId(), q.actor(), q.jobId());
    }
    record IntakeCoverageView(long count) {}
    private static IntakeCoverageView decodeIntakeCoverageView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IntakeCoverageView(r.integer(1));
    }
    record IntakeCoverage(String tenantId, String spaceId, String jobId, String actor) {}
    IntakeCoverageView read(IntakeCoverage q) {
        return db.readBound("intake.coverage", "tenant text text text", IntakeStore::decodeIntakeCoverageView, q.tenantId(), q.spaceId(), q.jobId(), q.actor());
    }
    record RecoveryIntakeFilesView(String object_id, String content_id, String purpose, String digest, long created_ms, long bound, long shared) implements Projections.RecoveryTarget {}
    private static RecoveryIntakeFilesView decodeRecoveryIntakeFilesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryIntakeFilesView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.integer(7));
    }
    record RecoveryIntakeFiles(String tenantId, long createdMs) {}
    java.util.List<RecoveryIntakeFilesView> list(RecoveryIntakeFiles q) {
        return db.listBound("recovery.intakeFiles", "tenant int", IntakeStore::decodeRecoveryIntakeFilesView, q.tenantId(), q.createdMs());
    }
}
