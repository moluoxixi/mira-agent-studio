// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  AgentGetView: { space_id: 'text', next_version: 'int', creator: 'text' },
  AgentCountView: { n: 'int' },
  AgentDraftView: { draft_id: 'text', draft_rev: 'int', agent_id: 'text', author: 'text', title: 'text', content_id: 'text', digest: 'text', source_version: 'int?', archived: 'int', space_id: 'text' },
  AgentDraftRevisionView: { revision: 'int' },
  AgentDraftsView: { agentId: 'text', draftId: 'text', revision: 'int', title: 'text', sourceVersion: 'int?', changedMs: 'int' },
  AgentVersionsView: { agentId: 'text', version: 'int', title: 'text', state: 'text', publishedMs: 'int', reviewId: 'text' },
  AgentReleaseView: { tenant_id: 'text', agent_id: 'text', version: 'int', review_id: 'text', title: 'text', content_id: 'text', digest: 'text', publisher: 'text', member_epoch: 'int', identity_epoch: 'int', model_id: 'text', model_ver: 'int', environment_id: 'text', environment_rev: 'int', published_ms: 'int', withdrawn_ms: 'int?', state: 'text', space_id: 'text' },
  AgentSamplesView: { tenant_id: 'text', agent_id: 'text', revision: 'int', sample_id: 'text', position: 'int', fingerprint: 'text', content_id: 'text', created_ms: 'int', curator: 'text?', curator_epoch: 'int?', curator_membership: 'int?' },
  AgentResultView: { tenant_id: 'text', run_id: 'text', kind: 'text', target_id: 'text', target_rev: 'int', digest: 'text', actor: 'text', space_id: 'text', state: 'text', created_ms: 'int', finished_ms: 'int?', proof_id: 'text?', delivery: 'text' },
  AgentInterruptedView: { run_id: 'text', actor: 'text', space_id: 'text', allocation_id: 'text' },
  AgentEvidenceView: { sample_id: 'text', fingerprint: 'text', run_id: 'text', proof_id: 'text?' },
  AgentReviewInProgressView: { review_id: 'text' },
  AgentCandidateView: { tenant_id: 'text', review_id: 'text', draft_id: 'text', draft_rev: 'int', agent_id: 'text', reserved_version: 'int?', sample_rev: 'int', evidence: 'text', verified: 'int', votes: 'int', revision: 'int', author: 'text', space_id: 'text', digest: 'text', state: 'text', submitted_ms: 'int', reviewer: 'text?', title: 'text', content_id: 'text', draft_digest: 'text', source_version: 'int?', archived: 'int', published_version: 'int?' },
  AgentVotesView: { tenant_id: 'text', review_id: 'text', reviewer: 'text', person_hash: 'text', membership_epoch: 'int', decision: 'text', voted_ms: 'int' },
  GrantGetView: { tenant_id: 'text', basis_id: 'text', agent_id: 'text', version: 'int', review_id: 'text', grant_id: 'text', grant_rev: 'int', target_kind: 'text', target_id: 'text', purpose: 'text', payer: 'text', allowed_fields: 'text', accepted_fields: 'text?', receiver: 'text?', receiver_epoch: 'int?', revision: 'int', state: 'text', sponsor_space: 'text?', author: 'text', digest: 'text', review_state: 'text', valid_from: 'int', expires_ms: 'int', grant_state: 'text', policy_state: 'text', policy_id: 'text', policy_rev: 'int', source: 'text', release_state: 'text', title: 'text', automatic: 'int?', stopped_ms: 'int?', finish_until: 'int?', reviewer: 'text?', publisher: 'text', sponsor_member: 'text?', sponsor_epoch: 'int?', sponsor_identity: 'int?', sponsor_revoked: 'int?' },
  GrantListView: { tenant_id: 'text', basis_id: 'text', agent_id: 'text', version: 'int', review_id: 'text', grant_id: 'text', grant_rev: 'int', target_kind: 'text', target_id: 'text', purpose: 'text', payer: 'text', allowed_fields: 'text', accepted_fields: 'text?', receiver: 'text?', receiver_epoch: 'int?', revision: 'int', state: 'text', sponsor_space: 'text?', author: 'text', digest: 'text', review_state: 'text', valid_from: 'int', expires_ms: 'int', grant_state: 'text', policy_state: 'text', policy_id: 'text', policy_rev: 'int', source: 'text', release_state: 'text', title: 'text', automatic: 'int?', activated_ms: 'int?', stopped_ms: 'int?', finish_until: 'int?', reviewer: 'text?', publisher: 'text', sponsor_member: 'text?', sponsor_epoch: 'int?', sponsor_identity: 'int?', sponsor_revoked: 'int?' },
  GrantSelectionView: { tenant_id: 'text', agent_id: 'text', space_id: 'text', kind: 'text', revision: 'int', basis_id: 'text', baseline: 'text?', expires_ms: 'int?', changed_ms: 'int', basis_rev: 'int?', baseline_rev: 'int?' },
  GrantIsPilotView: { present: 'int' },
  GrantMemberView: { membership_epoch: 'int', role: 'text', identity_epoch: 'int' },
  GrantDirectView: { identity_epoch: 'int' },
  AgentDefaultEnvironmentView: { environment_id: 'text' },
  ModelReleaseImpactView: { releases: 'int', deployments: 'int', pilots: 'int' },
  ModelCandidateImpactView: { content_id: 'text' },
  GrantSponsorsView: { basis_id: 'text' },
  GrantFundingView: { tenant_id: 'text', origin_key: 'text', basis_id: 'text', basis_revision: 'int', producer_space: 'text?' },
  IndexAgentsView: { position: 'int', space_id: 'text', agent_id: 'text', version: 'int', title: 'text', digest: 'text' },
  IndexDeploymentsView: { position: 'int', basis_id: 'text', agent_id: 'text', version: 'int', target_kind: 'text', target_id: 'text', source: 'text', automatic: 'int?', sponsor_revoked: 'int?', release_state: 'text', title: 'text', digest: 'text', matched: 'int' },
} as const

