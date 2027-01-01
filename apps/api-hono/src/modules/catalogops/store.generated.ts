// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  CatalogOpsPendingView: { capability_id: 'text', source_revision: 'int', source_digest: 'text', revision: 'int', title: 'text', reason: 'text', kind: 'text', version: 'int', resource_id: 'text', delivery_mode: 'text', reference_id: 'text', reference_version: 'int' },
  CatalogOpsFeedbackView: { requirement_id: 'text', kind: 'text', revision: 'int', target_hash: 'text', reason: 'text' },
  CatalogOpsChangesView: { tenant_id: 'text', space_id: 'text', sequence: 'int', kind: 'text', capability_id: 'text?', term: 'text?', revision: 'int', changed_ms: 'int' },
  CatalogOpsWatermarkView: { sequence: 'int' },
  CatalogOpsTermView: { definition: 'text', state: 'text', revision: 'int' },
  CatalogOpsTermsView: { space_id: 'text', term: 'text', definition: 'text', state: 'text', revision: 'int', ambiguous: 'int' },
  CatalogOpsDescriptionView: { source_digest: 'text', source_revision: 'int', revision: 'int', state: 'text', title: 'text', proposer: 'text', reason: 'text', decision_reason: 'text?' },
  CatalogOpsApprovedView: { title: 'text', revision: 'int' },
} as const

export class CatalogopsStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  catalogOpsPending(q: Readonly<{ tenantId: string, spaceId: string, person: string, mine: number, kind: string, after: string }>) {
    return this.#db.listBound('catalogOps.pending', 'tenant text text text int text text text', [q.tenantId, q.spaceId, q.spaceId, q.person, q.mine, q.kind, q.kind, q.after], views.CatalogOpsPendingView)
  }
  catalogOpsFeedback(q: Readonly<{ tenantId: string, spaceId: string, actor: string, creationId: string, planId: string }>) {
    return this.#db.listBound('catalogOps.feedback', 'tenant text text text text', [q.tenantId, q.spaceId, q.actor, q.creationId, q.planId], views.CatalogOpsFeedbackView)
  }
  catalogOpsRecord(q: Readonly<{ tenantId: string, spaceId: string, actor: string, creationId: string, planId: string, requirementId: string, kind: string, revision: number, targetHash: string, reason: string, createdMs: number }>) {
    return this.#db.writeBound('catalogOps.record', 'tenant text text text text text text int text text int', [q.tenantId, q.spaceId, q.actor, q.creationId, q.planId, q.requirementId, q.kind, q.revision, q.targetHash, q.reason, q.createdMs])
  }
  catalogOpsChanges(q: Readonly<{ tenantId: string, spaceId: string, after: number, take: number }>) {
    return this.#db.listBound('catalogOps.changes', 'tenant text int limit', [q.tenantId, q.spaceId, q.after, q.take], views.CatalogOpsChangesView)
  }
  catalogOpsWatermark(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.readBound('catalogOps.watermark', 'tenant text', [q.tenantId, q.spaceId], views.CatalogOpsWatermarkView)
  }
  catalogOpsNotify(q: Readonly<{ tenantId: string, spaceId: string, sequence: number, kind: string, capabilityId: string | null, term: string | null, revision: number, changedMs: number }>) {
    return this.#db.writeBound('catalogOps.notify', 'tenant text int text text? text? int int', [q.tenantId, q.spaceId, q.sequence, q.kind, q.capabilityId, q.term, q.revision, q.changedMs])
  }
  catalogOpsTerm(q: Readonly<{ tenantId: string, spaceId: string, term: string }>) {
    return this.#db.readBound('catalogOps.term', 'tenant text text', [q.tenantId, q.spaceId, q.term], views.CatalogOpsTermView)
  }
  catalogOpsTerms(q: Readonly<{ tenantId: string, spaceId: string, activeOnly: number, afterTerm: string, afterSpace: string, take: number }>) {
    return this.#db.listBound('catalogOps.terms', 'text tenant text int text text limit', [q.spaceId, q.tenantId, q.spaceId, q.activeOnly, q.afterTerm, q.afterSpace, q.take], views.CatalogOpsTermsView)
  }
  catalogOpsInsertTerm(q: Readonly<{ tenantId: string, spaceId: string, term: string, definition: string, actor: string, reason: string, changedMs: number }>) {
    return this.#db.writeBound('catalogOps.insertTerm', 'tenant text text text text text int', [q.tenantId, q.spaceId, q.term, q.definition, q.actor, q.reason, q.changedMs])
  }
  catalogOpsUpdateTerm(q: Readonly<{ tenantId: string, spaceId: string, term: string, expectedRevision: number, state: string, definition: string, actor: string, reason: string, changedMs: number }>) {
    return this.#db.writeBound('catalogOps.updateTerm', 'text text text text int tenant text text int', [q.definition, q.state, q.actor, q.reason, q.changedMs, q.tenantId, q.spaceId, q.term, q.expectedRevision])
  }
  catalogOpsDescription(q: Readonly<{ tenantId: string, spaceId: string, capabilityId: string }>) {
    return this.#db.readBound('catalogOps.description', 'tenant text text', [q.tenantId, q.spaceId, q.capabilityId], views.CatalogOpsDescriptionView)
  }
  catalogOpsApproved(q: Readonly<{ tenantId: string, spaceId: string, capabilityId: string, digest: string }>) {
    return this.#db.readBound('catalogOps.approved', 'tenant text text text', [q.tenantId, q.spaceId, q.capabilityId, q.digest], views.CatalogOpsApprovedView)
  }
  catalogOpsPropose(q: Readonly<{ tenantId: string, spaceId: string, capabilityId: string, digest: string, sourceRevision: number, revision: number, title: string, actor: string, reason: string, proposedMs: number }>) {
    return this.#db.writeBound('catalogOps.propose', 'tenant text text text int int text text text int', [q.tenantId, q.spaceId, q.capabilityId, q.digest, q.sourceRevision, q.revision, q.title, q.actor, q.reason, q.proposedMs])
  }
  catalogOpsDecide(q: Readonly<{ tenantId: string, spaceId: string, capabilityId: string, digest: string, sourceRevision: number, expectedRevision: number, state: string, actor: string, reason: string, decidedMs: number }>) {
    return this.#db.writeBound('catalogOps.decide', 'text text text int tenant text text text int int text', [q.state, q.actor, q.reason, q.decidedMs, q.tenantId, q.spaceId, q.capabilityId, q.digest, q.sourceRevision, q.expectedRevision, q.actor])
  }
}
