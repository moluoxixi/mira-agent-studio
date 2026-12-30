// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class AccessStore {
    private final BoundStatements db;
    AccessStore(BoundStatements db) { this.db = db; }
    record AccessSettingsInit(String tenantId) {}
    int write(AccessSettingsInit q) {
        return db.writeBound("access.settingsInit", "tenant", q.tenantId());
    }
    record AccessBindingInit(String tenantId, String bindingId, String issuerKey, long epoch) {}
    int write(AccessBindingInit q) {
        return db.writeBound("access.bindingInit", "tenant text text int", q.tenantId(), q.bindingId(), q.issuerKey(), q.epoch());
    }
    record AccessMemberInit(String tenantId, String memberId, String issuerKey, String subjectKey, long node) {}
    int write(AccessMemberInit q) {
        return db.writeBound("access.memberInit", "tenant text text text int", q.tenantId(), q.memberId(), q.issuerKey(), q.subjectKey(), q.node());
    }
    record AccessPrincipalInit(String tenantId, String principalId, String memberId) {}
    int write(AccessPrincipalInit q) {
        return db.writeBound("access.principalInit", "tenant text text", q.tenantId(), q.principalId(), q.memberId());
    }
    record AccessCurrentView(long identity_epoch, long node, String issuer_key, String subject_key) {}
    private static AccessCurrentView decodeAccessCurrentView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AccessCurrentView(r.integer(1), r.integer(2), r.text(3), r.text(4));
    }
    record AccessCurrent(String tenantId, String memberId) {}
    AccessCurrentView read(AccessCurrent q) {
        return db.readBound("access.current", "tenant text", AccessStore::decodeAccessCurrentView, q.tenantId(), q.memberId());
    }
    record AccessSpaceView(long membership_epoch, String role) {}
    private static AccessSpaceView decodeAccessSpaceView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AccessSpaceView(r.integer(1), r.text(2));
    }
    record AccessSpace(String tenantId, String spaceId, String memberId, long validUntil) {}
    AccessSpaceView read(AccessSpace q) {
        return db.readBound("access.space", "tenant text text int", AccessStore::decodeAccessSpaceView, q.tenantId(), q.spaceId(), q.memberId(), q.validUntil());
    }
    record AccessReceiptView(String digest, byte[] receipt, String receipt_hash) {}
    private static AccessReceiptView decodeAccessReceiptView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AccessReceiptView(r.text(1), r.bytes(2), r.text(3));
    }
    record AccessReceipt(String tenantId, String actor, String action, String requestId) {}
    AccessReceiptView read(AccessReceipt q) {
        return db.readBound("access.receipt", "tenant text text text", AccessStore::decodeAccessReceiptView, q.tenantId(), q.actor(), q.action(), q.requestId());
    }
    record AccessAudit(String tenantId, String actor, String action, String requestId, String digest, byte[] receipt, String receiptHash, long occurredMs) {}
    int write(AccessAudit q) {
        return db.writeBound("access.audit", "tenant text text text text blob text int", q.tenantId(), q.actor(), q.action(), q.requestId(), q.digest(), q.receipt(), q.receiptHash(), q.occurredMs());
    }
    record AccessHandover(String tenantId, String handoverId, String kind, String resourceId, String fromMember, String toMember, long revision, String operator, String requestId, String contentId, long occurredMs) {}
    int write(AccessHandover q) {
        return db.writeBound("access.handover", "tenant text text text text text int text text text int", q.tenantId(), q.handoverId(), q.kind(), q.resourceId(), q.fromMember(), q.toMember(), q.revision(), q.operator(), q.requestId(), q.contentId(), q.occurredMs());
    }
    record AccessSessionView(String tenant_id, String member_id, String session_id, long identity_epoch) {}
    private static AccessSessionView decodeAccessSessionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AccessSessionView(r.text(1), r.text(2), r.text(3), r.integer(4));
    }
    record AccessSession(String tokenHash, long expiresMs) {}
    AccessSessionView read(AccessSession q) {
        return db.readBound("access.session", "text int", AccessStore::decodeAccessSessionView, q.tokenHash(), q.expiresMs());
    }
    record AccessLiveView(String granted, long rights_until) {}
    private static AccessLiveView decodeAccessLiveView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AccessLiveView(r.text(1), r.integer(2));
    }
    record AccessLive(String tenantId, String memberId, String sessionId, long identityEpoch, long expiresMs) {}
    AccessLiveView read(AccessLive q) {
        return db.readBound("access.live", "tenant text text int int", AccessStore::decodeAccessLiveView, q.tenantId(), q.memberId(), q.sessionId(), q.identityEpoch(), q.expiresMs());
    }
    record AccessSeedSpace(String tenantId, String spaceId, String name) {}
    int write(AccessSeedSpace q) {
        return db.writeBound("access.seedSpace", "tenant text text", q.tenantId(), q.spaceId(), q.name());
    }
    record AccessSeedMembership(String tenantId, String spaceId, String memberId, String role) {}
    int write(AccessSeedMembership q) {
        return db.writeBound("access.seedMembership", "tenant text text text", q.tenantId(), q.spaceId(), q.memberId(), q.role());
    }
    record AccessCutView(long position, String chain_hash) {}
    private static AccessCutView decodeAccessCutView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AccessCutView(r.integer(1), r.text(2));
    }
    record AccessCut(String installationId) {}
    AccessCutView read(AccessCut q) {
        return db.readBound("access.cut", "installation", AccessStore::decodeAccessCutView, q.installationId());
    }
    record AccessAppend(String installationId, long position, String eventHash, String chainHash, String previousHash, String kind, byte[] proof, String proofHash) {}
    int write(AccessAppend q) {
        return db.writeBound("access.append", "installation int text text text? text blob? text?", q.installationId(), q.position(), q.eventHash(), q.chainHash(), q.previousHash(), q.kind(), q.proof(), q.proofHash());
    }
    record AccessUnpublishedView(String installation_id, long position, String event_hash, String chain_hash, String previous_hash, String kind, byte[] proof, String proof_hash, byte[] journal, String journal_hash) {}
    private static AccessUnpublishedView decodeAccessUnpublishedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AccessUnpublishedView(r.text(1), r.integer(2), r.text(3), r.text(4), r.optionalText(5), r.text(6), r.optionalBytes(7), r.optionalText(8), r.optionalBytes(9), r.optionalText(10));
    }
    record AccessUnpublished(String installationId, long position) {}
    java.util.List<AccessUnpublishedView> list(AccessUnpublished q) {
        return db.listBound("access.unpublished", "installation int", AccessStore::decodeAccessUnpublishedView, q.installationId(), q.position());
    }
    record AccessCheckpoint(long recoveryPoint, String installationId, long previousRecoveryPoint) {}
    int write(AccessCheckpoint q) {
        return db.writeBound("access.checkpoint", "int installation int", q.recoveryPoint(), q.installationId(), q.previousRecoveryPoint());
    }
    record SpaceSettingsView(String tenant_id, String space_mode, long mode_epoch, long settings_rev, long model_settings_rev, String default_model_id, Long default_model_ver, long checkpoint_seq, long valid_until, String gap, Long pending_epoch, String manifest_ref, long identity_gap, long identity_frozen, long last_candidate) {}
    private static SpaceSettingsView decodeSpaceSettingsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SpaceSettingsView(r.text(1), r.text(2), r.integer(3), r.integer(4), r.integer(5), r.optionalText(6), r.optionalInteger(7), r.integer(8), r.integer(9), r.optionalText(10), r.optionalInteger(11), r.optionalText(12), r.integer(13), r.integer(14), r.integer(15));
    }
    record SpaceSettings(String tenantId) {}
    SpaceSettingsView read(SpaceSettings q) {
        return db.readBound("space.settings", "tenant", AccessStore::decodeSpaceSettingsView, q.tenantId());
    }
    record SpaceListView(String spaceId, String name, String state, long revision, String owner, String gap, long isMember) {}
    private static SpaceListView decodeSpaceListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SpaceListView(r.text(1), r.text(2), r.text(3), r.integer(4), r.optionalText(5), r.optionalText(6), r.integer(7));
    }
    record SpaceList(String memberId, long validUntil, String tenantId, String spaceId, long admin) {}
    java.util.List<SpaceListView> list(SpaceList q) {
        return db.listBound("space.list", "text int tenant text int text", AccessStore::decodeSpaceListView, q.memberId(), q.validUntil(), q.tenantId(), q.spaceId(), q.admin(), q.memberId());
    }
    record SpaceGetView(String tenant_id, String space_id, String name, String state, long revision, String external_id, long source_rev, String source_gap, String owner) {}
    private static SpaceGetView decodeSpaceGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SpaceGetView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.optionalText(6), r.integer(7), r.optionalText(8), r.optionalText(9));
    }
    record SpaceGet(String tenantId, String spaceId) {}
    SpaceGetView read(SpaceGet q) {
        return db.readBound("space.get", "tenant text", AccessStore::decodeSpaceGetView, q.tenantId(), q.spaceId());
    }
    record SpaceCreate(String tenantId, String spaceId, String name) {}
    int write(SpaceCreate q) {
        return db.writeBound("space.create", "tenant text text", q.tenantId(), q.spaceId(), q.name());
    }
    record SpaceActiveMemberView(String role, long membership_epoch) {}
    private static SpaceActiveMemberView decodeSpaceActiveMemberView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SpaceActiveMemberView(r.text(1), r.integer(2));
    }
    record SpaceActiveMember(String tenantId, String spaceId, String memberId) {}
    SpaceActiveMemberView read(SpaceActiveMember q) {
        return db.readBound("space.activeMember", "tenant text text", AccessStore::decodeSpaceActiveMemberView, q.tenantId(), q.spaceId(), q.memberId());
    }
    record SpaceMembersView(String actor, String role, long epoch) {}
    private static SpaceMembersView decodeSpaceMembersView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new SpaceMembersView(r.text(1), r.text(2), r.integer(3));
    }
    record SpaceMembers(String tenantId, String spaceId, String memberId) {}
    java.util.List<SpaceMembersView> list(SpaceMembers q) {
        return db.listBound("space.members", "tenant text text", AccessStore::decodeSpaceMembersView, q.tenantId(), q.spaceId(), q.memberId());
    }
    record SpaceAdd(String tenantId, String spaceId, String memberId) {}
    int write(SpaceAdd q) {
        return db.writeBound("space.add", "tenant text text", q.tenantId(), q.spaceId(), q.memberId());
    }
    record SpaceRemove(String tenantId, String spaceId, String memberId) {}
    int write(SpaceRemove q) {
        return db.writeBound("space.remove", "tenant text text", q.tenantId(), q.spaceId(), q.memberId());
    }
    record SpaceRole(String role, String tenantId, String spaceId, String memberId) {}
    int write(SpaceRole q) {
        return db.writeBound("space.role", "text tenant text text", q.role(), q.tenantId(), q.spaceId(), q.memberId());
    }
    record SpaceRevise(String name, String state, String tenantId, String spaceId, long revision) {}
    int write(SpaceRevise q) {
        return db.writeBound("space.revise", "text text tenant text int", q.name(), q.state(), q.tenantId(), q.spaceId(), q.revision());
    }
    record IdentityBindingView(String tenant_id, String binding_id, String issuer_key, long epoch, long active, long gap) {}
    private static IdentityBindingView decodeIdentityBindingView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IdentityBindingView(r.text(1), r.text(2), r.text(3), r.integer(4), r.integer(5), r.integer(6));
    }
    record IdentityBinding(String tenantId) {}
    IdentityBindingView read(IdentityBinding q) {
        return db.readBound("identity.binding", "tenant", AccessStore::decodeIdentityBindingView, q.tenantId());
    }
    record IdentityRetire(String tenantId) {}
    int write(IdentityRetire q) {
        return db.writeBound("identity.retire", "tenant", q.tenantId());
    }
    record IdentityExpire(Long revokedMs, String tenantId) {}
    int write(IdentityExpire q) {
        return db.writeBound("identity.expire", "int? tenant", q.revokedMs(), q.tenantId());
    }
    record IdentityOpen(String tenantId, String bindingId, String stateHash, String browserHash, String nonceHash, String contentId, long expiresMs) {}
    int write(IdentityOpen q) {
        return db.writeBound("identity.open", "tenant text text text text text int", q.tenantId(), q.bindingId(), q.stateHash(), q.browserHash(), q.nonceHash(), q.contentId(), q.expiresMs());
    }
    record IdentityAttemptView(String tenant_id, String binding_id, String content_id, String nonce_hash) {}
    private static IdentityAttemptView decodeIdentityAttemptView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IdentityAttemptView(r.text(1), r.text(2), r.text(3), r.text(4));
    }
    record IdentityAttempt(String stateHash, String browserHash, long expiresMs) {}
    IdentityAttemptView read(IdentityAttempt q) {
        return db.readBound("identity.attempt", "text text int", AccessStore::decodeIdentityAttemptView, q.stateHash(), q.browserHash(), q.expiresMs());
    }
    record IdentityClaim(Long claimedMs, String tenantId, String stateHash, long expiresMs) {}
    int write(IdentityClaim q) {
        return db.writeBound("identity.claim", "int? tenant text int", q.claimedMs(), q.tenantId(), q.stateHash(), q.expiresMs());
    }
    record IdentitySubjectView(String member_id, long identity_epoch, long active) {}
    private static IdentitySubjectView decodeIdentitySubjectView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IdentitySubjectView(r.text(1), r.integer(2), r.integer(3));
    }
    record IdentitySubject(String tenantId, String issuerKey, String subjectKey) {}
    IdentitySubjectView read(IdentitySubject q) {
        return db.readBound("identity.subject", "tenant text text", AccessStore::decodeIdentitySubjectView, q.tenantId(), q.issuerKey(), q.subjectKey());
    }
    record IdentityLogin(String tenantId, String memberId, String sessionId, String bindingId, long identityEpoch, String tokenHash, String sidHash, long expiresMs, String sidRef, String granted, long rightsUntil, long rightsRev) {}
    int write(IdentityLogin q) {
        return db.writeBound("identity.login", "tenant text text text int text text? int text? text int int", q.tenantId(), q.memberId(), q.sessionId(), q.bindingId(), q.identityEpoch(), q.tokenHash(), q.sidHash(), q.expiresMs(), q.sidRef(), q.granted(), q.rightsUntil(), q.rightsRev());
    }
    record IdentitySessionView(String tenant_id, String session_id, String sid_ref, String binding_id, long rights_rev, String subject_key, String member_id, long identity_epoch) {}
    private static IdentitySessionView decodeIdentitySessionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IdentitySessionView(r.text(1), r.text(2), r.optionalText(3), r.text(4), r.integer(5), r.text(6), r.text(7), r.integer(8));
    }
    record IdentitySession(String tokenHash, long expiresMs) {}
    IdentitySessionView read(IdentitySession q) {
        return db.readBound("identity.session", "text int", AccessStore::decodeIdentitySessionView, q.tokenHash(), q.expiresMs());
    }
    record IdentityPrincipalView(String tenant_id, String session_id, String sid_ref, String sid_hash, String binding_id, long rights_rev, String granted, long rights_until, long expires_ms, String subject_key, String member_id) {}
    private static IdentityPrincipalView decodeIdentityPrincipalView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IdentityPrincipalView(r.text(1), r.text(2), r.optionalText(3), r.optionalText(4), r.text(5), r.integer(6), r.text(7), r.integer(8), r.integer(9), r.text(10), r.text(11));
    }
    record IdentityPrincipal(String tenantId, String memberId, String sessionId, long identityEpoch, long expiresMs) {}
    IdentityPrincipalView read(IdentityPrincipal q) {
        return db.readBound("identity.principal", "tenant text text int int", AccessStore::decodeIdentityPrincipalView, q.tenantId(), q.memberId(), q.sessionId(), q.identityEpoch(), q.expiresMs());
    }
    record IdentityRefresh(String granted, long rightsUntil, long rightsRev, String tenantId, String sessionId, long previousRightsRev, long expiresMs) {}
    int write(IdentityRefresh q) {
        return db.writeBound("identity.refresh", "text int int tenant text int int", q.granted(), q.rightsUntil(), q.rightsRev(), q.tenantId(), q.sessionId(), q.previousRightsRev(), q.expiresMs());
    }
    record IdentityLogout(Long revokedMs, String tenantId, String tokenHash) {}
    int write(IdentityLogout q) {
        return db.writeBound("identity.logout", "int? tenant text", q.revokedMs(), q.tenantId(), q.tokenHash());
    }
    record IdentityDevice(Long revokedMs, String tenantId, String bindingId, String memberId, String sidHash) {}
    int write(IdentityDevice q) {
        return db.writeBound("identity.device", "int? tenant text text text", q.revokedMs(), q.tenantId(), q.bindingId(), q.memberId(), q.sidHash());
    }
    record IdentityClose(Long revokedMs, String tenantId, String memberId) {}
    int write(IdentityClose q) {
        return db.writeBound("identity.close", "int? tenant text", q.revokedMs(), q.tenantId(), q.memberId());
    }
    record IdentityOwnerLost(String tenantId, String memberId) {}
    int write(IdentityOwnerLost q) {
        return db.writeBound("identity.ownerLost", "tenant tenant text", q.tenantId(), q.tenantId(), q.memberId());
    }
    record IdentityDropMemberships(String tenantId, String memberId) {}
    int write(IdentityDropMemberships q) {
        return db.writeBound("identity.dropMemberships", "tenant text", q.tenantId(), q.memberId());
    }
    record IdentityPreviousView(String digest) {}
    private static IdentityPreviousView decodeIdentityPreviousView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IdentityPreviousView(r.text(1));
    }
    record IdentityPrevious(String tenantId, String source, String eventId) {}
    IdentityPreviousView read(IdentityPrevious q) {
        return db.readBound("identity.previous", "tenant text text", AccessStore::decodeIdentityPreviousView, q.tenantId(), q.source(), q.eventId());
    }
    record IdentitySequenceView(long seq) {}
    private static IdentitySequenceView decodeIdentitySequenceView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IdentitySequenceView(r.integer(1));
    }
    record IdentitySequence(String tenantId, String source) {}
    IdentitySequenceView read(IdentitySequence q) {
        return db.readBound("identity.sequence", "tenant text", AccessStore::decodeIdentitySequenceView, q.tenantId(), q.source());
    }
    record IdentityRevisionView(long rev) {}
    private static IdentityRevisionView decodeIdentityRevisionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IdentityRevisionView(r.integer(1));
    }
    record IdentityRevision(String tenantId, String source, String memberId) {}
    IdentityRevisionView read(IdentityRevision q) {
        return db.readBound("identity.revision", "tenant text text", AccessStore::decodeIdentityRevisionView, q.tenantId(), q.source(), q.memberId());
    }
    record IdentityReceive(String tenantId, String memberId, String source, long revision, String eventId, String digest, Long sequence) {}
    int write(IdentityReceive q) {
        return db.writeBound("identity.receive", "tenant text text int text text int?", q.tenantId(), q.memberId(), q.source(), q.revision(), q.eventId(), q.digest(), q.sequence());
    }
    record IdentitySweepContent(String tenantId, long expiresMs) {}
    int write(IdentitySweepContent q) {
        return db.writeBound("identity.sweepContent", "tenant tenant int", q.tenantId(), q.tenantId(), q.expiresMs());
    }
    record IdentitySweep(String tenantId, long expiresMs) {}
    int write(IdentitySweep q) {
        return db.writeBound("identity.sweep", "tenant int", q.tenantId(), q.expiresMs());
    }
    record IdentityPurge(String tenantId) {}
    int write(IdentityPurge q) {
        return db.writeBound("identity.purge", "tenant", q.tenantId());
    }
    record IdentityClearClaim(String tenantId, String stateHash) {}
    int write(IdentityClearClaim q) {
        return db.writeBound("identity.clearClaim", "tenant text", q.tenantId(), q.stateHash());
    }
    record IdentityErase(String tenantId, String contentId) {}
    int write(IdentityErase q) {
        return db.writeBound("identity.erase", "tenant text", q.tenantId(), q.contentId());
    }
    record DeliveryConsume(String eventId, String action, String digest, long occurredMs) {}
    int write(DeliveryConsume q) {
        return db.writeBound("delivery.consume", "text text text int", q.eventId(), q.action(), q.digest(), q.occurredMs());
    }
    record IdentityBlock(long sequence, String tenantId) {}
    int write(IdentityBlock q) {
        return db.writeBound("identity.block", "int tenant", q.sequence(), q.tenantId());
    }
    record IdentityAdvance(String tenantId, long identityGap) {}
    int write(IdentityAdvance q) {
        return db.writeBound("identity.advance", "tenant int", q.tenantId(), q.identityGap());
    }
    record IdentityFrozen(long identityFrozen, String tenantId) {}
    int write(IdentityFrozen q) {
        return db.writeBound("identity.frozen", "int tenant", q.identityFrozen(), q.tenantId());
    }
    record IdentityDenyAccount(long identityDenied, String tenantId, String memberId) {}
    int write(IdentityDenyAccount q) {
        return db.writeBound("identity.denyAccount", "int int tenant text", q.identityDenied(), q.identityDenied(), q.tenantId(), q.memberId());
    }
    record IdentityDenyApplication(long applicationDenied, String tenantId, String memberId) {}
    int write(IdentityDenyApplication q) {
        return db.writeBound("identity.denyApplication", "int int tenant text", q.applicationDenied(), q.applicationDenied(), q.tenantId(), q.memberId());
    }
    record IdentityWatermark(String tenantId, String source, String memberId, String scope) {}
    IdentityRevisionView read(IdentityWatermark q) {
        return db.readBound("identity.watermark", "tenant text text text", AccessStore::decodeIdentityRevisionView, q.tenantId(), q.source(), q.memberId(), q.scope());
    }
    record IdentityDelivered(String tenantId, String memberId, String source, long revision, String eventId, String digest, Long sequence, String scope) {}
    int write(IdentityDelivered q) {
        return db.writeBound("identity.delivered", "tenant text text int text text int? text", q.tenantId(), q.memberId(), q.source(), q.revision(), q.eventId(), q.digest(), q.sequence(), q.scope());
    }
    record AccessJournal(byte[] journal, String journalHash, String installationId, long position) {}
    int write(AccessJournal q) {
        return db.writeBound("access.journal", "blob? text? installation int", q.journal(), q.journalHash(), q.installationId(), q.position());
    }
    record AccessJournalReadView(String previous_hash, byte[] journal, String journal_hash) {}
    private static AccessJournalReadView decodeAccessJournalReadView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AccessJournalReadView(r.optionalText(1), r.optionalBytes(2), r.optionalText(3));
    }
    record AccessJournalRead(String installationId, long position) {}
    AccessJournalReadView read(AccessJournalRead q) {
        return db.readBound("access.journalRead", "installation int", AccessStore::decodeAccessJournalReadView, q.installationId(), q.position());
    }
    record AccessCandidatesView(String actor) {}
    private static AccessCandidatesView decodeAccessCandidatesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AccessCandidatesView(r.text(1));
    }
    record AccessCandidates(String tenantId, String memberId) {}
    java.util.List<AccessCandidatesView> list(AccessCandidates q) {
        return db.listBound("access.candidates", "tenant text", AccessStore::decodeAccessCandidatesView, q.tenantId(), q.memberId());
    }
    record AccessAuditListView(String actor, String action, String request_id, String digest, long occurred_ms) {}
    private static AccessAuditListView decodeAccessAuditListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AccessAuditListView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5));
    }
    record AccessAuditList(String tenantId, long occurredMs) {}
    java.util.List<AccessAuditListView> list(AccessAuditList q) {
        return db.listBound("access.auditList", "tenant int", AccessStore::decodeAccessAuditListView, q.tenantId(), q.occurredMs());
    }
    record AccessAuditListAt(String tenantId, long occurredMs) {}
    java.util.List<AccessAuditListView> list(AccessAuditListAt q) {
        return db.listBound("access.auditListAt", "tenant int", AccessStore::decodeAccessAuditListView, q.tenantId(), q.occurredMs());
    }
}
