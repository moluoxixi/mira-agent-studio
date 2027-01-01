// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  AccessCurrentView: { identity_epoch: 'int', node: 'int', issuer_key: 'text', subject_key: 'text' },
  AccessSpaceView: { membership_epoch: 'int', role: 'text' },
  AccessReceiptView: { digest: 'text', receipt: 'blob', receipt_hash: 'text' },
  AccessSessionView: { tenant_id: 'text', member_id: 'text', session_id: 'text', identity_epoch: 'int' },
  AccessLiveView: { granted: 'text', rights_until: 'int' },
  AccessCutView: { position: 'int', chain_hash: 'text' },
  AccessUnpublishedView: { installation_id: 'text', position: 'int', event_hash: 'text', chain_hash: 'text', previous_hash: 'text?', kind: 'text', proof: 'blob?', proof_hash: 'text?', journal: 'blob?', journal_hash: 'text?' },
  SpaceSettingsView: { tenant_id: 'text', space_mode: 'text', mode_epoch: 'int', settings_rev: 'int', model_settings_rev: 'int', default_model_id: 'text?', default_model_ver: 'int?', checkpoint_seq: 'int', valid_until: 'int', gap: 'text?', pending_epoch: 'int?', manifest_ref: 'text?', identity_gap: 'int', identity_frozen: 'int', last_candidate: 'int' },
  SpaceListView: { spaceId: 'text', name: 'text', state: 'text', revision: 'int', owner: 'text?', gap: 'text?', isMember: 'int' },
  SpaceGetView: { tenant_id: 'text', space_id: 'text', name: 'text', state: 'text', revision: 'int', external_id: 'text?', source_rev: 'int', source_gap: 'text?', owner: 'text?' },
  SpaceActiveMemberView: { role: 'text', membership_epoch: 'int' },
  SpaceMembersView: { actor: 'text', role: 'text', epoch: 'int' },
  IdentityBindingView: { tenant_id: 'text', binding_id: 'text', issuer_key: 'text', epoch: 'int', active: 'int', gap: 'int' },
  IdentityAttemptView: { tenant_id: 'text', binding_id: 'text', content_id: 'text', nonce_hash: 'text' },
  IdentitySubjectView: { member_id: 'text', identity_epoch: 'int', active: 'int' },
  IdentitySessionView: { tenant_id: 'text', session_id: 'text', sid_ref: 'text?', binding_id: 'text', rights_rev: 'int', subject_key: 'text', member_id: 'text', identity_epoch: 'int' },
  IdentityPrincipalView: { tenant_id: 'text', session_id: 'text', sid_ref: 'text?', sid_hash: 'text?', binding_id: 'text', rights_rev: 'int', granted: 'text', rights_until: 'int', expires_ms: 'int', subject_key: 'text', member_id: 'text' },
  IdentityPreviousView: { digest: 'text' },
  IdentitySequenceView: { seq: 'int' },
  IdentityRevisionView: { rev: 'int' },
  AccessJournalReadView: { previous_hash: 'text?', journal: 'blob?', journal_hash: 'text?' },
  AccessCandidatesView: { actor: 'text' },
  AccessAuditListView: { actor: 'text', action: 'text', request_id: 'text', digest: 'text', occurred_ms: 'int' },
  Sp1ReceiptView: { tenant_id: 'text', source: 'text', mode_epoch: 'int', event_id: 'text', event_type: 'text', external_id: 'text', revision: 'int', part: 'int', digest: 'text', fact_digest: 'text', content_id: 'text', status: 'text', reason: 'text?', received_ms: 'int', applied_ms: 'int?', notify_pending: 'int' },
  Sp1SpacesView: { tenant_id: 'text', space_id: 'text', name: 'text', state: 'text', revision: 'int', external_id: 'text?', source_rev: 'int', source_gap: 'text?', owner: 'text?' },
  Sp1PeopleView: { member_id: 'text', issuer_key: 'text', subject_key: 'text', role: 'text', membership_epoch: 'int', identity_epoch: 'int' },
  Sp1ByExternalView: { tenant_id: 'text', space_id: 'text', name: 'text', state: 'text', revision: 'int', external_id: 'text?', source_rev: 'int', source_gap: 'text?' },
} as const

