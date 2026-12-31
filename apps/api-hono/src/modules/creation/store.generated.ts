// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  CreationGetView: { revision: 'int', kind: 'text', phase: 'text', content_id: 'text', batch: 'int?', origin_key: 'text?', billing: 'text?', max_e8: 'int?', send_deadline: 'int?', delivery: 'text?', response_id: 'text?', amount_e8: 'int?' },
  CreationModelView: { context_limit: 'int', target_ref: 'text' },
  CreationPendingView: { origin_key: 'text', state: 'text', send_deadline: 'int?' },
  CreationDependencyView: { tenant_id: 'text', space_id: 'text', dependency_id: 'text', author: 'text', author_epoch: 'int', author_membership: 'int', creation_id: 'text', creation_revision: 'int', draft_revision: 'int', plan_id: 'text', requirement_id: 'text', requirement_revision: 'int', kind: 'text', assignee: 'text', assignee_epoch: 'int', assignee_membership: 'int', scope_ref: 'text', scope_digest: 'text', revision: 'int', phase: 'text', result_ref: 'text?', reason: 'text?', accepted_revision: 'int?', accepted_draft: 'int?', changed_ms: 'int' },
  CreationAssigneePageView: { dependency_id: 'text', revision: 'int', phase: 'text', kind: 'text', author: 'text' },
  CreationOpenGapsView: { requirement_id: 'text', kind: 'text' },
  CreationOpenDependencyView: { dependency_id: 'text' },
  CreationAdoptionsView: { accepted_revision: 'int?', accepted_draft: 'int?' },
  CreationConfirmedView: { result_ref: 'text?', content_id: 'text' },
  MatchingLatestView: { requirement_revision: 'int', plan_id: 'text', creation_revision: 'int', draft_revision: 'int', content_id: 'text' },
  MatchingDraftView: { creation_id: 'text', creation_revision: 'int', requirement_revision: 'int', plan_id: 'text', draft_revision: 'int', identity_epoch: 'int', membership_epoch: 'int', content_id: 'text' },
} as const

