// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class CapabilitiesStore {
    private final BoundStatements db;
    CapabilitiesStore(BoundStatements db) { this.db = db; }
    record CapabilityGetView(String tenant_id, String capability_id, String source_installation, String source_epoch, String source_space, String kind, String resource_id, long version, String scope_id, String target_space, String reference_id, long reference_version, String delivery_mode, String title, String digest, String state, long revision, long changed_ms) {}
    private static CapabilityGetView decodeCapabilityGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CapabilityGetView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.text(7), r.integer(8), r.text(9), r.text(10), r.text(11), r.integer(12), r.text(13), r.text(14), r.text(15), r.text(16), r.integer(17), r.integer(18));
    }
    record CapabilityGet(String tenantId, String capabilityId) {}
    CapabilityGetView read(CapabilityGet q) {
        return db.readBound("capability.get", "tenant text", CapabilitiesStore::decodeCapabilityGetView, q.tenantId(), q.capabilityId());
    }
    record CapabilityBatch(String tenantId, String capabilityIds) {}
    java.util.List<CapabilityGetView> list(CapabilityBatch q) {
        return db.listBound("capability.batch", "tenant text", CapabilitiesStore::decodeCapabilityGetView, q.tenantId(), q.capabilityIds());
    }
    record CapabilityPut(String tenantId, String capabilityId, String sourceInstallation, String sourceEpoch, String sourceSpace, String kind, String resourceId, long version, String scopeId, String targetSpace, String referenceId, long referenceVersion, String deliveryMode, String title, String digest, String state, long revision, long changedMs) {}
    int write(CapabilityPut q) {
        return db.writeBound("capability.put", "tenant text text text text text text int text text text int text text text text int int text int int text int text text text text text int text text text text text int", q.tenantId(), q.capabilityId(), q.sourceInstallation(), q.sourceEpoch(), q.sourceSpace(), q.kind(), q.resourceId(), q.version(), q.scopeId(), q.targetSpace(), q.referenceId(), q.referenceVersion(), q.deliveryMode(), q.title(), q.digest(), q.state(), q.revision(), q.changedMs(), q.state(), q.revision(), q.changedMs(), q.referenceId(), q.referenceVersion(), q.sourceInstallation(), q.sourceEpoch(), q.sourceSpace(), q.kind(), q.resourceId(), q.version(), q.scopeId(), q.targetSpace(), q.deliveryMode(), q.title(), q.digest(), q.revision());
    }
    record CapabilityAppend(String tenantId, String sourceInstallation, String sourceEpoch, String sourceSpace, String eventId, String capabilityId, long revision, String kind, String state, long occurredMs, String digest) {}
    int write(CapabilityAppend q) {
        return db.writeBound("capability.append", "tenant text text text text text int text text int text tenant text text text tenant text text text text int text text", q.tenantId(), q.sourceInstallation(), q.sourceEpoch(), q.sourceSpace(), q.eventId(), q.capabilityId(), q.revision(), q.kind(), q.state(), q.occurredMs(), q.digest(), q.tenantId(), q.sourceInstallation(), q.sourceEpoch(), q.sourceSpace(), q.tenantId(), q.sourceInstallation(), q.sourceEpoch(), q.sourceSpace(), q.capabilityId(), q.revision(), q.kind(), q.state());
    }
    record CapabilityHeadView(String source_epoch, long sequence) {}
    private static CapabilityHeadView decodeCapabilityHeadView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CapabilityHeadView(r.text(1), r.integer(2));
    }
    record CapabilityHead(String tenantId, String sourceInstallation, String sourceSpace) {}
    CapabilityHeadView read(CapabilityHead q) {
        return db.readBound("capability.head", "tenant text text", CapabilitiesStore::decodeCapabilityHeadView, q.tenantId(), q.sourceInstallation(), q.sourceSpace());
    }
    record CapabilityReceiptView(String source_epoch, long sequence, String event_id, String digest) {}
    private static CapabilityReceiptView decodeCapabilityReceiptView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CapabilityReceiptView(r.text(1), r.integer(2), r.text(3), r.text(4));
    }
    record CapabilityReceipt(String tenantId, String sourceInstallation, String sourceSpace, long sequence) {}
    CapabilityReceiptView read(CapabilityReceipt q) {
        return db.readBound("capability.receipt", "tenant text text int", CapabilitiesStore::decodeCapabilityReceiptView, q.tenantId(), q.sourceInstallation(), q.sourceSpace(), q.sequence());
    }
    record CapabilityReceive(String tenantId, String sourceInstallation, String sourceSpace, String sourceEpoch, long sequence, String eventId, String digest) {}
    int write(CapabilityReceive q) {
        return db.writeBound("capability.receive", "tenant text text text int text text", q.tenantId(), q.sourceInstallation(), q.sourceSpace(), q.sourceEpoch(), q.sequence(), q.eventId(), q.digest());
    }
    record CapabilityScopes(String tenantId, String sourceInstallation, String sourceSpace, String kind, String resourceId, long version, String after) {}
    java.util.List<CapabilityGetView> list(CapabilityScopes q) {
        return db.listBound("capability.scopes", "tenant text int text text text text", CapabilitiesStore::decodeCapabilityGetView, q.tenantId(), q.resourceId(), q.version(), q.sourceInstallation(), q.sourceSpace(), q.kind(), q.after());
    }
}
