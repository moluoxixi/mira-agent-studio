// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.upgrade;

import io.mira.platform.core.BoundStatements;

final class UpgradeStore {
    private final BoundStatements db;
    UpgradeStore(BoundStatements db) { this.db = db; }
    record UpgradeOptionsView(String event_id, String agent_id, long version, String asset_id, String title, String content_id, String digest, long next_version, String kind, String resource_id, String reference_id, String source_id, long source_version, long source_ref, String source_digest, String target_id, long target_version, long target_ref, String target_digest, long edits, long modified, String phase, String draft_id, Long draft_rev, String actor, Long identity_epoch, Long membership_epoch) {}
    private static UpgradeOptionsView decodeUpgradeOptionsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new UpgradeOptionsView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.text(7), r.integer(8), r.text(9), r.text(10), r.text(11), r.text(12), r.integer(13), r.integer(14), r.text(15), r.text(16), r.integer(17), r.integer(18), r.text(19), r.integer(20), r.integer(21), r.optionalText(22), r.optionalText(23), r.optionalInteger(24), r.optionalText(25), r.optionalInteger(26), r.optionalInteger(27));
    }
    record UpgradeOptions(String tenantId, String spaceId, String actor, long identityEpoch, long membershipEpoch, String eventId, String agentId, long version, String sourceId) {}
    java.util.List<UpgradeOptionsView> list(UpgradeOptions q) {
        return db.listBound("upgrade.options", "text int int text tenant text text text text text int text", UpgradeStore::decodeUpgradeOptionsView, q.actor(), q.identityEpoch(), q.membershipEpoch(), q.spaceId(), q.tenantId(), q.spaceId(), q.spaceId(), q.spaceId(), q.eventId(), q.agentId(), q.version(), q.sourceId());
    }
    record UpgradeOption(String tenantId, String spaceId, String actor, long identityEpoch, long membershipEpoch, String eventId, String agentId, long version, String sourceId) {}
    UpgradeOptionsView read(UpgradeOption q) {
        return db.readBound("upgrade.option", "text int int text tenant text text text text text int text", UpgradeStore::decodeUpgradeOptionsView, q.actor(), q.identityEpoch(), q.membershipEpoch(), q.spaceId(), q.tenantId(), q.spaceId(), q.spaceId(), q.spaceId(), q.eventId(), q.agentId(), q.version(), q.sourceId());
    }
    record UpgradeDecide(String tenantId, String spaceId, String eventId, String agentId, long version, String actor, long identityEpoch, long membershipEpoch, String sourceId, String targetId, String stamp, String phase, String reason, String draftId, Long draftRev, long changedMs) {}
    int write(UpgradeDecide q) {
        return db.writeBound("upgrade.decide", "tenant text text text int text int int text text text text text? text? int? int", q.tenantId(), q.spaceId(), q.eventId(), q.agentId(), q.version(), q.actor(), q.identityEpoch(), q.membershipEpoch(), q.sourceId(), q.targetId(), q.stamp(), q.phase(), q.reason(), q.draftId(), q.draftRev(), q.changedMs());
    }
    record UpgradeBegin(String tenantId, String spaceId, String actor, long identityEpoch, long membershipEpoch, String batchId, String requestId, String contentId, long itemCount, long createdMs) {}
    int write(UpgradeBegin q) {
        return db.writeBound("upgrade.begin", "tenant text text int int text text text int int", q.tenantId(), q.spaceId(), q.actor(), q.identityEpoch(), q.membershipEpoch(), q.batchId(), q.requestId(), q.contentId(), q.itemCount(), q.createdMs());
    }
    record UpgradeBatchView(String batch_id, String content_id, long item_count) {}
    private static UpgradeBatchView decodeUpgradeBatchView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new UpgradeBatchView(r.text(1), r.text(2), r.integer(3));
    }
    record UpgradeBatch(String tenantId, String spaceId, String actor, long identityEpoch, long membershipEpoch, String batchId) {}
    UpgradeBatchView read(UpgradeBatch q) {
        return db.readBound("upgrade.batch", "tenant text text int int text", UpgradeStore::decodeUpgradeBatchView, q.tenantId(), q.spaceId(), q.actor(), q.identityEpoch(), q.membershipEpoch(), q.batchId());
    }
    record UpgradeHistoryView(String batch_id, long created_ms, long item_count, long processed) {}
    private static UpgradeHistoryView decodeUpgradeHistoryView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new UpgradeHistoryView(r.text(1), r.integer(2), r.integer(3), r.integer(4));
    }
    record UpgradeHistory(String tenantId, String spaceId, String actor, long identityEpoch, long membershipEpoch, String batchId, String requestId) {}
    java.util.List<UpgradeHistoryView> list(UpgradeHistory q) {
        return db.listBound("upgrade.history", "tenant text text int int text text text text", UpgradeStore::decodeUpgradeHistoryView, q.tenantId(), q.spaceId(), q.actor(), q.identityEpoch(), q.membershipEpoch(), q.batchId(), q.batchId(), q.requestId(), q.requestId());
    }
    record UpgradeResultView(String phase) {}
    private static UpgradeResultView decodeUpgradeResultView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new UpgradeResultView(r.text(1));
    }
    record UpgradeResult(String tenantId, String spaceId, String batchId, long slot) {}
    UpgradeResultView read(UpgradeResult q) {
        return db.readBound("upgrade.result", "tenant text text int", UpgradeStore::decodeUpgradeResultView, q.tenantId(), q.spaceId(), q.batchId(), q.slot());
    }
    record UpgradeFinish(String tenantId, String spaceId, String batchId, long slot, String phase, long checkedMs) {}
    int write(UpgradeFinish q) {
        return db.writeBound("upgrade.finish", "tenant text text int text int", q.tenantId(), q.spaceId(), q.batchId(), q.slot(), q.phase(), q.checkedMs());
    }
    record UpgradeTrialView(String agent_id) {}
    private static UpgradeTrialView decodeUpgradeTrialView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new UpgradeTrialView(r.text(1));
    }
    record UpgradeTrial(String tenantId, String spaceId, String draftId) {}
    UpgradeTrialView read(UpgradeTrial q) {
        return db.readBound("upgrade.trial", "tenant text text", UpgradeStore::decodeUpgradeTrialView, q.tenantId(), q.spaceId(), q.draftId());
    }
}
