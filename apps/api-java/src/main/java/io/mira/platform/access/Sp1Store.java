// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.access;

import io.mira.platform.core.BoundStatements;

final class Sp1Store {
    private final BoundStatements db;
    Sp1Store(BoundStatements db) { this.db = db; }
    record Sp1Receive(String tenantId, String source, long modeEpoch, String eventId, String eventType, String externalId, long revision, long part, String digest, String factDigest, String contentId, String status, long receivedMs) {}
    int write(Sp1Receive q) {
        return db.writeBound("sp1.receive", "tenant text int text text text int int text text text text int", q.tenantId(), q.source(), q.modeEpoch(), q.eventId(), q.eventType(), q.externalId(), q.revision(), q.part(), q.digest(), q.factDigest(), q.contentId(), q.status(), q.receivedMs());
    }
    record Sp1ReceiptView(String tenant_id, String source, long mode_epoch, String event_id, String event_type, String external_id, long revision, long part, String digest, String fact_digest, String content_id, String status, String reason, long received_ms, Long applied_ms, long notify_pending) {}
    private static Sp1ReceiptView decodeSp1ReceiptView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new Sp1ReceiptView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.integer(8), r.text(9), r.text(10), r.text(11), r.text(12), r.optionalText(13), r.integer(14), r.optionalInteger(15), r.integer(16));
    }
    record Sp1Receipt(String tenantId, String source, long modeEpoch, String eventId) {}
    Sp1ReceiptView read(Sp1Receipt q) {
        return db.readBound("sp1.receipt", "tenant text int text", Sp1Store::decodeSp1ReceiptView, q.tenantId(), q.source(), q.modeEpoch(), q.eventId());
    }
    record Sp1Slot(String tenantId, String source, long modeEpoch, String externalId, long revision, long part) {}
    Sp1ReceiptView read(Sp1Slot q) {
        return db.readBound("sp1.slot", "tenant text int text int int", Sp1Store::decodeSp1ReceiptView, q.tenantId(), q.source(), q.modeEpoch(), q.externalId(), q.revision(), q.part());
    }
    record Sp1Conflict(String tenantId, String source, long modeEpoch, String eventId) {}
    int write(Sp1Conflict q) {
        return db.writeBound("sp1.conflict", "tenant text int text", q.tenantId(), q.source(), q.modeEpoch(), q.eventId());
    }
    record Sp1Inbox(String tenantId, String source, long modeEpoch) {}
    java.util.List<Sp1ReceiptView> list(Sp1Inbox q) {
        return db.listBound("sp1.inbox", "tenant text int", Sp1Store::decodeSp1ReceiptView, q.tenantId(), q.source(), q.modeEpoch());
    }
    record Sp1Latest(String tenantId, String source, long modeEpoch) {}
    Sp1ReceiptView read(Sp1Latest q) {
        return db.readBound("sp1.latest", "tenant text int", Sp1Store::decodeSp1ReceiptView, q.tenantId(), q.source(), q.modeEpoch());
    }
    record Sp1Finish(Long appliedMs, String tenantId, String source, long modeEpoch, String externalId, long revision) {}
    int write(Sp1Finish q) {
        return db.writeBound("sp1.finish", "int? tenant text int text int", q.appliedMs(), q.tenantId(), q.source(), q.modeEpoch(), q.externalId(), q.revision());
    }
    record Sp1Block(String reason, String tenantId, String source, long modeEpoch, String externalId, long revision) {}
    int write(Sp1Block q) {
        return db.writeBound("sp1.block", "text? tenant text int text int", q.reason(), q.tenantId(), q.source(), q.modeEpoch(), q.externalId(), q.revision());
    }
    record Sp1SpacesView(String tenant_id, String space_id, String name, String state, long revision, String external_id, long source_rev, String source_gap, String owner) {}
    private static Sp1SpacesView decodeSp1SpacesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new Sp1SpacesView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.optionalText(6), r.integer(7), r.optionalText(8), r.optionalText(9));
    }
    record Sp1Spaces(String tenantId) {}
    java.util.List<Sp1SpacesView> list(Sp1Spaces q) {
        return db.listBound("sp1.spaces", "tenant", Sp1Store::decodeSp1SpacesView, q.tenantId());
    }
    record Sp1PeopleView(String member_id, String issuer_key, String subject_key, String role, long membership_epoch, long identity_epoch) {}
    private static Sp1PeopleView decodeSp1PeopleView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new Sp1PeopleView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6));
    }
    record Sp1People(String tenantId, String spaceId) {}
    java.util.List<Sp1PeopleView> list(Sp1People q) {
        return db.listBound("sp1.people", "tenant text", Sp1Store::decodeSp1PeopleView, q.tenantId(), q.spaceId());
    }
    record Sp1ByExternalView(String tenant_id, String space_id, String name, String state, long revision, String external_id, long source_rev, String source_gap) {}
    private static Sp1ByExternalView decodeSp1ByExternalView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new Sp1ByExternalView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.optionalText(6), r.integer(7), r.optionalText(8));
    }
    record Sp1ByExternal(String tenantId, String externalId) {}
    Sp1ByExternalView read(Sp1ByExternal q) {
        return db.readBound("sp1.byExternal", "tenant text", Sp1Store::decodeSp1ByExternalView, q.tenantId(), q.externalId());
    }
    record Sp1Mark(String sourceGap, String tenantId, String externalId) {}
    int write(Sp1Mark q) {
        return db.writeBound("sp1.mark", "text? tenant text text?", q.sourceGap(), q.tenantId(), q.externalId(), q.sourceGap());
    }
    record Sp1Freeze(String gap, String tenantId) {}
    int write(Sp1Freeze q) {
        return db.writeBound("sp1.freeze", "text? tenant text?", q.gap(), q.tenantId(), q.gap());
    }
    record Sp1Create(String tenantId, String spaceId, String name, String externalId) {}
    int write(Sp1Create q) {
        return db.writeBound("sp1.create", "tenant text text text?", q.tenantId(), q.spaceId(), q.name(), q.externalId());
    }
    record Sp1Advance(String name, String state, long sourceRev, String tenantId, String spaceId, long previousSourceRev) {}
    int write(Sp1Advance q) {
        return db.writeBound("sp1.advance", "text text int tenant text int", q.name(), q.state(), q.sourceRev(), q.tenantId(), q.spaceId(), q.previousSourceRev());
    }
    record Sp1Assign(String name, String state, long sourceRev, String externalId, String tenantId, String spaceId, long revision) {}
    int write(Sp1Assign q) {
        return db.writeBound("sp1.assign", "text text int text? tenant text int", q.name(), q.state(), q.sourceRev(), q.externalId(), q.tenantId(), q.spaceId(), q.revision());
    }
    record Sp1Detach(String tenantId) {}
    int write(Sp1Detach q) {
        return db.writeBound("sp1.detach", "tenant", q.tenantId());
    }
    record Sp1Preview(String manifestRef, Long pendingEpoch, long lastCandidate, String tenantId, long settingsRev, long previousPendingEpoch) {}
    int write(Sp1Preview q) {
        return db.writeBound("sp1.preview", "text? int? int tenant int int", q.manifestRef(), q.pendingEpoch(), q.lastCandidate(), q.tenantId(), q.settingsRev(), q.previousPendingEpoch());
    }
    record Sp1Cancel(String tenantId, long settingsRev, long pendingEpoch, String manifestRef) {}
    int write(Sp1Cancel q) {
        return db.writeBound("sp1.cancel", "tenant int int text", q.tenantId(), q.settingsRev(), q.pendingEpoch(), q.manifestRef());
    }
    record Sp1Commit(String spaceMode, long modeEpoch, long checkpointSeq, long validUntil, String tenantId, long settingsRev, long pendingEpoch, String manifestRef) {}
    int write(Sp1Commit q) {
        return db.writeBound("sp1.commit", "text int int int tenant int int text", q.spaceMode(), q.modeEpoch(), q.checkpointSeq(), q.validUntil(), q.tenantId(), q.settingsRev(), q.pendingEpoch(), q.manifestRef());
    }
    record Sp1Checkpoint(long validUntil, long checkpointSeq, String tenantId, long modeEpoch, long previousCheckpointSeq) {}
    int write(Sp1Checkpoint q) {
        return db.writeBound("sp1.checkpoint", "int int tenant int int", q.validUntil(), q.checkpointSeq(), q.tenantId(), q.modeEpoch(), q.previousCheckpointSeq());
    }
}