export class CreationStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  creationGet(q: Readonly<{ tenantId: string, spaceId: string, actor: string, creationId: string, identityEpoch: number, membershipEpoch: number }>) {
    return this.#db.readBound('creation.get', 'tenant text text text int int', [q.tenantId, q.spaceId, q.actor, q.creationId, q.identityEpoch, q.membershipEpoch], views.CreationGetView)
  }
  creationModel(q: Readonly<{ tenantId: string, modelId: string, modelVersion: number }>) {
    return this.#db.readBound('creation.model', 'tenant text int', [q.tenantId, q.modelId, q.modelVersion], views.CreationModelView)
  }
  creationPending(q: Readonly<{ tenantId: string, spaceId: string, actor: string, agentId: string | null, draftId: string }>) {
    return this.#db.readBound('creation.pending', 'tenant text text text? text', [q.tenantId, q.spaceId, q.actor, q.agentId, q.draftId], views.CreationPendingView)
  }
  creationAppend(q: Readonly<{ tenantId: string, spaceId: string, actor: string, creationId: string, expectedRevision: number, identityEpoch: number, membershipEpoch: number, kind: string, phase: string, contentId: string, draftId: string | null, batch: number | null, origin: string | null, changedMs: number }>) {
    return this.#db.writeBound('creation.append', 'tenant text text text int int int text text text text? int? text? int tenant text text int int text int int tenant text text text', [q.tenantId, q.spaceId, q.actor, q.creationId, q.expectedRevision, q.identityEpoch, q.membershipEpoch, q.kind, q.phase, q.contentId, q.draftId, q.batch, q.origin, q.changedMs, q.tenantId, q.spaceId, q.actor, q.membershipEpoch, q.expectedRevision, q.kind, q.identityEpoch, q.membershipEpoch, q.tenantId, q.spaceId, q.actor, q.creationId])
  }
  creationDependency(q: Readonly<{ tenantId: string, spaceId: string, dependencyId: string }>) {
    return this.#db.readBound('creation.dependency', 'tenant text text', [q.tenantId, q.spaceId, q.dependencyId], views.CreationDependencyView)
  }
  creationAssign(q: Readonly<{ tenantId: string, spaceId: string, dependencyId: string, author: string, authorEpoch: number, authorMembership: number, creationId: string, creationRevision: number, draftRevision: number, planId: string, requirementId: string, requirementRevision: number, kind: string, assignee: string, assigneeEpoch: number, assigneeMembership: number, scopeRef: string, scopeDigest: string, changedMs: number }>) {
    return this.#db.writeBound('creation.assign', 'tenant text text text int int text int int text text int text text int int text text int', [q.tenantId, q.spaceId, q.dependencyId, q.author, q.authorEpoch, q.authorMembership, q.creationId, q.creationRevision, q.draftRevision, q.planId, q.requirementId, q.requirementRevision, q.kind, q.assignee, q.assigneeEpoch, q.assigneeMembership, q.scopeRef, q.scopeDigest, q.changedMs])
  }
  creationAssigneePage(q: Readonly<{ tenantId: string, spaceId: string, assignee: string, identityEpoch: number, membershipEpoch: number, afterId: string }>) {
    return this.#db.listBound('creation.assigneePage', 'tenant text text int int text', [q.tenantId, q.spaceId, q.assignee, q.identityEpoch, q.membershipEpoch, q.afterId], views.CreationAssigneePageView)
  }
  creationAuthorPage(q: Readonly<{ tenantId: string, spaceId: string, author: string, creationId: string, identityEpoch: number, membershipEpoch: number, afterId: string }>) {
    return this.#db.listBound('creation.authorPage', 'tenant text text text int int text', [q.tenantId, q.spaceId, q.author, q.creationId, q.identityEpoch, q.membershipEpoch, q.afterId], views.CreationAssigneePageView)
  }
  creationOpenGaps(q: Readonly<{ tenantId: string, spaceId: string, author: string, creationId: string, planId: string }>) {
    return this.#db.listBound('creation.openGaps', 'tenant text text text text', [q.tenantId, q.spaceId, q.author, q.creationId, q.planId], views.CreationOpenGapsView)
  }
  creationOpenDependency(q: Readonly<{ tenantId: string, spaceId: string, author: string, creationId: string, planId: string, requirementId: string, kind: string }>) {
    return this.#db.readBound('creation.openDependency', 'tenant text text text text text text', [q.tenantId, q.spaceId, q.author, q.creationId, q.planId, q.requirementId, q.kind], views.CreationOpenDependencyView)
  }
  creationAdoptions(q: Readonly<{ tenantId: string, spaceId: string, author: string, creationId: string, planId: string }>) {
    return this.#db.listBound('creation.adoptions', 'tenant text text text text', [q.tenantId, q.spaceId, q.author, q.creationId, q.planId], views.CreationAdoptionsView)
  }
  creationConfirmed(q: Readonly<{ tenantId: string, spaceId: string, actor: string, creationId: string, identityEpoch: number, membershipEpoch: number, requirementId: string, kind: string }>) {
    return this.#db.readBound('creation.confirmed', 'tenant text text text int int text text', [q.tenantId, q.spaceId, q.actor, q.creationId, q.identityEpoch, q.membershipEpoch, q.requirementId, q.kind], views.CreationConfirmedView)
  }
  creationAdvance(q: Readonly<{ phase: string, resultRef: string | null, reason: string | null, acceptedRevision: number | null, acceptedDraft: number | null, changedMs: number, tenantId: string, spaceId: string, dependencyId: string, revision: number }>) {
    return this.#db.writeBound('creation.advance', 'text text? text? int? int? int tenant text text int', [q.phase, q.resultRef, q.reason, q.acceptedRevision, q.acceptedDraft, q.changedMs, q.tenantId, q.spaceId, q.dependencyId, q.revision])
  }
  matchingLatest(q: Readonly<{ tenantId: string, spaceId: string, actor: string, creationId: string, identityEpoch: number, membershipEpoch: number }>) {
    return this.#db.readBound('matching.latest', 'tenant text text text int int', [q.tenantId, q.spaceId, q.actor, q.creationId, q.identityEpoch, q.membershipEpoch], views.MatchingLatestView)
  }
  matchingRecord(q: Readonly<{ tenantId: string, spaceId: string, actor: string, creationId: string, identityEpoch: number, membershipEpoch: number, requirementRevision: number, planId: string, creationRevision: number, draftRevision: number, contentId: string, createdMs: number }>) {
    return this.#db.writeBound('matching.record', 'tenant text text text int int int text int int text int', [q.tenantId, q.spaceId, q.actor, q.creationId, q.identityEpoch, q.membershipEpoch, q.requirementRevision, q.planId, q.creationRevision, q.draftRevision, q.contentId, q.createdMs])
  }
  matchingDraft(q: Readonly<{ tenantId: string, spaceId: string, actor: string, draftId: string }>) {
    return this.#db.readBound('matching.draft', 'tenant text text text', [q.tenantId, q.spaceId, q.actor, q.draftId], views.MatchingDraftView)
  }
}
