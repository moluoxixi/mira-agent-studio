// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class ContentStore {
    private final BoundStatements db;
    ContentStore(BoundStatements db) { this.db = db; }
    record SoulLatestView(String tenant_id, String space_id, String asset_id, long revision, String author, String title, String content_id, String digest, String state, long created_ms, Long published_ms) {}
    private static SoulLatestView decodeSoulLatestView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SoulLatestView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.text(7), r.text(8), r.text(9), r.integer(10), r.optionalInteger(11));
    }
    record SoulLatest(String tenantId, String spaceId, String assetId) {}
    SoulLatestView read(SoulLatest q) {
        return db.readBound("soul.latest", "tenant text text", ContentStore::decodeSoulLatestView, q.tenantId(), q.spaceId(), q.assetId());
    }
    record SoulVersion(String tenantId, String spaceId, String assetId, long revision) {}
    SoulLatestView read(SoulVersion q) {
        return db.readBound("soul.version", "tenant text text int", ContentStore::decodeSoulLatestView, q.tenantId(), q.spaceId(), q.assetId(), q.revision());
    }
    record SoulSave(String tenantId, String spaceId, String assetId, long revision, String author, String title, String contentId, String digest, long createdMs) {}
    int write(SoulSave q) {
        return db.writeBound("soul.save", "tenant text text int text text text text int", q.tenantId(), q.spaceId(), q.assetId(), q.revision(), q.author(), q.title(), q.contentId(), q.digest(), q.createdMs());
    }
    record SoulPublish(Long publishedMs, String tenantId, String spaceId, String assetId, long revision, String author) {}
    int write(SoulPublish q) {
        return db.writeBound("soul.publish", "int? tenant text text int text", q.publishedMs(), q.tenantId(), q.spaceId(), q.assetId(), q.revision(), q.author());
    }
    record SoulListView(String id, String title, long revision, String state, String author, String digest, long imported) {}
    private static SoulListView decodeSoulListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SoulListView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.integer(7));
    }
    record SoulList(String tenantId, String spaceId, String author) {}
    java.util.List<SoulListView> list(SoulList q) {
        return db.listBound("soul.list", "tenant text text", ContentStore::decodeSoulListView, q.tenantId(), q.spaceId(), q.author());
    }
    record SkillLatest(String tenantId, String spaceId, String assetId) {}
    SoulLatestView read(SkillLatest q) {
        return db.readBound("skill.latest", "tenant text text", ContentStore::decodeSoulLatestView, q.tenantId(), q.spaceId(), q.assetId());
    }
    record SkillVersion(String tenantId, String spaceId, String assetId, long revision) {}
    SoulLatestView read(SkillVersion q) {
        return db.readBound("skill.version", "tenant text text int", ContentStore::decodeSoulLatestView, q.tenantId(), q.spaceId(), q.assetId(), q.revision());
    }
    record SkillSave(String tenantId, String spaceId, String assetId, long revision, String author, String title, String contentId, String digest, long createdMs) {}
    int write(SkillSave q) {
        return db.writeBound("skill.save", "tenant text text int text text text text int", q.tenantId(), q.spaceId(), q.assetId(), q.revision(), q.author(), q.title(), q.contentId(), q.digest(), q.createdMs());
    }
    record SkillPublish(Long publishedMs, String tenantId, String spaceId, String assetId, long revision, String author) {}
    int write(SkillPublish q) {
        return db.writeBound("skill.publish", "int? tenant text text int text", q.publishedMs(), q.tenantId(), q.spaceId(), q.assetId(), q.revision(), q.author());
    }
    record SkillList(String tenantId, String spaceId, String author) {}
    java.util.List<SoulListView> list(SkillList q) {
        return db.listBound("skill.list", "tenant text text", ContentStore::decodeSoulListView, q.tenantId(), q.spaceId(), q.author());
    }
    record SkillFreeze(String tenantId, String spaceId, String assetId, long revision, String contentId, String slug, String digest, long publishedMs) {}
    int write(SkillFreeze q) {
        return db.writeBound("skill.freeze", "tenant text text int text text text int", q.tenantId(), q.spaceId(), q.assetId(), q.revision(), q.contentId(), q.slug(), q.digest(), q.publishedMs());
    }
    record SkillFile(String tenantId, String spaceId, String assetId, long revision, String pathHash, String encoding, long sizeBytes, String digest) {}
    int write(SkillFile q) {
        return db.writeBound("skill.file", "tenant text text int text text int text", q.tenantId(), q.spaceId(), q.assetId(), q.revision(), q.pathHash(), q.encoding(), q.sizeBytes(), q.digest());
    }
    record SkillReceipt(String tenantId, String receiptId, String spaceId, String actor, String contentId, String digest, long receivedMs) {}
    int write(SkillReceipt q) {
        return db.writeBound("skill.receipt", "tenant text text text text text int", q.tenantId(), q.receiptId(), q.spaceId(), q.actor(), q.contentId(), q.digest(), q.receivedMs());
    }
    record ReviewStart(String tenantId, String reviewId, String spaceId, String kind, String target, String digest, String author, long submittedMs) {}
    int write(ReviewStart q) {
        return db.writeBound("review.start", "tenant text text text text text text int", q.tenantId(), q.reviewId(), q.spaceId(), q.kind(), q.target(), q.digest(), q.author(), q.submittedMs());
    }
    record ReviewDecide(String state, String reviewer, Long decidedMs, String tenantId, String spaceId, String reviewId, String kind, String digest, String author) {}
    int write(ReviewDecide q) {
        return db.writeBound("review.decide", "text text? int? tenant text text text text text", q.state(), q.reviewer(), q.decidedMs(), q.tenantId(), q.spaceId(), q.reviewId(), q.kind(), q.digest(), q.author());
    }
    record PolicyStart(String tenantId, String policyId, String resourceKind, String resourceId, String action, String state) {}
    int write(PolicyStart q) {
        return db.writeBound("policy.start", "tenant text text text text text", q.tenantId(), q.policyId(), q.resourceKind(), q.resourceId(), q.action(), q.state());
    }
    record PolicyGrant(String tenantId, String grantId, String policyId, String targetKind, String targetId, String state, long validFrom, long expiresMs) {}
    int write(PolicyGrant q) {
        return db.writeBound("policy.grant", "tenant text text text text text int int", q.tenantId(), q.grantId(), q.policyId(), q.targetKind(), q.targetId(), q.state(), q.validFrom(), q.expiresMs());
    }
    record PolicyChange(String state, String tenantId, String policyId, long policyRev, String previousState) {}
    int write(PolicyChange q) {
        return db.writeBound("policy.change", "text tenant text int text", q.state(), q.tenantId(), q.policyId(), q.policyRev(), q.previousState());
    }
    record PolicyChangeGrant(String state, String tenantId, String grantId, long grantRev, String previousState) {}
    int write(PolicyChangeGrant q) {
        return db.writeBound("policy.changeGrant", "text tenant text int text", q.state(), q.tenantId(), q.grantId(), q.grantRev(), q.previousState());
    }
    record CatalogActiveView(long present) {}
    private static CatalogActiveView decodeCatalogActiveView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogActiveView(r.integer(1));
    }
    record CatalogActive(String tenantId, String spaceId) {}
    CatalogActiveView read(CatalogActive q) {
        return db.readBound("catalog.active", "tenant text", ContentStore::decodeCatalogActiveView, q.tenantId(), q.spaceId());
    }
    record CatalogSubmit(String tenantId, String itemId, String reviewId, String spaceId, String kind, String assetId, long revision, String assetDigest, String title, String targetId, String deliveryMode, String grantId, String portableId, long expiresMs) {}
    int write(CatalogSubmit q) {
        return db.writeBound("catalog.submit", "tenant text text text text text int text text text text text text int", q.tenantId(), q.itemId(), q.reviewId(), q.spaceId(), q.kind(), q.assetId(), q.revision(), q.assetDigest(), q.title(), q.targetId(), q.deliveryMode(), q.grantId(), q.portableId(), q.expiresMs());
    }
    record CatalogListView(String itemId, String source, String target, String kind, String title, long version, String mode, String state, long expiresMs, long revision, String localId, String received, String author, String digest, long submitted_ms) {}
    private static CatalogListView decodeCatalogListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogListView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.integer(6), r.text(7), r.text(8), r.integer(9), r.integer(10), r.optionalText(11), r.optionalText(12), r.text(13), r.text(14), r.integer(15));
    }
    record CatalogList(String tenantId, String spaceId, String view, long beforeMs, String afterId) {}
    java.util.List<CatalogListView> list(CatalogList q) {
        return db.listBound("catalog.list", "tenant text text text text text text text text text text text int int text", ContentStore::decodeCatalogListView, q.tenantId(), q.spaceId(), q.spaceId(), q.view(), q.view(), q.spaceId(), q.view(), q.spaceId(), q.view(), q.spaceId(), q.view(), q.spaceId(), q.beforeMs(), q.beforeMs(), q.afterId());
    }
    record CatalogByItem(String tenantId, String spaceId, String itemId) {}
    CatalogListView read(CatalogByItem q) {
        return db.readBound("catalog.byItem", "tenant text text text", ContentStore::decodeCatalogListView, q.tenantId(), q.itemId(), q.spaceId(), q.spaceId());
    }
    record CatalogTotalsView(long inbound, long sent, long pending) {}
    private static CatalogTotalsView decodeCatalogTotalsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogTotalsView(r.integer(1), r.integer(2), r.integer(3));
    }
    record CatalogTotals(String tenantId, String spaceId) {}
    CatalogTotalsView read(CatalogTotals q) {
        return db.readBound("catalog.totals", "text text text tenant text text", ContentStore::decodeCatalogTotalsView, q.spaceId(), q.spaceId(), q.spaceId(), q.tenantId(), q.spaceId(), q.spaceId());
    }
    record CatalogGetView(String tenant_id, String item_id, String review_id, String space_id, String kind, String asset_id, long revision, String asset_digest, String title, String target_id, String delivery_mode, String grant_id, long grant_rev, String portable_id, long expires_ms, String state, long item_rev, String author, String digest, String review_state, String grant_state, String policy_state, String policy_id, long policy_rev, long valid_from, long grant_end) {}
    private static CatalogGetView decodeCatalogGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogGetView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.text(8), r.text(9), r.text(10), r.text(11), r.text(12), r.integer(13), r.text(14), r.integer(15), r.text(16), r.integer(17), r.text(18), r.text(19), r.text(20), r.text(21), r.text(22), r.text(23), r.integer(24), r.integer(25), r.integer(26));
    }
    record CatalogGet(String tenantId, String itemId) {}
    CatalogGetView read(CatalogGet q) {
        return db.readBound("catalog.get", "tenant text", ContentStore::decodeCatalogGetView, q.tenantId(), q.itemId());
    }
    record CatalogChange(String state, String tenantId, String spaceId, String itemId, long itemRev, String previousState) {}
    int write(CatalogChange q) {
        return db.writeBound("catalog.change", "text tenant text text int text", q.state(), q.tenantId(), q.spaceId(), q.itemId(), q.itemRev(), q.previousState());
    }
    record CatalogAccept(String tenantId, String transferId, String itemId, String spaceId, String receiver, String localId, String deliveryMode, long receivedMs) {}
    int write(CatalogAccept q) {
        return db.writeBound("catalog.accept", "tenant text text text text text text int", q.tenantId(), q.transferId(), q.itemId(), q.spaceId(), q.receiver(), q.localId(), q.deliveryMode(), q.receivedMs());
    }
    record CatalogTransferView(String tenant_id, String transfer_id, String item_id, String space_id, String receiver, String local_id, String delivery_mode, long received_ms, String state) {}
    private static CatalogTransferView decodeCatalogTransferView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CatalogTransferView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.text(7), r.integer(8), r.text(9));
    }
    record CatalogTransfer(String tenantId, String spaceId, String localId) {}
    CatalogTransferView read(CatalogTransfer q) {
        return db.readBound("catalog.transfer", "tenant text text", ContentStore::decodeCatalogTransferView, q.tenantId(), q.spaceId(), q.localId());
    }
    record CatalogAccepted(String tenantId, String spaceId, String itemId) {}
    CatalogTransferView read(CatalogAccepted q) {
        return db.readBound("catalog.accepted", "tenant text text", ContentStore::decodeCatalogTransferView, q.tenantId(), q.spaceId(), q.itemId());
    }
    record CatalogRevoke(String tenantId, String itemId) {}
    int write(CatalogRevoke q) {
        return db.writeBound("catalog.revoke", "tenant text", q.tenantId(), q.itemId());
    }
    record IndexSkillsView(long position, String space_id, String asset_id, long revision, String title, String digest) {}
    private static IndexSkillsView decodeIndexSkillsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexSkillsView(r.integer(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6));
    }
    record IndexSkills(String tenantId, long after) {}
    java.util.List<IndexSkillsView> list(IndexSkills q) {
        return db.listBound("index.skills", "tenant int", ContentStore::decodeIndexSkillsView, q.tenantId(), q.after());
    }
    record IndexSouls(String tenantId, long after) {}
    java.util.List<IndexSkillsView> list(IndexSouls q) {
        return db.listBound("index.souls", "tenant int", ContentStore::decodeIndexSkillsView, q.tenantId(), q.after());
    }
    record IndexOffersView(long position, String item_id, long expires_ms, String space_id, String kind, String asset_id, long revision, String title, String asset_digest, String target_id, String delivery_mode, long matched) {}
    private static IndexOffersView decodeIndexOffersView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexOffersView(r.integer(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.text(8), r.text(9), r.text(10), r.text(11), r.integer(12));
    }
    record IndexOffers(String tenantId, long after) {}
    java.util.List<IndexOffersView> list(IndexOffers q) {
        return db.listBound("index.offers", "tenant int", ContentStore::decodeIndexOffersView, q.tenantId(), q.after());
    }
}