export class ReleaseStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  agentGet(q: Readonly<{ tenantId: string, agentId: string }>) {
    return this.#db.readBound('agent.get', 'tenant text', [q.tenantId, q.agentId], views.AgentGetView)
  }
  agentCount(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.readBound('agent.count', 'tenant text', [q.tenantId, q.spaceId], views.AgentCountView)
  }
  agentStart(q: Readonly<{ tenantId: string, agentId: string, spaceId: string, creator: string, createdMs: number }>) {
    return this.#db.writeBound('agent.start', 'tenant text text text int', [q.tenantId, q.agentId, q.spaceId, q.creator, q.createdMs])
  }
  agentNumber(q: Readonly<{ tenantId: string, spaceId: string, agentId: string, nextVersion: number }>) {
    return this.#db.writeBound('agent.number', 'tenant text text int', [q.tenantId, q.spaceId, q.agentId, q.nextVersion])
  }
  agentSave(q: Readonly<{ draftId: string, nextRevision: number, author: string, title: string, contentId: string, digest: string, sourceVersion: number | null, changedMs: number, tenantId: string, spaceId: string, agentId: string, expectedRevision: number }>) {
    return this.#db.writeBound('agent.save', 'text int text text text text int? int tenant text text int text text', [q.draftId, q.nextRevision, q.author, q.title, q.contentId, q.digest, q.sourceVersion, q.changedMs, q.tenantId, q.spaceId, q.agentId, q.expectedRevision, q.author, q.draftId])
  }
  agentDraft(q: Readonly<{ tenantId: string, draftId: string }>) {
    return this.#db.readBound('agent.draft', 'tenant text', [q.tenantId, q.draftId], views.AgentDraftView)
  }
  agentArchive(q: Readonly<{ tenantId: string, draftId: string, draftRev: number, author: string, spaceId: string, agentId: string }>) {
    return this.#db.writeBound('agent.archive', 'tenant text int text text text', [q.tenantId, q.draftId, q.draftRev, q.author, q.spaceId, q.agentId])
  }
  agentDraftRevision(q: Readonly<{ tenantId: string, spaceId: string, author: string }>) {
    return this.#db.readBound('agent.draftRevision', 'tenant text text', [q.tenantId, q.spaceId, q.author], views.AgentDraftRevisionView)
  }
  agentDrafts(q: Readonly<{ tenantId: string, spaceId: string, author: string, beforeMs: number, beforeDraftId: string, take: number }>) {
    return this.#db.listBound('agent.drafts', 'tenant text text int text limit', [q.tenantId, q.spaceId, q.author, q.beforeMs, q.beforeDraftId, q.take], views.AgentDraftsView)
  }
  agentVersionRevision(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.readBound('agent.versionRevision', 'tenant text', [q.tenantId, q.spaceId], views.AgentDraftRevisionView)
  }
  agentVersions(q: Readonly<{ tenantId: string, spaceId: string, state: string | null, beforeMs: number, beforeAgentId: string, beforeVersion: number, take: number }>) {
    return this.#db.listBound('agent.versions', 'tenant text text? int text int limit', [q.tenantId, q.spaceId, q.state, q.beforeMs, q.beforeAgentId, q.beforeVersion, q.take], views.AgentVersionsView)
  }
  agentRelease(q: Readonly<{ tenantId: string, agentId: string, version: number }>) {
    return this.#db.readBound('agent.release', 'tenant text int', [q.tenantId, q.agentId, q.version], views.AgentReleaseView)
  }
  agentSampleRev(q: Readonly<{ tenantId: string, agentId: string }>) {
    return this.#db.readBound('agent.sampleRev', 'tenant text', [q.tenantId, q.agentId], views.AgentDraftRevisionView)
  }
  agentSamples(q: Readonly<{ tenantId: string, agentId: string, revision: number }>) {
    return this.#db.listBound('agent.samples', 'tenant text int', [q.tenantId, q.agentId, q.revision], views.AgentSamplesView)
  }
  agentSample(q: Readonly<{ tenantId: string, agentId: string, revision: number, sampleId: string, position: number, fingerprint: string, contentId: string, createdMs: number }>) {
    return this.#db.writeBound('agent.sample', 'tenant text int text int text text int', [q.tenantId, q.agentId, q.revision, q.sampleId, q.position, q.fingerprint, q.contentId, q.createdMs])
  }
  agentCurate(q: Readonly<{ tenantId: string, agentId: string, contentId: string, curator: string, curatorEpoch: number, curatorMembership: number }>) {
    return this.#db.writeBound('agent.curate', 'tenant text text text int int', [q.tenantId, q.agentId, q.contentId, q.curator, q.curatorEpoch, q.curatorMembership])
  }
  agentTrial(q: Readonly<{ tenantId: string, runId: string, draftId: string, draftRev: number, sampleRev: number, sampleId: string, fingerprint: string, delivery: string, evidence: string }>) {
    return this.#db.writeBound('agent.trial', 'tenant text text int int text text text text', [q.tenantId, q.runId, q.draftId, q.draftRev, q.sampleRev, q.sampleId, q.fingerprint, q.delivery, q.evidence])
  }
  agentResult(q: Readonly<{ tenantId: string, runId: string, actor: string, spaceId: string }>) {
    return this.#db.readBound('agent.result', 'tenant text text text', [q.tenantId, q.runId, q.actor, q.spaceId], views.AgentResultView)
  }
  agentInterrupted(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('agent.interrupted', 'tenant', [q.tenantId], views.AgentInterruptedView)
  }
  agentEvidence(q: Readonly<{ tenantId: string, draftId: string, draftRev: number, sampleRev: number, delivery: string, evidence: string, spaceId: string, finishedMs: number | null }>) {
    return this.#db.listBound('agent.evidence', 'tenant text int int text text text int?', [q.tenantId, q.draftId, q.draftRev, q.sampleRev, q.delivery, q.evidence, q.spaceId, q.finishedMs], views.AgentEvidenceView)
  }
  agentSubmit(q: Readonly<{ tenantId: string, reviewId: string, draftId: string, draftRev: number, agentId: string, reservedVersion: number | null, sampleRev: number, evidence: string, verified: number, votes: number }>) {
    return this.#db.writeBound('agent.submit', 'tenant text text int text int? int text int int', [q.tenantId, q.reviewId, q.draftId, q.draftRev, q.agentId, q.reservedVersion, q.sampleRev, q.evidence, q.verified, q.votes])
  }
  agentReviewInProgress(q: Readonly<{ tenantId: string, spaceId: string, author: string, draftId: string, draftRev: number, evidence: string }>) {
    return this.#db.readBound('agent.reviewInProgress', 'tenant text text text int text', [q.tenantId, q.spaceId, q.author, q.draftId, q.draftRev, q.evidence], views.AgentReviewInProgressView)
  }
  agentCandidate(q: Readonly<{ tenantId: string, spaceId: string, reviewId: string }>) {
    return this.#db.readBound('agent.candidate', 'tenant text text', [q.tenantId, q.spaceId, q.reviewId], views.AgentCandidateView)
  }
  agentCandidates(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.listBound('agent.candidates', 'tenant text', [q.tenantId, q.spaceId], views.AgentCandidateView)
  }
  agentAdvance(q: Readonly<{ tenantId: string, reviewId: string, revision: number }>) {
    return this.#db.writeBound('agent.advance', 'tenant text int', [q.tenantId, q.reviewId, q.revision])
  }
  agentCancel(q: Readonly<{ decidedMs: number | null, tenantId: string, reviewId: string, author: string }>) {
    return this.#db.writeBound('agent.cancel', 'int? tenant text text', [q.decidedMs, q.tenantId, q.reviewId, q.author])
  }
  agentVote(q: Readonly<{ tenantId: string, reviewId: string, reviewer: string, personHash: string, membershipEpoch: number, decision: string, votedMs: number }>) {
    return this.#db.writeBound('agent.vote', 'tenant text text text int text int', [q.tenantId, q.reviewId, q.reviewer, q.personHash, q.membershipEpoch, q.decision, q.votedMs])
  }
  agentVotes(q: Readonly<{ tenantId: string, reviewId: string }>) {
    return this.#db.listBound('agent.votes', 'tenant text', [q.tenantId, q.reviewId], views.AgentVotesView)
  }
  agentPublish(q: Readonly<{ tenantId: string, agentId: string, version: number, reviewId: string, title: string, contentId: string, digest: string, publisher: string, memberEpoch: number, identityEpoch: number, modelId: string, modelVer: number, environmentId: string, environmentRev: number, publishedMs: number }>) {
    return this.#db.writeBound('agent.publish', 'tenant text int text text text text text int int text int text int int', [q.tenantId, q.agentId, q.version, q.reviewId, q.title, q.contentId, q.digest, q.publisher, q.memberEpoch, q.identityEpoch, q.modelId, q.modelVer, q.environmentId, q.environmentRev, q.publishedMs])
  }
  agentWithdraw(q: Readonly<{ withdrawnMs: number | null, tenantId: string, agentId: string, version: number }>) {
    return this.#db.writeBound('agent.withdraw', 'int? tenant text int', [q.withdrawnMs, q.tenantId, q.agentId, q.version])
  }
  agentDependency(q: Readonly<{ tenantId: string, agentId: string, version: number, kind: string, assetId: string, assetVer: number, digest: string }>) {
    return this.#db.writeBound('agent.dependency', 'tenant text int text text int text', [q.tenantId, q.agentId, q.version, q.kind, q.assetId, q.assetVer, q.digest])
  }
  grantIssue(q: Readonly<{ tenantId: string, basisId: string, agentId: string, version: number, reviewId: string, grantId: string, targetKind: string, targetId: string, purpose: string, payer: string, allowedFields: string, sponsorSpace: string | null }>) {
    return this.#db.writeBound('grant.issue', 'tenant text text int text text text text text text text text?', [q.tenantId, q.basisId, q.agentId, q.version, q.reviewId, q.grantId, q.targetKind, q.targetId, q.purpose, q.payer, q.allowedFields, q.sponsorSpace])
  }
  grantGet(q: Readonly<{ tenantId: string, basisId: string }>) {
    return this.#db.readBound('grant.get', 'tenant text', [q.tenantId, q.basisId], views.GrantGetView)
  }
  grantList(q: Readonly<{ tenantId: string, spaceId: string | null, targetIdAlternative: string }>) {
    return this.#db.listBound('grant.list', 'tenant text? text? text', [q.tenantId, q.spaceId, q.spaceId, q.targetIdAlternative], views.GrantListView)
  }
  grantVisible(q: Readonly<{ tenantId: string, purpose: string, targetId: string | null, targetIdAlternative: string, basisIds: string | null }>) {
    return this.#db.listBound('grant.visible', 'tenant text? text? text text? text', [q.tenantId, q.basisIds, q.basisIds, q.purpose, q.targetId, q.targetIdAlternative], views.GrantGetView)
  }
  grantChange(q: Readonly<{ state: string, tenantId: string, basisId: string, revision: number, previousState: string }>) {
    return this.#db.writeBound('grant.change', 'text tenant text int text', [q.state, q.tenantId, q.basisId, q.revision, q.previousState])
  }
  grantAccept(q: Readonly<{ receiver: string | null, receiverEpoch: number | null, acceptedFields: string | null, tenantId: string, basisId: string, revision: number }>) {
    return this.#db.writeBound('grant.accept', 'text? int? text? tenant text int', [q.receiver, q.receiverEpoch, q.acceptedFields, q.tenantId, q.basisId, q.revision])
  }
  grantRestrict(q: Readonly<{ allowedFields: string, acceptedFields: string | null, tenantId: string, basisId: string, revision: number }>) {
    return this.#db.writeBound('grant.restrict', 'text text? tenant text int', [q.allowedFields, q.acceptedFields, q.tenantId, q.basisId, q.revision])
  }
  grantNarrow(q: Readonly<{ acceptedFields: string | null, tenantId: string, basisId: string, revision: number }>) {
    return this.#db.writeBound('grant.narrow', 'text? tenant text int', [q.acceptedFields, q.tenantId, q.basisId, q.revision])
  }
  grantScope(q: Readonly<{ tenantId: string, basisId: string, automatic: number, activatedMs: number }>) {
    return this.#db.writeBound('grant.scope', 'tenant text int int', [q.tenantId, q.basisId, q.automatic, q.activatedMs])
  }
  grantStop(q: Readonly<{ stoppedMs: number | null, finishUntil: number | null, tenantId: string, basisId: string }>) {
    return this.#db.writeBound('grant.stop', 'int? int? tenant text', [q.stoppedMs, q.finishUntil, q.tenantId, q.basisId])
  }
  grantSelection(q: Readonly<{ tenantId: string, agentId: string, spaceId: string | null, kind: string }>) {
    return this.#db.readBound('grant.selection', 'tenant text text? text', [q.tenantId, q.agentId, q.spaceId, q.kind], views.GrantSelectionView)
  }
  grantCurrentPilot(q: Readonly<{ tenantId: string, agentId: string }>) {
    return this.#db.readBound('grant.currentPilot', 'tenant text', [q.tenantId, q.agentId], views.GrantSelectionView)
  }
  grantClearPilot(q: Readonly<{ tenantId: string, agentId: string, expiresMs: number }>) {
    return this.#db.writeBound('grant.clearPilot', 'tenant text int', [q.tenantId, q.agentId, q.expiresMs])
  }
  grantSelect(q: Readonly<{ tenantId: string, agentId: string, spaceId: string, kind: string, revision: number, basisId: string, baseline: string | null, expiresMs: number | null, changedMs: number, basisRev: number | null, baselineRev: number | null }>) {
    return this.#db.writeBound('grant.select', 'tenant text text text int text text? int? int int? int?', [q.tenantId, q.agentId, q.spaceId, q.kind, q.revision, q.basisId, q.baseline, q.expiresMs, q.changedMs, q.basisRev, q.baselineRev])
  }
  grantPilot(q: Readonly<{ tenantId: string, basisId: string, revision: number, memberId: string, membershipEpoch: number, personHash: string }>) {
    return this.#db.writeBound('grant.pilot', 'tenant text int text int text', [q.tenantId, q.basisId, q.revision, q.memberId, q.membershipEpoch, q.personHash])
  }
  grantIsPilot(q: Readonly<{ tenantId: string, basisId: string, revision: number, memberId: string, membershipEpoch: number, personHash: string }>) {
    return this.#db.readBound('grant.isPilot', 'tenant text int text int text', [q.tenantId, q.basisId, q.revision, q.memberId, q.membershipEpoch, q.personHash], views.GrantIsPilotView)
  }
  grantMember(q: Readonly<{ tenantId: string, spaceId: string, memberId: string }>) {
    return this.#db.readBound('grant.member', 'tenant text text', [q.tenantId, q.spaceId, q.memberId], views.GrantMemberView)
  }
  grantDirect(q: Readonly<{ tenantId: string, memberId: string }>) {
    return this.#db.readBound('grant.direct', 'tenant text', [q.tenantId, q.memberId], views.GrantDirectView)
  }
  agentDefaultEnvironment(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.readBound('agent.defaultEnvironment', 'tenant text', [q.tenantId, q.spaceId], views.AgentDefaultEnvironmentView)
  }
  modelReleaseImpact(q: Readonly<{ tenantId: string, modelId: string, modelVer: number, expiresMs: number }>) {
    return this.#db.readBound('model.releaseImpact', 'tenant text int int int', [q.tenantId, q.modelId, q.modelVer, q.expiresMs, q.expiresMs], views.ModelReleaseImpactView)
  }
  modelCandidateImpact(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('model.candidateImpact', 'tenant', [q.tenantId], views.ModelCandidateImpactView)
  }
  grantSponsors(q: Readonly<{ tenantId: string, sponsorSpace: string }>) {
    return this.#db.listBound('grant.sponsors', 'tenant text', [q.tenantId, q.sponsorSpace], views.GrantSponsorsView)
  }
  grantSponsor(q: Readonly<{ tenantId: string, basisId: string, sponsorSpace: string, approver: string, identityEpoch: number, membershipEpoch: number, approvedMs: number }>) {
    return this.#db.writeBound('grant.sponsor', 'tenant text text text int int int', [q.tenantId, q.basisId, q.sponsorSpace, q.approver, q.identityEpoch, q.membershipEpoch, q.approvedMs])
  }
  grantUnsponsor(q: Readonly<{ revokedMs: number | null, revoker: string | null, tenantId: string, basisId: string }>) {
    return this.#db.writeBound('grant.unsponsor', 'int? text? tenant text', [q.revokedMs, q.revoker, q.tenantId, q.basisId])
  }
  grantFund(q: Readonly<{ tenantId: string, originKey: string, basisId: string, basisRevision: number, producerSpace: string | null }>) {
    return this.#db.writeBound('grant.fund', 'tenant text text int text?', [q.tenantId, q.originKey, q.basisId, q.basisRevision, q.producerSpace])
  }
  grantFunding(q: Readonly<{ tenantId: string, originKey: string }>) {
    return this.#db.readBound('grant.funding', 'tenant text', [q.tenantId, q.originKey], views.GrantFundingView)
  }
  indexAgents(q: Readonly<{ tenantId: string, after: number }>) {
    return this.#db.listBound('index.agents', 'tenant int', [q.tenantId, q.after], views.IndexAgentsView)
  }
  indexDeployments(q: Readonly<{ tenantId: string, after: number }>) {
    return this.#db.listBound('index.deployments', 'tenant int', [q.tenantId, q.after], views.IndexDeploymentsView)
  }
}
