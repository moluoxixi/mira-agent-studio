// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.catalog;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;

final class CatalogStore {
    private final BoundStatements db;
    CatalogStore(BoundStatements db) { this.db = db; }
    record IndexLoadView(long position, long finished) {}
    private static IndexLoadView decodeIndexLoadView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexLoadView(r.integer(1), r.integer(2));
    }
    record IndexLoad(String tenantId, String family) {}
    IndexLoadView read(IndexLoad q) {
        return db.readBound("index.load", "tenant text", CatalogStore::decodeIndexLoadView, q.tenantId(), q.family());
    }
    record IndexAdvance(String tenantId, String family, long position, long finished) {}
    int write(IndexAdvance q) {
        return db.writeBound("index.advance", "tenant text int int", q.tenantId(), q.family(), q.position(), q.finished());
    }
    record IndexDiscover(String tenantId) {}
    int write(IndexDiscover q) {
        return db.writeBound("index.discover", "tenant", q.tenantId());
    }
    record IndexStreamsView(String tenant_id, String source_installation, String source_epoch, String source_space, long sequence, long head, String state) {}
    private static IndexStreamsView decodeIndexStreamsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexStreamsView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.text(7));
    }
    record IndexStreams(String tenantId) {}
    java.util.List<IndexStreamsView> list(IndexStreams q) {
        return db.listBound("index.streams", "tenant", CatalogStore::decodeIndexStreamsView, q.tenantId());
    }
    record IndexEventsView(long sequence, String capability_id, String event_id, long revision, String state, String kind, String digest) {}
    private static IndexEventsView decodeIndexEventsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexEventsView(r.integer(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.text(7));
    }
    record IndexEvents(String tenantId, String sourceInstallation, String sourceEpoch, String sourceSpace, long after) {}
    java.util.List<IndexEventsView> list(IndexEvents q) {
        return db.listBound("index.events", "tenant text text text int", CatalogStore::decodeIndexEventsView, q.tenantId(), q.sourceInstallation(), q.sourceEpoch(), q.sourceSpace(), q.after());
    }
    record IndexCheckpoint(String tenantId, String sourceInstallation, String sourceEpoch, String sourceSpace, long previous, long sequence, long head, String state, long checkedMs) {}
    int write(IndexCheckpoint q) {
        return db.writeBound("index.checkpoint", "int text int tenant text text text int int", q.sequence(), q.state(), q.checkedMs(), q.tenantId(), q.sourceInstallation(), q.sourceEpoch(), q.sourceSpace(), q.head(), q.previous());
    }
    record IndexScopeView(long revision, String active, String building, String last_id, long checked_ms, long repairing) {}
    private static IndexScopeView decodeIndexScopeView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexScopeView(r.integer(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6));
    }
    record IndexScope(String tenantId, String targetSpace) {}
    IndexScopeView read(IndexScope q) {
        return db.readBound("index.scope", "tenant text", CatalogStore::decodeIndexScopeView, q.tenantId(), q.targetSpace());
    }
    record IndexTrack(String tenantId, String targetSpace, long revision, String active, String building, String lastId, long checkedMs, long repairing) {}
    int write(IndexTrack q) {
        return db.writeBound("index.track", "tenant text int text text text int int", q.tenantId(), q.targetSpace(), q.revision(), q.active(), q.building(), q.lastId(), q.repairing(), q.checkedMs());
    }
    record IndexSnapshotView(String capability_id) {}
    private static IndexSnapshotView decodeIndexSnapshotView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexSnapshotView(r.text(1));
    }
    record IndexSnapshot(String tenantId, String targetSpace, String after) {}
    java.util.List<IndexSnapshotView> list(IndexSnapshot q) {
        return db.listBound("index.snapshot", "tenant text text", CatalogStore::decodeIndexSnapshotView, q.tenantId(), q.targetSpace(), q.after());
    }
    record IndexDocumentView(long revision, String description_digest, String work_key) {}
    private static IndexDocumentView decodeIndexDocumentView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexDocumentView(r.integer(1), r.text(2), r.optionalText(3));
    }
    record IndexDocument(String tenantId, String capabilityId, String generation) {}
    IndexDocumentView read(IndexDocument q) {
        return db.readBound("index.document", "tenant text text", CatalogStore::decodeIndexDocumentView, q.tenantId(), q.capabilityId(), q.generation());
    }
    record IndexInstalledView(String generation, String target_space, long revision, String work_key) {}
    private static IndexInstalledView decodeIndexInstalledView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexInstalledView(r.text(1), r.text(2), r.integer(3), r.optionalText(4));
    }
    record IndexInstalled(String tenantId, String capabilityId) {}
    java.util.List<IndexInstalledView> list(IndexInstalled q) {
        return db.listBound("index.installed", "tenant text", CatalogStore::decodeIndexInstalledView, q.tenantId(), q.capabilityId());
    }
    record IndexOldView(String capability_id, String generation, String target_space, long revision, String work_key) {}
    private static IndexOldView decodeIndexOldView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexOldView(r.text(1), r.text(2), r.text(3), r.integer(4), r.optionalText(5));
    }
    record IndexOld(String tenantId, String targetSpace, String generation) {}
    java.util.List<IndexOldView> list(IndexOld q) {
        return db.listBound("index.old", "tenant text text", CatalogStore::decodeIndexOldView, q.tenantId(), q.targetSpace(), q.generation());
    }
    record IndexRemove(String tenantId, String capabilityId, String generation, long revision) {}
    int write(IndexRemove q) {
        return db.writeBound("index.remove", "tenant text text int", q.tenantId(), q.capabilityId(), q.generation(), q.revision());
    }
    record IndexCleanup(String tenantId, String capabilityId, long revision, String generation, String targetSpace, long cleanedMs) {}
    int write(IndexCleanup q) {
        return db.writeBound("index.cleanup", "tenant text int text text int", q.tenantId(), q.capabilityId(), q.revision(), q.generation(), q.targetSpace(), q.cleanedMs());
    }
    record IndexWorkView(long processed_ms) {}
    private static IndexWorkView decodeIndexWorkView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexWorkView(r.integer(1));
    }
    record IndexWork(String tenantId, String workKey) {}
    IndexWorkView read(IndexWork q) {
        return db.readBound("index.work", "tenant text", CatalogStore::decodeIndexWorkView, q.tenantId(), q.workKey());
    }
    record IndexUsageView(long n) {}
    private static IndexUsageView decodeIndexUsageView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexUsageView(r.integer(1));
    }
    record IndexUsage(String tenantId, String targetSpace, String generation) {}
    IndexUsageView read(IndexUsage q) {
        return db.readBound("index.usage", "tenant text text", CatalogStore::decodeIndexUsageView, q.tenantId(), q.targetSpace(), q.generation());
    }
    record IndexProcess(String tenantId, String workKey, String targetSpace, String generation, long processedMs, long costE8) {}
    int write(IndexProcess q) {
        return db.writeBound("index.process", "tenant text text text int int", q.tenantId(), q.workKey(), q.targetSpace(), q.generation(), q.processedMs(), q.costE8());
    }
    record IndexVectorView(String work_key, long dimensions, byte[] payload, String digest) {}
    private static IndexVectorView decodeIndexVectorView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexVectorView(r.text(1), r.integer(2), r.bytes(3), r.text(4));
    }
    record IndexVector(String tenantId, String workKey) {}
    IndexVectorView read(IndexVector q) {
        return db.readBound("index.vector", "tenant text", CatalogStore::decodeIndexVectorView, q.tenantId(), q.workKey());
    }
    record IndexVectors(String tenantId, String targetSpace, String workKeys) {}
    java.util.List<IndexVectorView> list(IndexVectors q) {
        return db.listBound("index.vectors", "tenant text text", CatalogStore::decodeIndexVectorView, q.tenantId(), q.targetSpace(), q.workKeys());
    }
    record IndexEncode(String tenantId, String workKey, long dimensions, byte[] payload, String digest) {}
    int write(IndexEncode q) {
        return db.writeBound("index.encode", "tenant text int blob text", q.tenantId(), q.workKey(), q.dimensions(), q.payload(), q.digest());
    }
    record IndexErase(String tenantId, String workKey) {}
    int write(IndexErase q) {
        return db.writeBound("index.erase", "tenant text tenant text", q.tenantId(), q.workKey(), q.tenantId(), q.workKey());
    }
    record IndexIndex(String tenantId, String capabilityId, String generation, String targetSpace, long revision, String descriptionDigest, String workKey, long indexedMs) {}
    int write(IndexIndex q) {
        return db.writeBound("index.index", "tenant text text text int text text? int", q.tenantId(), q.capabilityId(), q.generation(), q.targetSpace(), q.revision(), q.descriptionDigest(), q.workKey(), q.indexedMs());
    }
    record IndexPost(String tenantId, String targetSpace, String generation, String tokenHash, String capabilityId) {}
    int write(IndexPost q) {
        return db.writeBound("index.post", "tenant text text text text", q.tenantId(), q.targetSpace(), q.generation(), q.tokenHash(), q.capabilityId());
    }
    record IndexHitsView(String capability_id, String work_key, long revision, String kind, String resource_id, long version, String reference_id, long reference_version, String delivery_mode, String digest) implements Projections.CatalogCandidate {}
    private static IndexHitsView decodeIndexHitsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexHitsView(r.text(1), r.optionalText(2), r.integer(3), r.text(4), r.text(5), r.integer(6), r.text(7), r.integer(8), r.text(9), r.text(10));
    }
    record IndexHits(String tenantId, String targetSpace, String generation, String tokenHash, String kind, String after) {}
    java.util.List<IndexHitsView> list(IndexHits q) {
        return db.listBound("index.hits", "tenant text text text text text text", CatalogStore::decodeIndexHitsView, q.tenantId(), q.targetSpace(), q.generation(), q.tokenHash(), q.kind(), q.kind(), q.after());
    }
    record IndexBlockedView(String capability_id, long revision, String kind, String resource_id, long version, String reference_id, long reference_version, String delivery_mode, String digest) implements Projections.CatalogCandidate {}
    private static IndexBlockedView decodeIndexBlockedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexBlockedView(r.text(1), r.integer(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.integer(7), r.text(8), r.text(9));
    }
    record IndexBlocked(String tenantId, String targetSpace, String kind, String after) {}
    java.util.List<IndexBlockedView> list(IndexBlocked q) {
        return db.listBound("index.blocked", "tenant text text text text", CatalogStore::decodeIndexBlockedView, q.tenantId(), q.targetSpace(), q.kind(), q.kind(), q.after());
    }
    record IndexRevoked(String tenantId, String targetSpace) {}
    java.util.List<IndexOldView> list(IndexRevoked q) {
        return db.listBound("index.revoked", "tenant text", CatalogStore::decodeIndexOldView, q.tenantId(), q.targetSpace());
    }
    record IndexTokensView(String token_hash) {}
    private static IndexTokensView decodeIndexTokensView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexTokensView(r.text(1));
    }
    record IndexTokens(String tenantId, String capabilityId, String generation) {}
    java.util.List<IndexTokensView> list(IndexTokens q) {
        return db.listBound("index.tokens", "tenant text text", CatalogStore::decodeIndexTokensView, q.tenantId(), q.capabilityId(), q.generation());
    }
    record IndexHealthView(long watermark, long head) {}
    private static IndexHealthView decodeIndexHealthView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexHealthView(r.integer(1), r.integer(2));
    }
    record IndexHealth(String tenantId, String capabilityId) {}
    IndexHealthView read(IndexHealth q) {
        return db.readBound("index.health", "tenant text", CatalogStore::decodeIndexHealthView, q.tenantId(), q.capabilityId());
    }
    record IndexCleaned(String tenantId, String targetSpace, String capabilityId) {}
    IndexUsageView read(IndexCleaned q) {
        return db.readBound("index.cleaned", "tenant text text", CatalogStore::decodeIndexUsageView, q.tenantId(), q.targetSpace(), q.capabilityId());
    }
}