export class AccessStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  accessSettingsInit(q: Readonly<{ tenantId: string }>) {
    return this.#db.writeBound('access.settingsInit', 'tenant', [q.tenantId])
  }
  accessBindingInit(q: Readonly<{ tenantId: string, bindingId: string, issuerKey: string, epoch: number }>) {
    return this.#db.writeBound('access.bindingInit', 'tenant text text int', [q.tenantId, q.bindingId, q.issuerKey, q.epoch])
  }
  accessMemberInit(q: Readonly<{ tenantId: string, memberId: string, issuerKey: string, subjectKey: string, node: number }>) {
    return this.#db.writeBound('access.memberInit', 'tenant text text text int', [q.tenantId, q.memberId, q.issuerKey, q.subjectKey, q.node])
  }
  accessPrincipalInit(q: Readonly<{ tenantId: string, principalId: string, memberId: string }>) {
    return this.#db.writeBound('access.principalInit', 'tenant text text', [q.tenantId, q.principalId, q.memberId])
  }
  accessCurrent(q: Readonly<{ tenantId: string, memberId: string }>) {
    return this.#db.readBound('access.current', 'tenant text', [q.tenantId, q.memberId], views.AccessCurrentView)
  }
  accessSpace(q: Readonly<{ tenantId: string, spaceId: string, memberId: string, validUntil: number }>) {
    return this.#db.readBound('access.space', 'tenant text text int', [q.tenantId, q.spaceId, q.memberId, q.validUntil], views.AccessSpaceView)
  }
  accessReceipt(q: Readonly<{ tenantId: string, actor: string, action: string, requestId: string }>) {
    return this.#db.readBound('access.receipt', 'tenant text text text', [q.tenantId, q.actor, q.action, q.requestId], views.AccessReceiptView)
  }
  accessAudit(q: Readonly<{ tenantId: string, actor: string, action: string, requestId: string, digest: string, receipt: Uint8Array, receiptHash: string, occurredMs: number }>) {
    return this.#db.writeBound('access.audit', 'tenant text text text text blob text int', [q.tenantId, q.actor, q.action, q.requestId, q.digest, q.receipt, q.receiptHash, q.occurredMs])
  }
  accessHandover(q: Readonly<{ tenantId: string, handoverId: string, kind: string, resourceId: string, fromMember: string, toMember: string, revision: number, operator: string, requestId: string, contentId: string, occurredMs: number }>) {
    return this.#db.writeBound('access.handover', 'tenant text text text text text int text text text int', [q.tenantId, q.handoverId, q.kind, q.resourceId, q.fromMember, q.toMember, q.revision, q.operator, q.requestId, q.contentId, q.occurredMs])
  }
  accessSession(q: Readonly<{ tokenHash: string, expiresMs: number }>) {
    return this.#db.readBound('access.session', 'text int', [q.tokenHash, q.expiresMs], views.AccessSessionView)
  }
  accessLive(q: Readonly<{ tenantId: string, memberId: string, sessionId: string, identityEpoch: number, expiresMs: number }>) {
    return this.#db.readBound('access.live', 'tenant text text int int', [q.tenantId, q.memberId, q.sessionId, q.identityEpoch, q.expiresMs], views.AccessLiveView)
  }
  accessSeedSpace(q: Readonly<{ tenantId: string, spaceId: string, name: string }>) {
    return this.#db.writeBound('access.seedSpace', 'tenant text text', [q.tenantId, q.spaceId, q.name])
  }
  accessSeedMembership(q: Readonly<{ tenantId: string, spaceId: string, memberId: string, role: string }>) {
    return this.#db.writeBound('access.seedMembership', 'tenant text text text', [q.tenantId, q.spaceId, q.memberId, q.role])
  }
  accessCut(q: Readonly<{ installationId: string }>) {
    return this.#db.readBound('access.cut', 'installation', [q.installationId], views.AccessCutView)
  }
  accessAppend(q: Readonly<{ installationId: string, position: number, eventHash: string, chainHash: string, previousHash: string | null, kind: string, proof: Uint8Array | null, proofHash: string | null }>) {
    return this.#db.writeBound('access.append', 'installation int text text text? text blob? text?', [q.installationId, q.position, q.eventHash, q.chainHash, q.previousHash, q.kind, q.proof, q.proofHash])
  }
  accessUnpublished(q: Readonly<{ installationId: string, position: number }>) {
    return this.#db.listBound('access.unpublished', 'installation int', [q.installationId, q.position], views.AccessUnpublishedView)
  }
  accessCheckpoint(q: Readonly<{ recoveryPoint: number, installationId: string, previousRecoveryPoint: number }>) {
    return this.#db.writeBound('access.checkpoint', 'int installation int', [q.recoveryPoint, q.installationId, q.previousRecoveryPoint])
  }
  spaceSettings(q: Readonly<{ tenantId: string }>) {
    return this.#db.readBound('space.settings', 'tenant', [q.tenantId], views.SpaceSettingsView)
  }
  spaceList(q: Readonly<{ memberId: string, validUntil: number, tenantId: string, spaceId: string, admin: number }>) {
    return this.#db.listBound('space.list', 'text int tenant text int text', [q.memberId, q.validUntil, q.tenantId, q.spaceId, q.admin, q.memberId], views.SpaceListView)
  }
  spaceGet(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.readBound('space.get', 'tenant text', [q.tenantId, q.spaceId], views.SpaceGetView)
  }
  spaceCreate(q: Readonly<{ tenantId: string, spaceId: string, name: string }>) {
    return this.#db.writeBound('space.create', 'tenant text text', [q.tenantId, q.spaceId, q.name])
  }
  spaceActiveMember(q: Readonly<{ tenantId: string, spaceId: string, memberId: string }>) {
    return this.#db.readBound('space.activeMember', 'tenant text text', [q.tenantId, q.spaceId, q.memberId], views.SpaceActiveMemberView)
  }
  spaceMembers(q: Readonly<{ tenantId: string, spaceId: string, memberId: string }>) {
    return this.#db.listBound('space.members', 'tenant text text', [q.tenantId, q.spaceId, q.memberId], views.SpaceMembersView)
  }
  spaceAdd(q: Readonly<{ tenantId: string, spaceId: string, memberId: string }>) {
    return this.#db.writeBound('space.add', 'tenant text text', [q.tenantId, q.spaceId, q.memberId])
  }
  spaceRemove(q: Readonly<{ tenantId: string, spaceId: string, memberId: string }>) {
    return this.#db.writeBound('space.remove', 'tenant text text', [q.tenantId, q.spaceId, q.memberId])
  }
  spaceRole(q: Readonly<{ role: string, tenantId: string, spaceId: string, memberId: string }>) {
    return this.#db.writeBound('space.role', 'text tenant text text', [q.role, q.tenantId, q.spaceId, q.memberId])
  }
  spaceRevise(q: Readonly<{ name: string, state: string, tenantId: string, spaceId: string, revision: number }>) {
    return this.#db.writeBound('space.revise', 'text text tenant text int', [q.name, q.state, q.tenantId, q.spaceId, q.revision])
  }
  identityBinding(q: Readonly<{ tenantId: string }>) {
    return this.#db.readBound('identity.binding', 'tenant', [q.tenantId], views.IdentityBindingView)
  }
  identityRetire(q: Readonly<{ tenantId: string }>) {
    return this.#db.writeBound('identity.retire', 'tenant', [q.tenantId])
  }
  identityExpire(q: Readonly<{ revokedMs: number | null, tenantId: string }>) {
    return this.#db.writeBound('identity.expire', 'int? tenant', [q.revokedMs, q.tenantId])
  }
  identityOpen(q: Readonly<{ tenantId: string, bindingId: string, stateHash: string, browserHash: string, nonceHash: string, contentId: string, expiresMs: number }>) {
    return this.#db.writeBound('identity.open', 'tenant text text text text text int', [q.tenantId, q.bindingId, q.stateHash, q.browserHash, q.nonceHash, q.contentId, q.expiresMs])
  }
  identityAttempt(q: Readonly<{ stateHash: string, browserHash: string, expiresMs: number }>) {
    return this.#db.readBound('identity.attempt', 'text text int', [q.stateHash, q.browserHash, q.expiresMs], views.IdentityAttemptView)
  }
  identityClaim(q: Readonly<{ claimedMs: number | null, tenantId: string, stateHash: string, expiresMs: number }>) {
    return this.#db.writeBound('identity.claim', 'int? tenant text int', [q.claimedMs, q.tenantId, q.stateHash, q.expiresMs])
  }
  identitySubject(q: Readonly<{ tenantId: string, issuerKey: string, subjectKey: string }>) {
    return this.#db.readBound('identity.subject', 'tenant text text', [q.tenantId, q.issuerKey, q.subjectKey], views.IdentitySubjectView)
  }
  identityLogin(q: Readonly<{ tenantId: string, memberId: string, sessionId: string, bindingId: string, identityEpoch: number, tokenHash: string, sidHash: string | null, expiresMs: number, sidRef: string | null, granted: string, rightsUntil: number, rightsRev: number }>) {
    return this.#db.writeBound('identity.login', 'tenant text text text int text text? int text? text int int', [q.tenantId, q.memberId, q.sessionId, q.bindingId, q.identityEpoch, q.tokenHash, q.sidHash, q.expiresMs, q.sidRef, q.granted, q.rightsUntil, q.rightsRev])
  }
  identitySession(q: Readonly<{ tokenHash: string, expiresMs: number }>) {
    return this.#db.readBound('identity.session', 'text int', [q.tokenHash, q.expiresMs], views.IdentitySessionView)
  }
  identityPrincipal(q: Readonly<{ tenantId: string, memberId: string, sessionId: string, identityEpoch: number, expiresMs: number }>) {
    return this.#db.readBound('identity.principal', 'tenant text text int int', [q.tenantId, q.memberId, q.sessionId, q.identityEpoch, q.expiresMs], views.IdentityPrincipalView)
  }
  identityRefresh(q: Readonly<{ granted: string, rightsUntil: number, rightsRev: number, tenantId: string, sessionId: string, previousRightsRev: number, expiresMs: number }>) {
    return this.#db.writeBound('identity.refresh', 'text int int tenant text int int', [q.granted, q.rightsUntil, q.rightsRev, q.tenantId, q.sessionId, q.previousRightsRev, q.expiresMs])
  }
  identityLogout(q: Readonly<{ revokedMs: number | null, tenantId: string, tokenHash: string }>) {
    return this.#db.writeBound('identity.logout', 'int? tenant text', [q.revokedMs, q.tenantId, q.tokenHash])
  }
  identityDevice(q: Readonly<{ revokedMs: number | null, tenantId: string, bindingId: string, memberId: string, sidHash: string }>) {
    return this.#db.writeBound('identity.device', 'int? tenant text text text', [q.revokedMs, q.tenantId, q.bindingId, q.memberId, q.sidHash])
  }
  identityClose(q: Readonly<{ revokedMs: number | null, tenantId: string, memberId: string }>) {
    return this.#db.writeBound('identity.close', 'int? tenant text', [q.revokedMs, q.tenantId, q.memberId])
  }
  identityOwnerLost(q: Readonly<{ tenantId: string, memberId: string }>) {
    return this.#db.writeBound('identity.ownerLost', 'tenant tenant text', [q.tenantId, q.tenantId, q.memberId])
  }
  identityDropMemberships(q: Readonly<{ tenantId: string, memberId: string }>) {
    return this.#db.writeBound('identity.dropMemberships', 'tenant text', [q.tenantId, q.memberId])
  }
  identityPrevious(q: Readonly<{ tenantId: string, source: string, eventId: string }>) {
    return this.#db.readBound('identity.previous', 'tenant text text', [q.tenantId, q.source, q.eventId], views.IdentityPreviousView)
  }
  identitySequence(q: Readonly<{ tenantId: string, source: string }>) {
    return this.#db.readBound('identity.sequence', 'tenant text', [q.tenantId, q.source], views.IdentitySequenceView)
  }
  identityRevision(q: Readonly<{ tenantId: string, source: string, memberId: string }>) {
    return this.#db.readBound('identity.revision', 'tenant text text', [q.tenantId, q.source, q.memberId], views.IdentityRevisionView)
  }
  identityReceive(q: Readonly<{ tenantId: string, memberId: string, source: string, revision: number, eventId: string, digest: string, sequence: number | null }>) {
    return this.#db.writeBound('identity.receive', 'tenant text text int text text int?', [q.tenantId, q.memberId, q.source, q.revision, q.eventId, q.digest, q.sequence])
  }
  identitySweepContent(q: Readonly<{ tenantId: string, expiresMs: number }>) {
    return this.#db.writeBound('identity.sweepContent', 'tenant tenant int', [q.tenantId, q.tenantId, q.expiresMs])
  }
  identitySweep(q: Readonly<{ tenantId: string, expiresMs: number }>) {
    return this.#db.writeBound('identity.sweep', 'tenant int', [q.tenantId, q.expiresMs])
  }
  identityPurge(q: Readonly<{ tenantId: string }>) {
    return this.#db.writeBound('identity.purge', 'tenant', [q.tenantId])
  }
  identityClearClaim(q: Readonly<{ tenantId: string, stateHash: string }>) {
    return this.#db.writeBound('identity.clearClaim', 'tenant text', [q.tenantId, q.stateHash])
  }
  identityErase(q: Readonly<{ tenantId: string, contentId: string }>) {
    return this.#db.writeBound('identity.erase', 'tenant text', [q.tenantId, q.contentId])
  }
  deliveryConsume(q: Readonly<{ eventId: string, action: string, digest: string, occurredMs: number }>) {
    return this.#db.writeBound('delivery.consume', 'text text text int', [q.eventId, q.action, q.digest, q.occurredMs])
  }
  identityBlock(q: Readonly<{ sequence: number, tenantId: string }>) {
    return this.#db.writeBound('identity.block', 'int tenant', [q.sequence, q.tenantId])
  }
  identityAdvance(q: Readonly<{ tenantId: string, identityGap: number }>) {
    return this.#db.writeBound('identity.advance', 'tenant int', [q.tenantId, q.identityGap])
  }
  identityFrozen(q: Readonly<{ identityFrozen: number, tenantId: string }>) {
    return this.#db.writeBound('identity.frozen', 'int tenant', [q.identityFrozen, q.tenantId])
  }
  identityDenyAccount(q: Readonly<{ identityDenied: number, tenantId: string, memberId: string }>) {
    return this.#db.writeBound('identity.denyAccount', 'int int tenant text', [q.identityDenied, q.identityDenied, q.tenantId, q.memberId])
  }
  identityDenyApplication(q: Readonly<{ applicationDenied: number, tenantId: string, memberId: string }>) {
    return this.#db.writeBound('identity.denyApplication', 'int int tenant text', [q.applicationDenied, q.applicationDenied, q.tenantId, q.memberId])
  }
  identityWatermark(q: Readonly<{ tenantId: string, source: string, memberId: string, scope: string }>) {
    return this.#db.readBound('identity.watermark', 'tenant text text text', [q.tenantId, q.source, q.memberId, q.scope], views.IdentityRevisionView)
  }
  identityDelivered(q: Readonly<{ tenantId: string, memberId: string, source: string, revision: number, eventId: string, digest: string, sequence: number | null, scope: string }>) {
    return this.#db.writeBound('identity.delivered', 'tenant text text int text text int? text', [q.tenantId, q.memberId, q.source, q.revision, q.eventId, q.digest, q.sequence, q.scope])
  }
  accessJournal(q: Readonly<{ journal: Uint8Array | null, journalHash: string | null, installationId: string, position: number }>) {
    return this.#db.writeBound('access.journal', 'blob? text? installation int', [q.journal, q.journalHash, q.installationId, q.position])
  }
  accessJournalRead(q: Readonly<{ installationId: string, position: number }>) {
    return this.#db.readBound('access.journalRead', 'installation int', [q.installationId, q.position], views.AccessJournalReadView)
  }
  accessCandidates(q: Readonly<{ tenantId: string, memberId: string }>) {
    return this.#db.listBound('access.candidates', 'tenant text', [q.tenantId, q.memberId], views.AccessCandidatesView)
  }
  accessAuditList(q: Readonly<{ tenantId: string, occurredMs: number }>) {
    return this.#db.listBound('access.auditList', 'tenant int', [q.tenantId, q.occurredMs], views.AccessAuditListView)
  }
  accessAuditListAt(q: Readonly<{ tenantId: string, occurredMs: number }>) {
    return this.#db.listBound('access.auditListAt', 'tenant int', [q.tenantId, q.occurredMs], views.AccessAuditListView)
  }
}

