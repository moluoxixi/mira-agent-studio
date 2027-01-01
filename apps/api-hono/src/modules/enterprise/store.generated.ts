// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  EnterpriseOriginalView: { tenant_id: 'text', call_id: 'text', installation_ref: 'text', space_id: 'text', member_id: 'text', identity_epoch: 'int', membership_epoch: 'int', job_id: 'text?', site_request_id: 'text?', step_id: 'text', ordinal: 'int', tool: 'text', action: 'text', input_digest: 'text', input_ref: 'text', state: 'text', revision: 'int', intent_ref: 'text?', intent_expires_ms: 'int', intent_revision: 'int', interaction_id: 'text?', interaction_round: 'int', interaction_revision: 'int', operation_id: 'text?', operation_revision: 'int', operation_status: 'text?', receipt_ref: 'text?', updated_ms: 'int' },
  EnterpriseOriginalEnvelopeView: { tenant_id: 'text', outbox_id: 'text', call_id: 'text', call_revision: 'int', request_hash: 'text', session_ref: 'text', interaction_id: 'text', envelope_ref: 'text', request_id: 'text', command: 'text', delivery: 'text', created_ms: 'int', claimed_ms: 'int?', probe: 'int', expires_ms: 'int', price_e8: 'int', consumed_ms: 'int?', dispatch_epoch: 'text?', operation_id: 'text?', intent_revision: 'int?', settled_ms: 'int?' },
  EnterpriseCancellableReadsView: { job_id: 'text?', call_id: 'text', tool: 'text' },
  EnterpriseEventView: { tenant_id: 'text', installation_ref: 'text', event_id: 'text', digest: 'text', call_id: 'text', operation_id: 'text', operation_revision: 'int', status: 'text', occurred_ms: 'int', received_ms: 'int' },
  EnterpriseByOperationView: { call_id: 'text' },
  EnterpriseIntentEvidenceView: { tenant_id: 'text', call_id: 'text', call_revision: 'int', confirmation_id: 'text', member_id: 'text', input_digest: 'text', decision: 'text', confirmed_ms: 'int', expires_ms: 'int' },
  RecoveryDocumentsView: { object_id: 'text', content_id: 'text', purpose: 'text', digest: 'text', created_ms: 'int', bound: 'int', shared: 'int' },
  EnterpriseTicketView: { receipt_id: 'text', operation_id: 'text', operation_revision: 'int' },
  EnterpriseCostOriginsView: { origin: 'text', uncertain: 'int' },
  EnterpriseSupplyView: { proof_digest: 'text', content_id: 'text' },
  EnterpriseBilledCallView: { job_id: 'text', call_id: 'text', consumed_ms: 'int', operation_id: 'text?' },
} as const

