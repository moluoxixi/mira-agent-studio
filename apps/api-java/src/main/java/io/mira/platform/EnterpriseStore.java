// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class EnterpriseStore {
    private final BoundStatements db;
    EnterpriseStore(BoundStatements db) { this.db = db; }
    record EnterpriseOriginalView(String tenant_id, String call_id, String installation_ref, String space_id, String member_id, long identity_epoch, long membership_epoch, String job_id, String site_request_id, String step_id, long ordinal, String tool, String action, String input_digest, String input_ref, String state, long revision, String intent_ref, long intent_expires_ms, long intent_revision, String interaction_id, long interaction_round, long interaction_revision, String operation_id, long operation_revision, String operation_status, String receipt_ref, long updated_ms) {}
    private static EnterpriseOriginalView decodeEnterpriseOriginalView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseOriginalView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.integer(6), r.integer(7), r.optionalText(8), r.optionalText(9), r.text(10), r.integer(11), r.text(12), r.text(13), r.text(14), r.text(15), r.text(16), r.integer(17), r.optionalText(18), r.integer(19), r.integer(20), r.optionalText(21), r.integer(22), r.integer(23), r.optionalText(24), r.integer(25), r.optionalText(26), r.optionalText(27), r.integer(28));
    }
    record EnterpriseOriginal(String tenantId, String installationRef, String jobId, String stepId, long ordinal) {}
    EnterpriseOriginalView read(EnterpriseOriginal q) {
        return db.readBound("enterprise.original", "tenant text text text int", EnterpriseStore::decodeEnterpriseOriginalView, q.tenantId(), q.installationRef(), q.jobId(), q.stepId(), q.ordinal());
    }
    record EnterprisePrepare(String tenantId, String callId, String installationRef, String spaceId, String memberId, long identityEpoch, long membershipEpoch, String jobId, String stepId, long ordinal, String tool, String action, String inputDigest, String inputRef, String state, long updatedMs) {}
    int write(EnterprisePrepare q) {
        return db.writeBound("enterprise.prepare", "tenant text text text text int int text? text int text text text text text int", q.tenantId(), q.callId(), q.installationRef(), q.spaceId(), q.memberId(), q.identityEpoch(), q.membershipEpoch(), q.jobId(), q.stepId(), q.ordinal(), q.tool(), q.action(), q.inputDigest(), q.inputRef(), q.state(), q.updatedMs());
    }
    record EnterpriseSite(String tenantId, String installationRef, String spaceId, String memberId, String siteRequestId) {}
    EnterpriseOriginalView read(EnterpriseSite q) {
        return db.readBound("enterprise.site", "tenant text text text text", EnterpriseStore::decodeEnterpriseOriginalView, q.tenantId(), q.installationRef(), q.spaceId(), q.memberId(), q.siteRequestId());
    }
    record EnterprisePrepareSite(String tenantId, String callId, String installationRef, String spaceId, String memberId, long identityEpoch, long membershipEpoch, String siteRequestId, String inputDigest, String inputRef, long updatedMs) {}
    int write(EnterprisePrepareSite q) {
        return db.writeBound("enterprise.prepareSite", "tenant text text text text int int text? text text int", q.tenantId(), q.callId(), q.installationRef(), q.spaceId(), q.memberId(), q.identityEpoch(), q.membershipEpoch(), q.siteRequestId(), q.inputDigest(), q.inputRef(), q.updatedMs());
    }
    record EnterpriseCall(String tenantId, String callId) {}
    EnterpriseOriginalView read(EnterpriseCall q) {
        return db.readBound("enterprise.call", "tenant text", EnterpriseStore::decodeEnterpriseOriginalView, q.tenantId(), q.callId());
    }
    record EnterpriseIntent(String tenantId, String callId, long callRevision, String confirmationId, String memberId, String inputDigest, String decision, long confirmedMs, long expiresMs) {}
    int write(EnterpriseIntent q) {
        return db.writeBound("enterprise.intent", "tenant text int text text text text int int", q.tenantId(), q.callId(), q.callRevision(), q.confirmationId(), q.memberId(), q.inputDigest(), q.decision(), q.confirmedMs(), q.expiresMs());
    }
    record EnterpriseConfirm(String state, String intentRef, long intentExpiresMs, long updatedMs, String tenantId, String callId, long revision) {}
    int write(EnterpriseConfirm q) {
        return db.writeBound("enterprise.confirm", "text text? int int tenant text int", q.state(), q.intentRef(), q.intentExpiresMs(), q.updatedMs(), q.tenantId(), q.callId(), q.revision());
    }
    record EnterpriseSend(long updatedMs, String tenantId, String callId, long revision, String state) {}
    int write(EnterpriseSend q) {
        return db.writeBound("enterprise.send", "int tenant text int text", q.updatedMs(), q.tenantId(), q.callId(), q.revision(), q.state());
    }
    record EnterprisePermit(String tenantId, String outboxId, String callId, long callRevision, String requestHash, String sessionRef, String interactionId, long probe, long expiresMs, long priceE8, String envelopeRef, String requestId, String command, long createdMs) {}
    int write(EnterprisePermit q) {
        return db.writeBound("enterprise.permit", "tenant text text int text text text int int int text text text int", q.tenantId(), q.outboxId(), q.callId(), q.callRevision(), q.requestHash(), q.sessionRef(), q.interactionId(), q.probe(), q.expiresMs(), q.priceE8(), q.envelopeRef(), q.requestId(), q.command(), q.createdMs());
    }
    record EnterpriseOriginalEnvelopeView(String tenant_id, String outbox_id, String call_id, long call_revision, String request_hash, String session_ref, String interaction_id, String envelope_ref, String request_id, String command, String delivery, long created_ms, Long claimed_ms, long probe, long expires_ms, long price_e8, Long consumed_ms, String dispatch_epoch, String operation_id, Long intent_revision, Long settled_ms) {}
    private static EnterpriseOriginalEnvelopeView decodeEnterpriseOriginalEnvelopeView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseOriginalEnvelopeView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.text(7), r.text(8), r.text(9), r.text(10), r.text(11), r.integer(12), r.optionalInteger(13), r.integer(14), r.integer(15), r.integer(16), r.optionalInteger(17), r.optionalText(18), r.optionalText(19), r.optionalInteger(20), r.optionalInteger(21));
    }
    record EnterpriseOriginalEnvelope(String tenantId, String callId, String command, String requestId) {}
    EnterpriseOriginalEnvelopeView read(EnterpriseOriginalEnvelope q) {
        return db.readBound("enterprise.originalEnvelope", "tenant text text text", EnterpriseStore::decodeEnterpriseOriginalEnvelopeView, q.tenantId(), q.callId(), q.command(), q.requestId());
    }
    record EnterpriseClaim(Long claimedMs, String tenantId, String outboxId, long expiresMs) {}
    int write(EnterpriseClaim q) {
        return db.writeBound("enterprise.claim", "int? tenant text int", q.claimedMs(), q.tenantId(), q.outboxId(), q.expiresMs());
    }
    record EnterpriseDelivered(String delivery, String tenantId, String outboxId) {}
    int write(EnterpriseDelivered q) {
        return db.writeBound("enterprise.delivered", "text tenant text", q.delivery(), q.tenantId(), q.outboxId());
    }
    record EnterpriseLookup(String tenantId, String outboxId, String callId) {}
    EnterpriseOriginalEnvelopeView read(EnterpriseLookup q) {
        return db.readBound("enterprise.lookup", "tenant text text", EnterpriseStore::decodeEnterpriseOriginalEnvelopeView, q.tenantId(), q.outboxId(), q.callId());
    }
    record EnterpriseConsume(Long consumedMs, String dispatchEpoch, String operationId, Long intentRevision, String tenantId, String outboxId, String callId, long callRevision, long expiresMs) {}
    int write(EnterpriseConsume q) {
        return db.writeBound("enterprise.consume", "int? text? text? int? tenant text text int int", q.consumedMs(), q.dispatchEpoch(), q.operationId(), q.intentRevision(), q.tenantId(), q.outboxId(), q.callId(), q.callRevision(), q.expiresMs());
    }
    record EnterpriseConsumed(String tenantId, String callId) {}
    EnterpriseOriginalEnvelopeView read(EnterpriseConsumed q) {
        return db.readBound("enterprise.consumed", "tenant text", EnterpriseStore::decodeEnterpriseOriginalEnvelopeView, q.tenantId(), q.callId());
    }
    record EnterpriseCancellableReadsView(String job_id, String call_id, String tool) {}
    private static EnterpriseCancellableReadsView decodeEnterpriseCancellableReadsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseCancellableReadsView(r.optionalText(1), r.text(2), r.text(3));
    }
    record EnterpriseCancellableReads(String tenantId, String installationRef, String spaceId, String memberId, long identityEpoch, long membershipEpoch, String callIds) {}
    java.util.List<EnterpriseCancellableReadsView> list(EnterpriseCancellableReads q) {
        return db.listBound("enterprise.cancellableReads", "tenant text text text text int int", EnterpriseStore::decodeEnterpriseCancellableReadsView, q.tenantId(), q.callIds(), q.installationRef(), q.spaceId(), q.memberId(), q.identityEpoch(), q.membershipEpoch());
    }
    record EnterpriseLatest(String tenantId, String callId) {}
    EnterpriseOriginalEnvelopeView read(EnterpriseLatest q) {
        return db.readBound("enterprise.latest", "tenant text", EnterpriseStore::decodeEnterpriseOriginalEnvelopeView, q.tenantId(), q.callId());
    }
    record EnterpriseSettled(Long settledMs, String tenantId, String outboxId) {}
    int write(EnterpriseSettled q) {
        return db.writeBound("enterprise.settled", "int? tenant text", q.settledMs(), q.tenantId(), q.outboxId());
    }
    record EnterpriseOutcome(String state, String operationId, long operationRevision, String operationStatus, String interactionId, long interactionRound, long interactionRevision, String receiptRef, long intentRevision, long updatedMs, String tenantId, String callId, long revision) {}
    int write(EnterpriseOutcome q) {
        return db.writeBound("enterprise.outcome", "text text? int text? text? int int text? int int tenant text int", q.state(), q.operationId(), q.operationRevision(), q.operationStatus(), q.interactionId(), q.interactionRound(), q.interactionRevision(), q.receiptRef(), q.intentRevision(), q.updatedMs(), q.tenantId(), q.callId(), q.revision());
    }
    record EnterpriseEventView(String tenant_id, String installation_ref, String event_id, String digest, String call_id, String operation_id, long operation_revision, String status, long occurred_ms, long received_ms) {}
    private static EnterpriseEventView decodeEnterpriseEventView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseEventView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.text(8), r.integer(9), r.integer(10));
    }
    record EnterpriseEvent(String tenantId, String installationRef, String eventId) {}
    EnterpriseEventView read(EnterpriseEvent q) {
        return db.readBound("enterprise.event", "tenant text text", EnterpriseStore::decodeEnterpriseEventView, q.tenantId(), q.installationRef(), q.eventId());
    }
    record EnterpriseReceive(String tenantId, String installationRef, String eventId, String digest, String callId, String operationId, long operationRevision, String status, long occurredMs, long receivedMs) {}
    int write(EnterpriseReceive q) {
        return db.writeBound("enterprise.receive", "tenant text text text text text int text int int", q.tenantId(), q.installationRef(), q.eventId(), q.digest(), q.callId(), q.operationId(), q.operationRevision(), q.status(), q.occurredMs(), q.receivedMs());
    }
    record EnterpriseProgress(String tenantId, String installationRef, String callId, String operationId) {}
    EnterpriseEventView read(EnterpriseProgress q) {
        return db.readBound("enterprise.progress", "tenant text text text", EnterpriseStore::decodeEnterpriseEventView, q.tenantId(), q.installationRef(), q.callId(), q.operationId());
    }
    record EnterpriseByOperationView(String call_id) {}
    private static EnterpriseByOperationView decodeEnterpriseByOperationView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseByOperationView(r.text(1));
    }
    record EnterpriseByOperation(String tenantId, String installationRef, String spaceId, String memberId, String operationId) {}
    EnterpriseByOperationView read(EnterpriseByOperation q) {
        return db.readBound("enterprise.byOperation", "tenant text text text text", EnterpriseStore::decodeEnterpriseByOperationView, q.tenantId(), q.installationRef(), q.spaceId(), q.memberId(), q.operationId());
    }
    record EnterprisePurchaseOperation(String tenantId, String installationRef, String spaceId, String operationId) {}
    EnterpriseByOperationView read(EnterprisePurchaseOperation q) {
        return db.readBound("enterprise.purchaseOperation", "tenant text text text", EnterpriseStore::decodeEnterpriseByOperationView, q.tenantId(), q.installationRef(), q.spaceId(), q.operationId());
    }
    record EnterpriseRetry(long updatedMs, String tenantId, String callId, long revision) {}
    int write(EnterpriseRetry q) {
        return db.writeBound("enterprise.retry", "int tenant text int", q.updatedMs(), q.tenantId(), q.callId(), q.revision());
    }
    record EnterpriseIntentEvidenceView(String tenant_id, String call_id, long call_revision, String confirmation_id, String member_id, String input_digest, String decision, long confirmed_ms, long expires_ms) {}
    private static EnterpriseIntentEvidenceView decodeEnterpriseIntentEvidenceView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseIntentEvidenceView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.text(7), r.integer(8), r.integer(9));
    }
    record EnterpriseIntentEvidence(String tenantId, String callId, String confirmationId) {}
    EnterpriseIntentEvidenceView read(EnterpriseIntentEvidence q) {
        return db.readBound("enterprise.intentEvidence", "tenant text text", EnterpriseStore::decodeEnterpriseIntentEvidenceView, q.tenantId(), q.callId(), q.confirmationId());
    }
    record RecoveryDocumentsView(String object_id, String content_id, String purpose, String digest, long created_ms, long bound, long shared) implements Projections.RecoveryTarget {}
    private static RecoveryDocumentsView decodeRecoveryDocumentsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RecoveryDocumentsView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.integer(7));
    }
    record RecoveryDocuments(String tenantId, String category, long cutoff) {}
    java.util.List<RecoveryDocumentsView> list(RecoveryDocuments q) {
        return db.listBound("recovery.documents", "tenant text int", EnterpriseStore::decodeRecoveryDocumentsView, q.tenantId(), q.category(), q.cutoff());
    }
    record EnterpriseStoreReceipt(String tenantId, String installationRef, String callId, String operationId, String receiptId, long operationRevision, long receivedMs) {}
    int write(EnterpriseStoreReceipt q) {
        return db.writeBound("enterprise.storeReceipt", "tenant text text text text int int", q.tenantId(), q.installationRef(), q.callId(), q.operationId(), q.receiptId(), q.operationRevision(), q.receivedMs());
    }
    record EnterpriseTicketView(String receipt_id, String operation_id, long operation_revision) {}
    private static EnterpriseTicketView decodeEnterpriseTicketView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseTicketView(r.text(1), r.text(2), r.integer(3));
    }
    record EnterpriseTicket(String tenantId, String installationRef, String callId) {}
    EnterpriseTicketView read(EnterpriseTicket q) {
        return db.readBound("enterprise.ticket", "tenant text text", EnterpriseStore::decodeEnterpriseTicketView, q.tenantId(), q.installationRef(), q.callId());
    }
    record EnterpriseByReceipt(String tenantId, String installationRef, String spaceId, String memberId, String receiptId) {}
    EnterpriseByOperationView read(EnterpriseByReceipt q) {
        return db.readBound("enterprise.byReceipt", "tenant text text text text", EnterpriseStore::decodeEnterpriseByOperationView, q.tenantId(), q.installationRef(), q.spaceId(), q.memberId(), q.receiptId());
    }
    record EnterpriseCostOriginsView(String origin, long uncertain) implements Projections.CostOrigin {}
    private static EnterpriseCostOriginsView decodeEnterpriseCostOriginsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseCostOriginsView(r.text(1), r.integer(2));
    }
    record EnterpriseCostOrigins(String tenantId, String jobId) {}
    java.util.List<EnterpriseCostOriginsView> list(EnterpriseCostOrigins q) {
        return db.listBound("enterprise.costOrigins", "tenant text?", EnterpriseStore::decodeEnterpriseCostOriginsView, q.tenantId(), q.jobId());
    }
    record EnterpriseSupplyView(String proof_digest, String content_id) {}
    private static EnterpriseSupplyView decodeEnterpriseSupplyView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseSupplyView(r.text(1), r.text(2));
    }
    record EnterpriseSupply(String tenantId, String spaceId, String bindingDigest) {}
    EnterpriseSupplyView read(EnterpriseSupply q) {
        return db.readBound("enterprise.supply", "tenant text text", EnterpriseStore::decodeEnterpriseSupplyView, q.tenantId(), q.spaceId(), q.bindingDigest());
    }
    record EnterpriseProve(String tenantId, String spaceId, String bindingDigest, String proofDigest, String contentId) {}
    int write(EnterpriseProve q) {
        return db.writeBound("enterprise.prove", "tenant text text text text", q.tenantId(), q.spaceId(), q.bindingDigest(), q.proofDigest(), q.contentId());
    }
    record EnterpriseBilledCallView(String job_id, String call_id, long consumed_ms, String operation_id) {}
    private static EnterpriseBilledCallView decodeEnterpriseBilledCallView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseBilledCallView(r.text(1), r.text(2), r.integer(3), r.optionalText(4));
    }
    record EnterpriseBilledCall(String tenantId, String outboxId) {}
    EnterpriseBilledCallView read(EnterpriseBilledCall q) {
        return db.readBound("enterprise.billedCall", "tenant text", EnterpriseStore::decodeEnterpriseBilledCallView, q.tenantId(), q.outboxId());
    }
}