export class Sp1Store {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  sp1Receive(q: Readonly<{ tenantId: string, source: string, modeEpoch: number, eventId: string, eventType: string, externalId: string, revision: number, part: number, digest: string, factDigest: string, contentId: string, status: string, receivedMs: number }>) {
    return this.#db.writeBound('sp1.receive', 'tenant text int text text text int int text text text text int', [q.tenantId, q.source, q.modeEpoch, q.eventId, q.eventType, q.externalId, q.revision, q.part, q.digest, q.factDigest, q.contentId, q.status, q.receivedMs])
  }
  sp1Receipt(q: Readonly<{ tenantId: string, source: string, modeEpoch: number, eventId: string }>) {
    return this.#db.readBound('sp1.receipt', 'tenant text int text', [q.tenantId, q.source, q.modeEpoch, q.eventId], views.Sp1ReceiptView)
  }
  sp1Slot(q: Readonly<{ tenantId: string, source: string, modeEpoch: number, externalId: string, revision: number, part: number }>) {
    return this.#db.readBound('sp1.slot', 'tenant text int text int int', [q.tenantId, q.source, q.modeEpoch, q.externalId, q.revision, q.part], views.Sp1ReceiptView)
  }
  sp1Conflict(q: Readonly<{ tenantId: string, source: string, modeEpoch: number, eventId: string }>) {
    return this.#db.writeBound('sp1.conflict', 'tenant text int text', [q.tenantId, q.source, q.modeEpoch, q.eventId])
  }
  sp1Inbox(q: Readonly<{ tenantId: string, source: string, modeEpoch: number }>) {
    return this.#db.listBound('sp1.inbox', 'tenant text int', [q.tenantId, q.source, q.modeEpoch], views.Sp1ReceiptView)
  }
  sp1Latest(q: Readonly<{ tenantId: string, source: string, modeEpoch: number }>) {
    return this.#db.readBound('sp1.latest', 'tenant text int', [q.tenantId, q.source, q.modeEpoch], views.Sp1ReceiptView)
  }
  sp1Finish(q: Readonly<{ appliedMs: number | null, tenantId: string, source: string, modeEpoch: number, externalId: string, revision: number }>) {
    return this.#db.writeBound('sp1.finish', 'int? tenant text int text int', [q.appliedMs, q.tenantId, q.source, q.modeEpoch, q.externalId, q.revision])
  }
  sp1Block(q: Readonly<{ reason: string | null, tenantId: string, source: string, modeEpoch: number, externalId: string, revision: number }>) {
    return this.#db.writeBound('sp1.block', 'text? tenant text int text int', [q.reason, q.tenantId, q.source, q.modeEpoch, q.externalId, q.revision])
  }
  sp1Spaces(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('sp1.spaces', 'tenant', [q.tenantId], views.Sp1SpacesView)
  }
  sp1People(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.listBound('sp1.people', 'tenant text', [q.tenantId, q.spaceId], views.Sp1PeopleView)
  }
  sp1ByExternal(q: Readonly<{ tenantId: string, externalId: string }>) {
    return this.#db.readBound('sp1.byExternal', 'tenant text', [q.tenantId, q.externalId], views.Sp1ByExternalView)
  }
  sp1Mark(q: Readonly<{ sourceGap: string | null, tenantId: string, externalId: string }>) {
    return this.#db.writeBound('sp1.mark', 'text? tenant text text?', [q.sourceGap, q.tenantId, q.externalId, q.sourceGap])
  }
  sp1Freeze(q: Readonly<{ gap: string | null, tenantId: string }>) {
    return this.#db.writeBound('sp1.freeze', 'text? tenant text?', [q.gap, q.tenantId, q.gap])
  }
  sp1Create(q: Readonly<{ tenantId: string, spaceId: string, name: string, externalId: string | null }>) {
    return this.#db.writeBound('sp1.create', 'tenant text text text?', [q.tenantId, q.spaceId, q.name, q.externalId])
  }
  sp1Advance(q: Readonly<{ name: string, state: string, sourceRev: number, tenantId: string, spaceId: string, previousSourceRev: number }>) {
    return this.#db.writeBound('sp1.advance', 'text text int tenant text int', [q.name, q.state, q.sourceRev, q.tenantId, q.spaceId, q.previousSourceRev])
  }
  sp1Assign(q: Readonly<{ name: string, state: string, sourceRev: number, externalId: string | null, tenantId: string, spaceId: string, revision: number }>) {
    return this.#db.writeBound('sp1.assign', 'text text int text? tenant text int', [q.name, q.state, q.sourceRev, q.externalId, q.tenantId, q.spaceId, q.revision])
  }
  sp1Detach(q: Readonly<{ tenantId: string }>) {
    return this.#db.writeBound('sp1.detach', 'tenant', [q.tenantId])
  }
  sp1Preview(q: Readonly<{ manifestRef: string | null, pendingEpoch: number | null, lastCandidate: number, tenantId: string, settingsRev: number, previousPendingEpoch: number }>) {
    return this.#db.writeBound('sp1.preview', 'text? int? int tenant int int', [q.manifestRef, q.pendingEpoch, q.lastCandidate, q.tenantId, q.settingsRev, q.previousPendingEpoch])
  }
  sp1Cancel(q: Readonly<{ tenantId: string, settingsRev: number, pendingEpoch: number, manifestRef: string }>) {
    return this.#db.writeBound('sp1.cancel', 'tenant int int text', [q.tenantId, q.settingsRev, q.pendingEpoch, q.manifestRef])
  }
  sp1Commit(q: Readonly<{ spaceMode: string, modeEpoch: number, checkpointSeq: number, validUntil: number, tenantId: string, settingsRev: number, pendingEpoch: number, manifestRef: string }>) {
    return this.#db.writeBound('sp1.commit', 'text int int int tenant int int text', [q.spaceMode, q.modeEpoch, q.checkpointSeq, q.validUntil, q.tenantId, q.settingsRev, q.pendingEpoch, q.manifestRef])
  }
  sp1Checkpoint(q: Readonly<{ validUntil: number, checkpointSeq: number, tenantId: string, modeEpoch: number, previousCheckpointSeq: number }>) {
    return this.#db.writeBound('sp1.checkpoint', 'int int tenant int int', [q.validUntil, q.checkpointSeq, q.tenantId, q.modeEpoch, q.previousCheckpointSeq])
  }
}
