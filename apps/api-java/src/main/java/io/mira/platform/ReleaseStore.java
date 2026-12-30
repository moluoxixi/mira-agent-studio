// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class ReleaseStore {
    private final BoundStatements db;
    ReleaseStore(BoundStatements db) { this.db = db; }
    record AgentGetView(String space_id, long next_version, String creator) {}
    private static AgentGetView decodeAgentGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentGetView(r.text(1), r.integer(2), r.text(3));
    }
    record AgentGet(String tenantId, String agentId) {}
    AgentGetView read(AgentGet q) {
        return db.readBound("agent.get", "tenant text", ReleaseStore::decodeAgentGetView, q.tenantId(), q.agentId());
    }
    record AgentCountView(long n) {}
    private static AgentCountView decodeAgentCountView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentCountView(r.integer(1));
    }
    record AgentCount(String tenantId, String spaceId) {}
    AgentCountView read(AgentCount q) {
        return db.readBound("agent.count", "tenant text", ReleaseStore::decodeAgentCountView, q.tenantId(), q.spaceId());
    }
    record AgentStart(String tenantId, String agentId, String spaceId, String creator, long createdMs) {}
    int write(AgentStart q) {
        return db.writeBound("agent.start", "tenant text text text int", q.tenantId(), q.agentId(), q.spaceId(), q.creator(), q.createdMs());
    }
    record AgentNumber(String tenantId, String spaceId, String agentId, long nextVersion) {}
    int write(AgentNumber q) {
        return db.writeBound("agent.number", "tenant text text int", q.tenantId(), q.spaceId(), q.agentId(), q.nextVersion());
    }
    record AgentSave(String draftId, long nextRevision, String author, String title, String contentId, String digest, Long sourceVersion, long changedMs, String tenantId, String spaceId, String agentId, long expectedRevision) {}
    int write(AgentSave q) {
        return db.writeBound("agent.save", "text int text text text text int? int tenant text text int text text", q.draftId(), q.nextRevision(), q.author(), q.title(), q.contentId(), q.digest(), q.sourceVersion(), q.changedMs(), q.tenantId(), q.spaceId(), q.agentId(), q.expectedRevision(), q.author(), q.draftId());
    }
    record AgentDraftView(String draft_id, long draft_rev, String agent_id, String author, String title, String content_id, String digest, Long source_version, long archived, String space_id) implements Projections.AgentContent, Projections.DraftRevision {}
    private static AgentDraftView decodeAgentDraftView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentDraftView(r.text(1), r.integer(2), r.text(3), r.text(4), r.text(5), r.text(6), r.text(7), r.optionalInteger(8), r.integer(9), r.text(10));
    }
    record AgentDraft(String tenantId, String draftId) {}
    AgentDraftView read(AgentDraft q) {
        return db.readBound("agent.draft", "tenant text", ReleaseStore::decodeAgentDraftView, q.tenantId(), q.draftId());
    }
    record AgentArchive(String tenantId, String draftId, long draftRev, String author, String spaceId, String agentId) {}
    int write(AgentArchive q) {
        return db.writeBound("agent.archive", "tenant text int text text text", q.tenantId(), q.draftId(), q.draftRev(), q.author(), q.spaceId(), q.agentId());
    }
    record AgentDraftRevisionView(long revision) {}
    private static AgentDraftRevisionView decodeAgentDraftRevisionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentDraftRevisionView(r.integer(1));
    }
    record AgentDraftRevision(String tenantId, String spaceId, String author) {}
    AgentDraftRevisionView read(AgentDraftRevision q) {
        return db.readBound("agent.draftRevision", "tenant text text", ReleaseStore::decodeAgentDraftRevisionView, q.tenantId(), q.spaceId(), q.author());
    }
    record AgentDraftsView(String agentId, String draftId, long revision, String title, Long sourceVersion, long changedMs) {}
    private static AgentDraftsView decodeAgentDraftsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentDraftsView(r.text(1), r.text(2), r.integer(3), r.text(4), r.optionalInteger(5), r.integer(6));
    }
    record AgentDrafts(String tenantId, String spaceId, String author, long beforeMs, String beforeDraftId, long take) {}
    java.util.List<AgentDraftsView> list(AgentDrafts q) {
        return db.listBound("agent.drafts", "tenant text text int text limit", ReleaseStore::decodeAgentDraftsView, q.tenantId(), q.spaceId(), q.author(), q.beforeMs(), q.beforeDraftId(), q.take());
    }
    record AgentVersionRevision(String tenantId, String spaceId) {}
    AgentDraftRevisionView read(AgentVersionRevision q) {
        return db.readBound("agent.versionRevision", "tenant text", ReleaseStore::decodeAgentDraftRevisionView, q.tenantId(), q.spaceId());
    }
    record AgentVersionsView(String agentId, long version, String title, String state, long publishedMs, String reviewId) {}
    private static AgentVersionsView decodeAgentVersionsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentVersionsView(r.text(1), r.integer(2), r.text(3), r.text(4), r.integer(5), r.text(6));
    }
    record AgentVersions(String tenantId, String spaceId, String state, long beforeMs, String beforeAgentId, long beforeVersion, long take) {}
    java.util.List<AgentVersionsView> list(AgentVersions q) {
        return db.listBound("agent.versions", "tenant text text? int text int limit", ReleaseStore::decodeAgentVersionsView, q.tenantId(), q.spaceId(), q.state(), q.beforeMs(), q.beforeAgentId(), q.beforeVersion(), q.take());
    }
    record AgentReleaseView(String tenant_id, String agent_id, long version, String review_id, String title, String content_id, String digest, String publisher, long member_epoch, long identity_epoch, String model_id, long model_ver, String environment_id, long environment_rev, long published_ms, Long withdrawn_ms, String state, String space_id) implements Projections.AgentContent {}
    private static AgentReleaseView decodeAgentReleaseView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentReleaseView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.text(7), r.text(8), r.integer(9), r.integer(10), r.text(11), r.integer(12), r.text(13), r.integer(14), r.integer(15), r.optionalInteger(16), r.text(17), r.text(18));
    }
    record AgentRelease(String tenantId, String agentId, long version) {}
    AgentReleaseView read(AgentRelease q) {
        return db.readBound("agent.release", "tenant text int", ReleaseStore::decodeAgentReleaseView, q.tenantId(), q.agentId(), q.version());
    }
    record AgentSampleRev(String tenantId, String agentId) {}
    AgentDraftRevisionView read(AgentSampleRev q) {
        return db.readBound("agent.sampleRev", "tenant text", ReleaseStore::decodeAgentDraftRevisionView, q.tenantId(), q.agentId());
    }
    record AgentSamplesView(String tenant_id, String agent_id, long revision, String sample_id, long position, String fingerprint, String content_id, long created_ms, String curator, Long curator_epoch, Long curator_membership) {}
    private static AgentSamplesView decodeAgentSamplesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentSamplesView(r.text(1), r.text(2), r.integer(3), r.text(4), r.integer(5), r.text(6), r.text(7), r.integer(8), r.optionalText(9), r.optionalInteger(10), r.optionalInteger(11));
    }
    record AgentSamples(String tenantId, String agentId, long revision) {}
    java.util.List<AgentSamplesView> list(AgentSamples q) {
        return db.listBound("agent.samples", "tenant text int", ReleaseStore::decodeAgentSamplesView, q.tenantId(), q.agentId(), q.revision());
    }
    record AgentSample(String tenantId, String agentId, long revision, String sampleId, long position, String fingerprint, String contentId, long createdMs) {}
    int write(AgentSample q) {
        return db.writeBound("agent.sample", "tenant text int text int text text int", q.tenantId(), q.agentId(), q.revision(), q.sampleId(), q.position(), q.fingerprint(), q.contentId(), q.createdMs());
    }
    record AgentCurate(String tenantId, String agentId, String contentId, String curator, long curatorEpoch, long curatorMembership) {}
    int write(AgentCurate q) {
        return db.writeBound("agent.curate", "tenant text text text int int", q.tenantId(), q.agentId(), q.contentId(), q.curator(), q.curatorEpoch(), q.curatorMembership());
    }
    record AgentTrial(String tenantId, String runId, String draftId, long draftRev, long sampleRev, String sampleId, String fingerprint, String delivery, String evidence) {}
    int write(AgentTrial q) {
        return db.writeBound("agent.trial", "tenant text text int int text text text text", q.tenantId(), q.runId(), q.draftId(), q.draftRev(), q.sampleRev(), q.sampleId(), q.fingerprint(), q.delivery(), q.evidence());
    }
    record AgentResultView(String tenant_id, String run_id, String kind, String target_id, long target_rev, String digest, String actor, String space_id, String state, long created_ms, Long finished_ms, String proof_id, String delivery) {}
    private static AgentResultView decodeAgentResultView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentResultView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.text(7), r.text(8), r.text(9), r.integer(10), r.optionalInteger(11), r.optionalText(12), r.text(13));
    }
    record AgentResult(String tenantId, String runId, String actor, String spaceId) {}
    AgentResultView read(AgentResult q) {
        return db.readBound("agent.result", "tenant text text text", ReleaseStore::decodeAgentResultView, q.tenantId(), q.runId(), q.actor(), q.spaceId());
    }
    record AgentInterruptedView(String run_id, String actor, String space_id, String allocation_id) {}
    private static AgentInterruptedView decodeAgentInterruptedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentInterruptedView(r.text(1), r.text(2), r.text(3), r.text(4));
    }
    record AgentInterrupted(String tenantId) {}
    java.util.List<AgentInterruptedView> list(AgentInterrupted q) {
        return db.listBound("agent.interrupted", "tenant", ReleaseStore::decodeAgentInterruptedView, q.tenantId());
    }
    record AgentEvidenceView(String sample_id, String fingerprint, String run_id, String proof_id) {}
    private static AgentEvidenceView decodeAgentEvidenceView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentEvidenceView(r.text(1), r.text(2), r.text(3), r.optionalText(4));
    }
    record AgentEvidence(String tenantId, String draftId, long draftRev, long sampleRev, String delivery, String evidence, String spaceId, Long finishedMs) {}
    java.util.List<AgentEvidenceView> list(AgentEvidence q) {
        return db.listBound("agent.evidence", "tenant text int int text text text int?", ReleaseStore::decodeAgentEvidenceView, q.tenantId(), q.draftId(), q.draftRev(), q.sampleRev(), q.delivery(), q.evidence(), q.spaceId(), q.finishedMs());
    }
    record AgentSubmit(String tenantId, String reviewId, String draftId, long draftRev, String agentId, Long reservedVersion, long sampleRev, String evidence, long verified, long votes) {}
    int write(AgentSubmit q) {
        return db.writeBound("agent.submit", "tenant text text int text int? int text int int", q.tenantId(), q.reviewId(), q.draftId(), q.draftRev(), q.agentId(), q.reservedVersion(), q.sampleRev(), q.evidence(), q.verified(), q.votes());
    }
    record AgentReviewInProgressView(String review_id) {}
    private static AgentReviewInProgressView decodeAgentReviewInProgressView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentReviewInProgressView(r.text(1));
    }
    record AgentReviewInProgress(String tenantId, String spaceId, String author, String draftId, long draftRev, String evidence) {}
    AgentReviewInProgressView read(AgentReviewInProgress q) {
        return db.readBound("agent.reviewInProgress", "tenant text text text int text", ReleaseStore::decodeAgentReviewInProgressView, q.tenantId(), q.spaceId(), q.author(), q.draftId(), q.draftRev(), q.evidence());
    }
    record AgentCandidateView(String tenant_id, String review_id, String draft_id, long draft_rev, String agent_id, Long reserved_version, long sample_rev, String evidence, long verified, long votes, long revision, String author, String space_id, String digest, String state, long submitted_ms, String reviewer, String title, String content_id, String draft_digest, Long source_version, long archived, Long published_version) implements Projections.AgentContent, Projections.DraftRevision {}
    private static AgentCandidateView decodeAgentCandidateView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentCandidateView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.optionalInteger(6), r.integer(7), r.text(8), r.integer(9), r.integer(10), r.integer(11), r.text(12), r.text(13), r.text(14), r.text(15), r.integer(16), r.optionalText(17), r.text(18), r.text(19), r.text(20), r.optionalInteger(21), r.integer(22), r.optionalInteger(23));
    }
    record AgentCandidate(String tenantId, String spaceId, String reviewId) {}
    AgentCandidateView read(AgentCandidate q) {
        return db.readBound("agent.candidate", "tenant text text", ReleaseStore::decodeAgentCandidateView, q.tenantId(), q.spaceId(), q.reviewId());
    }
    record AgentCandidates(String tenantId, String spaceId) {}
    java.util.List<AgentCandidateView> list(AgentCandidates q) {
        return db.listBound("agent.candidates", "tenant text", ReleaseStore::decodeAgentCandidateView, q.tenantId(), q.spaceId());
    }
    record AgentAdvance(String tenantId, String reviewId, long revision) {}
    int write(AgentAdvance q) {
        return db.writeBound("agent.advance", "tenant text int", q.tenantId(), q.reviewId(), q.revision());
    }
    record AgentCancel(Long decidedMs, String tenantId, String reviewId, String author) {}
    int write(AgentCancel q) {
        return db.writeBound("agent.cancel", "int? tenant text text", q.decidedMs(), q.tenantId(), q.reviewId(), q.author());
    }
    record AgentVote(String tenantId, String reviewId, String reviewer, String personHash, long membershipEpoch, String decision, long votedMs) {}
    int write(AgentVote q) {
        return db.writeBound("agent.vote", "tenant text text text int text int", q.tenantId(), q.reviewId(), q.reviewer(), q.personHash(), q.membershipEpoch(), q.decision(), q.votedMs());
    }
    record AgentVotesView(String tenant_id, String review_id, String reviewer, String person_hash, long membership_epoch, String decision, long voted_ms) {}
    private static AgentVotesView decodeAgentVotesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentVotesView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.integer(7));
    }
    record AgentVotes(String tenantId, String reviewId) {}
    java.util.List<AgentVotesView> list(AgentVotes q) {
        return db.listBound("agent.votes", "tenant text", ReleaseStore::decodeAgentVotesView, q.tenantId(), q.reviewId());
    }
    record AgentPublish(String tenantId, String agentId, long version, String reviewId, String title, String contentId, String digest, String publisher, long memberEpoch, long identityEpoch, String modelId, long modelVer, String environmentId, long environmentRev, long publishedMs) {}
    int write(AgentPublish q) {
        return db.writeBound("agent.publish", "tenant text int text text text text text int int text int text int int", q.tenantId(), q.agentId(), q.version(), q.reviewId(), q.title(), q.contentId(), q.digest(), q.publisher(), q.memberEpoch(), q.identityEpoch(), q.modelId(), q.modelVer(), q.environmentId(), q.environmentRev(), q.publishedMs());
    }
    record AgentWithdraw(Long withdrawnMs, String tenantId, String agentId, long version) {}
    int write(AgentWithdraw q) {
        return db.writeBound("agent.withdraw", "int? tenant text int", q.withdrawnMs(), q.tenantId(), q.agentId(), q.version());
    }
    record AgentDependency(String tenantId, String agentId, long version, String kind, String assetId, long assetVer, String digest) {}
    int write(AgentDependency q) {
        return db.writeBound("agent.dependency", "tenant text int text text int text", q.tenantId(), q.agentId(), q.version(), q.kind(), q.assetId(), q.assetVer(), q.digest());
    }
    record GrantIssue(String tenantId, String basisId, String agentId, long version, String reviewId, String grantId, String targetKind, String targetId, String purpose, String payer, String allowedFields, String sponsorSpace) {}
    int write(GrantIssue q) {
        return db.writeBound("grant.issue", "tenant text text int text text text text text text text text?", q.tenantId(), q.basisId(), q.agentId(), q.version(), q.reviewId(), q.grantId(), q.targetKind(), q.targetId(), q.purpose(), q.payer(), q.allowedFields(), q.sponsorSpace());
    }
    record GrantGetView(String tenant_id, String basis_id, String agent_id, long version, String review_id, String grant_id, long grant_rev, String target_kind, String target_id, String purpose, String payer, String allowed_fields, String accepted_fields, String receiver, Long receiver_epoch, long revision, String state, String sponsor_space, String author, String digest, String review_state, long valid_from, long expires_ms, String grant_state, String policy_state, String policy_id, long policy_rev, String source, String release_state, String title, Long automatic, Long stopped_ms, Long finish_until, String reviewer, String publisher, String sponsor_member, Long sponsor_epoch, Long sponsor_identity, Long sponsor_revoked) implements Projections.Grant {}
    private static GrantGetView decodeGrantGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GrantGetView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.integer(7), r.text(8), r.text(9), r.text(10), r.text(11), r.text(12), r.optionalText(13), r.optionalText(14), r.optionalInteger(15), r.integer(16), r.text(17), r.optionalText(18), r.text(19), r.text(20), r.text(21), r.integer(22), r.integer(23), r.text(24), r.text(25), r.text(26), r.integer(27), r.text(28), r.text(29), r.text(30), r.optionalInteger(31), r.optionalInteger(32), r.optionalInteger(33), r.optionalText(34), r.text(35), r.optionalText(36), r.optionalInteger(37), r.optionalInteger(38), r.optionalInteger(39));
    }
    record GrantGet(String tenantId, String basisId) {}
    GrantGetView read(GrantGet q) {
        return db.readBound("grant.get", "tenant text", ReleaseStore::decodeGrantGetView, q.tenantId(), q.basisId());
    }
    record GrantListView(String tenant_id, String basis_id, String agent_id, long version, String review_id, String grant_id, long grant_rev, String target_kind, String target_id, String purpose, String payer, String allowed_fields, String accepted_fields, String receiver, Long receiver_epoch, long revision, String state, String sponsor_space, String author, String digest, String review_state, long valid_from, long expires_ms, String grant_state, String policy_state, String policy_id, long policy_rev, String source, String release_state, String title, Long automatic, Long activated_ms, Long stopped_ms, Long finish_until, String reviewer, String publisher, String sponsor_member, Long sponsor_epoch, Long sponsor_identity, Long sponsor_revoked) implements Projections.Grant {}
    private static GrantListView decodeGrantListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GrantListView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.integer(7), r.text(8), r.text(9), r.text(10), r.text(11), r.text(12), r.optionalText(13), r.optionalText(14), r.optionalInteger(15), r.integer(16), r.text(17), r.optionalText(18), r.text(19), r.text(20), r.text(21), r.integer(22), r.integer(23), r.text(24), r.text(25), r.text(26), r.integer(27), r.text(28), r.text(29), r.text(30), r.optionalInteger(31), r.optionalInteger(32), r.optionalInteger(33), r.optionalInteger(34), r.optionalText(35), r.text(36), r.optionalText(37), r.optionalInteger(38), r.optionalInteger(39), r.optionalInteger(40));
    }
    record GrantList(String tenantId, String spaceId, String targetIdAlternative) {}
    java.util.List<GrantListView> list(GrantList q) {
        return db.listBound("grant.list", "tenant text? text? text", ReleaseStore::decodeGrantListView, q.tenantId(), q.spaceId(), q.spaceId(), q.targetIdAlternative());
    }
    record GrantVisible(String tenantId, String purpose, String targetId, String targetIdAlternative, String basisIds) {}
    java.util.List<GrantGetView> list(GrantVisible q) {
        return db.listBound("grant.visible", "tenant text? text? text text? text", ReleaseStore::decodeGrantGetView, q.tenantId(), q.basisIds(), q.basisIds(), q.purpose(), q.targetId(), q.targetIdAlternative());
    }
    record GrantChange(String state, String tenantId, String basisId, long revision, String previousState) {}
    int write(GrantChange q) {
        return db.writeBound("grant.change", "text tenant text int text", q.state(), q.tenantId(), q.basisId(), q.revision(), q.previousState());
    }
    record GrantAccept(String receiver, Long receiverEpoch, String acceptedFields, String tenantId, String basisId, long revision) {}
    int write(GrantAccept q) {
        return db.writeBound("grant.accept", "text? int? text? tenant text int", q.receiver(), q.receiverEpoch(), q.acceptedFields(), q.tenantId(), q.basisId(), q.revision());
    }
    record GrantRestrict(String allowedFields, String acceptedFields, String tenantId, String basisId, long revision) {}
    int write(GrantRestrict q) {
        return db.writeBound("grant.restrict", "text text? tenant text int", q.allowedFields(), q.acceptedFields(), q.tenantId(), q.basisId(), q.revision());
    }
    record GrantNarrow(String acceptedFields, String tenantId, String basisId, long revision) {}
    int write(GrantNarrow q) {
        return db.writeBound("grant.narrow", "text? tenant text int", q.acceptedFields(), q.tenantId(), q.basisId(), q.revision());
    }
    record GrantScope(String tenantId, String basisId, long automatic, long activatedMs) {}
    int write(GrantScope q) {
        return db.writeBound("grant.scope", "tenant text int int", q.tenantId(), q.basisId(), q.automatic(), q.activatedMs());
    }
    record GrantStop(Long stoppedMs, Long finishUntil, String tenantId, String basisId) {}
    int write(GrantStop q) {
        return db.writeBound("grant.stop", "int? int? tenant text", q.stoppedMs(), q.finishUntil(), q.tenantId(), q.basisId());
    }
    record GrantSelectionView(String tenant_id, String agent_id, String space_id, String kind, long revision, String basis_id, String baseline, Long expires_ms, long changed_ms, Long basis_rev, Long baseline_rev) {}
    private static GrantSelectionView decodeGrantSelectionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GrantSelectionView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.optionalText(7), r.optionalInteger(8), r.integer(9), r.optionalInteger(10), r.optionalInteger(11));
    }
    record GrantSelection(String tenantId, String agentId, String spaceId, String kind) {}
    GrantSelectionView read(GrantSelection q) {
        return db.readBound("grant.selection", "tenant text text? text", ReleaseStore::decodeGrantSelectionView, q.tenantId(), q.agentId(), q.spaceId(), q.kind());
    }
    record GrantCurrentPilot(String tenantId, String agentId) {}
    GrantSelectionView read(GrantCurrentPilot q) {
        return db.readBound("grant.currentPilot", "tenant text", ReleaseStore::decodeGrantSelectionView, q.tenantId(), q.agentId());
    }
    record GrantClearPilot(String tenantId, String agentId, long expiresMs) {}
    int write(GrantClearPilot q) {
        return db.writeBound("grant.clearPilot", "tenant text int", q.tenantId(), q.agentId(), q.expiresMs());
    }
    record GrantSelect(String tenantId, String agentId, String spaceId, String kind, long revision, String basisId, String baseline, Long expiresMs, long changedMs, Long basisRev, Long baselineRev) {}
    int write(GrantSelect q) {
        return db.writeBound("grant.select", "tenant text text text int text text? int? int int? int?", q.tenantId(), q.agentId(), q.spaceId(), q.kind(), q.revision(), q.basisId(), q.baseline(), q.expiresMs(), q.changedMs(), q.basisRev(), q.baselineRev());
    }
    record GrantPilot(String tenantId, String basisId, long revision, String memberId, long membershipEpoch, String personHash) {}
    int write(GrantPilot q) {
        return db.writeBound("grant.pilot", "tenant text int text int text", q.tenantId(), q.basisId(), q.revision(), q.memberId(), q.membershipEpoch(), q.personHash());
    }
    record GrantIsPilotView(long present) {}
    private static GrantIsPilotView decodeGrantIsPilotView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GrantIsPilotView(r.integer(1));
    }
    record GrantIsPilot(String tenantId, String basisId, long revision, String memberId, long membershipEpoch, String personHash) {}
    GrantIsPilotView read(GrantIsPilot q) {
        return db.readBound("grant.isPilot", "tenant text int text int text", ReleaseStore::decodeGrantIsPilotView, q.tenantId(), q.basisId(), q.revision(), q.memberId(), q.membershipEpoch(), q.personHash());
    }
    record GrantMemberView(long membership_epoch, String role, long identity_epoch) {}
    private static GrantMemberView decodeGrantMemberView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GrantMemberView(r.integer(1), r.text(2), r.integer(3));
    }
    record GrantMember(String tenantId, String spaceId, String memberId) {}
    GrantMemberView read(GrantMember q) {
        return db.readBound("grant.member", "tenant text text", ReleaseStore::decodeGrantMemberView, q.tenantId(), q.spaceId(), q.memberId());
    }
    record GrantDirectView(long identity_epoch) {}
    private static GrantDirectView decodeGrantDirectView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GrantDirectView(r.integer(1));
    }
    record GrantDirect(String tenantId, String memberId) {}
    GrantDirectView read(GrantDirect q) {
        return db.readBound("grant.direct", "tenant text", ReleaseStore::decodeGrantDirectView, q.tenantId(), q.memberId());
    }
    record AgentDefaultEnvironmentView(String environment_id) {}
    private static AgentDefaultEnvironmentView decodeAgentDefaultEnvironmentView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new AgentDefaultEnvironmentView(r.text(1));
    }
    record AgentDefaultEnvironment(String tenantId, String spaceId) {}
    AgentDefaultEnvironmentView read(AgentDefaultEnvironment q) {
        return db.readBound("agent.defaultEnvironment", "tenant text", ReleaseStore::decodeAgentDefaultEnvironmentView, q.tenantId(), q.spaceId());
    }
    record ModelReleaseImpactView(long releases, long deployments, long pilots) {}
    private static ModelReleaseImpactView decodeModelReleaseImpactView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelReleaseImpactView(r.integer(1), r.integer(2), r.integer(3));
    }
    record ModelReleaseImpact(String tenantId, String modelId, long modelVer, long expiresMs) {}
    ModelReleaseImpactView read(ModelReleaseImpact q) {
        return db.readBound("model.releaseImpact", "tenant text int int int", ReleaseStore::decodeModelReleaseImpactView, q.tenantId(), q.modelId(), q.modelVer(), q.expiresMs(), q.expiresMs());
    }
    record ModelCandidateImpactView(String content_id) {}
    private static ModelCandidateImpactView decodeModelCandidateImpactView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelCandidateImpactView(r.text(1));
    }
    record ModelCandidateImpact(String tenantId) {}
    java.util.List<ModelCandidateImpactView> list(ModelCandidateImpact q) {
        return db.listBound("model.candidateImpact", "tenant", ReleaseStore::decodeModelCandidateImpactView, q.tenantId());
    }
    record GrantSponsorsView(String basis_id) {}
    private static GrantSponsorsView decodeGrantSponsorsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GrantSponsorsView(r.text(1));
    }
    record GrantSponsors(String tenantId, String sponsorSpace) {}
    java.util.List<GrantSponsorsView> list(GrantSponsors q) {
        return db.listBound("grant.sponsors", "tenant text", ReleaseStore::decodeGrantSponsorsView, q.tenantId(), q.sponsorSpace());
    }
    record GrantSponsor(String tenantId, String basisId, String sponsorSpace, String approver, long identityEpoch, long membershipEpoch, long approvedMs) {}
    int write(GrantSponsor q) {
        return db.writeBound("grant.sponsor", "tenant text text text int int int", q.tenantId(), q.basisId(), q.sponsorSpace(), q.approver(), q.identityEpoch(), q.membershipEpoch(), q.approvedMs());
    }
    record GrantUnsponsor(Long revokedMs, String revoker, String tenantId, String basisId) {}
    int write(GrantUnsponsor q) {
        return db.writeBound("grant.unsponsor", "int? text? tenant text", q.revokedMs(), q.revoker(), q.tenantId(), q.basisId());
    }
    record GrantFund(String tenantId, String originKey, String basisId, long basisRevision, String producerSpace) {}
    int write(GrantFund q) {
        return db.writeBound("grant.fund", "tenant text text int text?", q.tenantId(), q.originKey(), q.basisId(), q.basisRevision(), q.producerSpace());
    }
    record GrantFundingView(String tenant_id, String origin_key, String basis_id, long basis_revision, String producer_space) {}
    private static GrantFundingView decodeGrantFundingView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new GrantFundingView(r.text(1), r.text(2), r.text(3), r.integer(4), r.optionalText(5));
    }
    record GrantFunding(String tenantId, String originKey) {}
    GrantFundingView read(GrantFunding q) {
        return db.readBound("grant.funding", "tenant text", ReleaseStore::decodeGrantFundingView, q.tenantId(), q.originKey());
    }
    record IndexAgentsView(long position, String space_id, String agent_id, long version, String title, String digest) {}
    private static IndexAgentsView decodeIndexAgentsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexAgentsView(r.integer(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6));
    }
    record IndexAgents(String tenantId, long after) {}
    java.util.List<IndexAgentsView> list(IndexAgents q) {
        return db.listBound("index.agents", "tenant int", ReleaseStore::decodeIndexAgentsView, q.tenantId(), q.after());
    }
    record IndexDeploymentsView(long position, String basis_id, String agent_id, long version, String target_kind, String target_id, String source, Long automatic, Long sponsor_revoked, String release_state, String title, String digest, long matched) {}
    private static IndexDeploymentsView decodeIndexDeploymentsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new IndexDeploymentsView(r.integer(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.text(7), r.optionalInteger(8), r.optionalInteger(9), r.text(10), r.text(11), r.text(12), r.integer(13));
    }
    record IndexDeployments(String tenantId, long after) {}
    java.util.List<IndexDeploymentsView> list(IndexDeployments q) {
        return db.listBound("index.deployments", "tenant int", ReleaseStore::decodeIndexDeploymentsView, q.tenantId(), q.after());
    }
}