export class EnterpriseStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  enterpriseOriginal(q: Readonly<{ tenantId: string, installationRef: string, jobId: string, stepId: string, ordinal: number }>) {
    return this.#db.readBound('enterprise.original', 'tenant text text text int', [q.tenantId, q.installationRef, q.jobId, q.stepId, q.ordinal], views.EnterpriseOriginalView)
  }
  enterprisePrepare(q: Readonly<{ tenantId: string, callId: string, installationRef: string, spaceId: string, memberId: string, identityEpoch: number, membershipEpoch: number, jobId: string | null, stepId: string, ordinal: number, tool: string, action: string, inputDigest: string, inputRef: string, state: string, updatedMs: number }>) {
    return this.#db.writeBound('enterprise.prepare', 'tenant text text text text int int text? text int text text text text text int', [q.tenantId, q.callId, q.installationRef, q.spaceId, q.memberId, q.identityEpoch, q.membershipEpoch, q.jobId, q.stepId, q.ordinal, q.tool, q.action, q.inputDigest, q.inputRef, q.state, q.updatedMs])
  }
  enterpriseSite(q: Readonly<{ tenantId: string, installationRef: string, spaceId: string, memberId: string, siteRequestId: string }>) {
    return this.#db.readBound('enterprise.site', 'tenant text text text text', [q.tenantId, q.installationRef, q.spaceId, q.memberId, q.siteRequestId], views.EnterpriseOriginalView)
  }
  enterprisePrepareSite(q: Readonly<{ tenantId: string, callId: string, installationRef: string, spaceId: string, memberId: string, identityEpoch: number, membershipEpoch: number, siteRequestId: string | null, inputDigest: string, inputRef: string, updatedMs: number }>) {
    return this.#db.writeBound('enterprise.prepareSite', 'tenant text text text text int int text? text text int', [q.tenantId, q.callId, q.installationRef, q.spaceId, q.memberId, q.identityEpoch, q.membershipEpoch, q.siteRequestId, q.inputDigest, q.inputRef, q.updatedMs])
  }
  enterpriseCall(q: Readonly<{ tenantId: string, callId: string }>) {
    return this.#db.readBound('enterprise.call', 'tenant text', [q.tenantId, q.callId], views.EnterpriseOriginalView)
  }
  enterpriseIntent(q: Readonly<{ tenantId: string, callId: string, callRevision: number, confirmationId: string, memberId: string, inputDigest: string, decision: string, confirmedMs: number, expiresMs: number }>) {
    return this.#db.writeBound('enterprise.intent', 'tenant text int text text text text int int', [q.tenantId, q.callId, q.callRevision, q.confirmationId, q.memberId, q.inputDigest, q.decision, q.confirmedMs, q.expiresMs])
  }
  enterpriseConfirm(q: Readonly<{ state: string, intentRef: string | null, intentExpiresMs: number, updatedMs: number, tenantId: string, callId: string, revision: number }>) {
    return this.#db.writeBound('enterprise.confirm', 'text text? int int tenant text int', [q.state, q.intentRef, q.intentExpiresMs, q.updatedMs, q.tenantId, q.callId, q.revision])
  }
  enterpriseSend(q: Readonly<{ updatedMs: number, tenantId: string, callId: string, revision: number, state: string }>) {
    return this.#db.writeBound('enterprise.send', 'int tenant text int text', [q.updatedMs, q.tenantId, q.callId, q.revision, q.state])
  }
  enterprisePermit(q: Readonly<{ tenantId: string, outboxId: string, callId: string, callRevision: number, requestHash: string, sessionRef: string, interactionId: string, probe: number, expiresMs: number, priceE8: number, envelopeRef: string, requestId: string, command: string, createdMs: number }>) {
    return this.#db.writeBound('enterprise.permit', 'tenant text text int text text text int int int text text text int', [q.tenantId, q.outboxId, q.callId, q.callRevision, q.requestHash, q.sessionRef, q.interactionId, q.probe, q.expiresMs, q.priceE8, q.envelopeRef, q.requestId, q.command, q.createdMs])
  }
  enterpriseOriginalEnvelope(q: Readonly<{ tenantId: string, callId: string, command: string, requestId: string }>) {
    return this.#db.readBound('enterprise.originalEnvelope', 'tenant text text text', [q.tenantId, q.callId, q.command, q.requestId], views.EnterpriseOriginalEnvelopeView)
  }
  enterpriseClaim(q: Readonly<{ claimedMs: number | null, tenantId: string, outboxId: string, expiresMs: number }>) {
    return this.#db.writeBound('enterprise.claim', 'int? tenant text int', [q.claimedMs, q.tenantId, q.outboxId, q.expiresMs])
  }
  enterpriseDelivered(q: Readonly<{ delivery: string, tenantId: string, outboxId: string }>) {
    return this.#db.writeBound('enterprise.delivered', 'text tenant text', [q.delivery, q.tenantId, q.outboxId])
  }
  enterpriseLookup(q: Readonly<{ tenantId: string, outboxId: string, callId: string }>) {
    return this.#db.readBound('enterprise.lookup', 'tenant text text', [q.tenantId, q.outboxId, q.callId], views.EnterpriseOriginalEnvelopeView)
  }
  enterpriseConsume(q: Readonly<{ consumedMs: number | null, dispatchEpoch: string | null, operationId: string | null, intentRevision: number | null, tenantId: string, outboxId: string, callId: string, callRevision: number, expiresMs: number }>) {
    return this.#db.writeBound('enterprise.consume', 'int? text? text? int? tenant text text int int', [q.consumedMs, q.dispatchEpoch, q.operationId, q.intentRevision, q.tenantId, q.outboxId, q.callId, q.callRevision, q.expiresMs])
  }
  enterpriseConsumed(q: Readonly<{ tenantId: string, callId: string }>) {
    return this.#db.readBound('enterprise.consumed', 'tenant text', [q.tenantId, q.callId], views.EnterpriseOriginalEnvelopeView)
  }
  enterpriseCancellableReads(q: Readonly<{ tenantId: string, installationRef: string, spaceId: string, memberId: string, identityEpoch: number, membershipEpoch: number, callIds: string }>) {
    return this.#db.listBound('enterprise.cancellableReads', 'tenant text text text text int int', [q.tenantId, q.callIds, q.installationRef, q.spaceId, q.memberId, q.identityEpoch, q.membershipEpoch], views.EnterpriseCancellableReadsView)
  }
  enterpriseLatest(q: Readonly<{ tenantId: string, callId: string }>) {
    return this.#db.readBound('enterprise.latest', 'tenant text', [q.tenantId, q.callId], views.EnterpriseOriginalEnvelopeView)
  }
  enterpriseSettled(q: Readonly<{ settledMs: number | null, tenantId: string, outboxId: string }>) {
    return this.#db.writeBound('enterprise.settled', 'int? tenant text', [q.settledMs, q.tenantId, q.outboxId])
  }
  enterpriseOutcome(q: Readonly<{ state: string, operationId: string | null, operationRevision: number, operationStatus: string | null, interactionId: string | null, interactionRound: number, interactionRevision: number, receiptRef: string | null, intentRevision: number, updatedMs: number, tenantId: string, callId: string, revision: number }>) {
    return this.#db.writeBound('enterprise.outcome', 'text text? int text? text? int int text? int int tenant text int', [q.state, q.operationId, q.operationRevision, q.operationStatus, q.interactionId, q.interactionRound, q.interactionRevision, q.receiptRef, q.intentRevision, q.updatedMs, q.tenantId, q.callId, q.revision])
  }
  enterpriseEvent(q: Readonly<{ tenantId: string, installationRef: string, eventId: string }>) {
    return this.#db.readBound('enterprise.event', 'tenant text text', [q.tenantId, q.installationRef, q.eventId], views.EnterpriseEventView)
  }
  enterpriseReceive(q: Readonly<{ tenantId: string, installationRef: string, eventId: string, digest: string, callId: string, operationId: string, operationRevision: number, status: string, occurredMs: number, receivedMs: number }>) {
    return this.#db.writeBound('enterprise.receive', 'tenant text text text text text int text int int', [q.tenantId, q.installationRef, q.eventId, q.digest, q.callId, q.operationId, q.operationRevision, q.status, q.occurredMs, q.receivedMs])
  }
  enterpriseProgress(q: Readonly<{ tenantId: string, installationRef: string, callId: string, operationId: string }>) {
    return this.#db.readBound('enterprise.progress', 'tenant text text text', [q.tenantId, q.installationRef, q.callId, q.operationId], views.EnterpriseEventView)
  }
  enterpriseByOperation(q: Readonly<{ tenantId: string, installationRef: string, spaceId: string, memberId: string, operationId: string }>) {
    return this.#db.readBound('enterprise.byOperation', 'tenant text text text text', [q.tenantId, q.installationRef, q.spaceId, q.memberId, q.operationId], views.EnterpriseByOperationView)
  }
  enterprisePurchaseOperation(q: Readonly<{ tenantId: string, installationRef: string, spaceId: string, operationId: string }>) {
    return this.#db.readBound('enterprise.purchaseOperation', 'tenant text text text', [q.tenantId, q.installationRef, q.spaceId, q.operationId], views.EnterpriseByOperationView)
  }
  enterpriseRetry(q: Readonly<{ updatedMs: number, tenantId: string, callId: string, revision: number }>) {
    return this.#db.writeBound('enterprise.retry', 'int tenant text int', [q.updatedMs, q.tenantId, q.callId, q.revision])
  }
  enterpriseIntentEvidence(q: Readonly<{ tenantId: string, callId: string, confirmationId: string }>) {
    return this.#db.readBound('enterprise.intentEvidence', 'tenant text text', [q.tenantId, q.callId, q.confirmationId], views.EnterpriseIntentEvidenceView)
  }
  recoveryDocuments(q: Readonly<{ tenantId: string, category: string, cutoff: number }>) {
    return this.#db.listBound('recovery.documents', 'tenant text int', [q.tenantId, q.category, q.cutoff], views.RecoveryDocumentsView)
  }
  enterpriseStoreReceipt(q: Readonly<{ tenantId: string, installationRef: string, callId: string, operationId: string, receiptId: string, operationRevision: number, receivedMs: number }>) {
    return this.#db.writeBound('enterprise.storeReceipt', 'tenant text text text text int int', [q.tenantId, q.installationRef, q.callId, q.operationId, q.receiptId, q.operationRevision, q.receivedMs])
  }
  enterpriseTicket(q: Readonly<{ tenantId: string, installationRef: string, callId: string }>) {
    return this.#db.readBound('enterprise.ticket', 'tenant text text', [q.tenantId, q.installationRef, q.callId], views.EnterpriseTicketView)
  }
  enterpriseByReceipt(q: Readonly<{ tenantId: string, installationRef: string, spaceId: string, memberId: string, receiptId: string }>) {
    return this.#db.readBound('enterprise.byReceipt', 'tenant text text text text', [q.tenantId, q.installationRef, q.spaceId, q.memberId, q.receiptId], views.EnterpriseByOperationView)
  }
  enterpriseCostOrigins(q: Readonly<{ tenantId: string, jobId: string | null }>) {
    return this.#db.listBound('enterprise.costOrigins', 'tenant text?', [q.tenantId, q.jobId], views.EnterpriseCostOriginsView)
  }
  enterpriseSupply(q: Readonly<{ tenantId: string, spaceId: string, bindingDigest: string }>) {
    return this.#db.readBound('enterprise.supply', 'tenant text text', [q.tenantId, q.spaceId, q.bindingDigest], views.EnterpriseSupplyView)
  }
  enterpriseProve(q: Readonly<{ tenantId: string, spaceId: string, bindingDigest: string, proofDigest: string, contentId: string }>) {
    return this.#db.writeBound('enterprise.prove', 'tenant text text text text', [q.tenantId, q.spaceId, q.bindingDigest, q.proofDigest, q.contentId])
  }
  enterpriseBilledCall(q: Readonly<{ tenantId: string, outboxId: string }>) {
    return this.#db.readBound('enterprise.billedCall', 'tenant text', [q.tenantId, q.outboxId], views.EnterpriseBilledCallView)
  }
}
