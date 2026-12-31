// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  IntakeGetView: { tenant_id: 'text', space_id: 'text', intake_id: 'text', author: 'text', identity_epoch: 'int', membership_epoch: 'int', agent_id: 'text', version: 'int', basis_id: 'text', grant_rev: 'int', content_id: 'text', created_ms: 'int', expires_ms: 'int', revision: 'int', state: 'text', job_id: 'text?', manifest_digest: 'text?' },
  IntakeListView: { intake_id: 'text' },
  IntakeLinesView: { tenant_id: 'text', space_id: 'text', intake_id: 'text', position: 'int', file_id: 'text', digest: 'text', size_bytes: 'int', batch_revision: 'int', verified_ms: 'int' },
  IntakeCoverageView: { count: 'int' },
  RecoveryIntakeFilesView: { object_id: 'text', content_id: 'text', purpose: 'text', digest: 'text', created_ms: 'int', bound: 'int', shared: 'int' },
  SiteeditByIdView: { tenant_id: 'text', space_id: 'text', site_id: 'text', edit_id: 'text', base_version: 'int', base_revision: 'int', actor: 'text', run_id: 'text', job_id: 'text', environment_id: 'text', model_id: 'text', model_ver: 'int', expires_ms: 'int', state: 'text', candidate_id: 'text?', candidate_digest: 'text?' },
  SitesGetView: { tenant_id: 'text', space_id: 'text', site_id: 'text', author: 'text', identity_epoch: 'int', membership_epoch: 'int', revision: 'int', current_version: 'int', preview_version: 'int?', live_version: 'int?', state: 'text' },
  SitesVersionView: { tenant_id: 'text', space_id: 'text', site_id: 'text', version: 'int', job_id: 'text', attempt_id: 'text', content_id: 'text', digest: 'text', origin: 'text', base_version: 'int', created_ms: 'int', actor: 'text', basis_id: 'text', job_state: 'text', last_attempt: 'text' },
  SitesPublicationView: { tenant_id: 'text', space_id: 'text', site_id: 'text', version: 'int', review_id: 'text', policy_id: 'text', grant_id: 'text', policy_rev: 'int', grant_rev: 'int', state: 'text', created_ms: 'int', ended_ms: 'int?', author: 'text', digest: 'text', review_state: 'text', valid_from: 'int', expires_ms: 'int', grant_state: 'text', policy_state: 'text' },
} as const

export class IntakeStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  intakeCreate(q: Readonly<{ tenantId: string, spaceId: string, intakeId: string, author: string, identityEpoch: number, membershipEpoch: number, agentId: string, version: number, basisId: string, grantRev: number, contentId: string, createdMs: number, expiresMs: number }>) {
    return this.#db.writeBound('intake.create', 'tenant text text text int int text int text int text int int', [q.tenantId, q.spaceId, q.intakeId, q.author, q.identityEpoch, q.membershipEpoch, q.agentId, q.version, q.basisId, q.grantRev, q.contentId, q.createdMs, q.expiresMs])
  }
  intakeGet(q: Readonly<{ tenantId: string, spaceId: string, intakeId: string, author: string }>) {
    return this.#db.readBound('intake.get', 'tenant text text text', [q.tenantId, q.spaceId, q.intakeId, q.author], views.IntakeGetView)
  }
  intakeList(q: Readonly<{ tenantId: string, spaceId: string, author: string }>) {
    return this.#db.listBound('intake.list', 'tenant text text', [q.tenantId, q.spaceId, q.author], views.IntakeListView)
  }
  intakeLines(q: Readonly<{ tenantId: string, spaceId: string, intakeId: string }>) {
    return this.#db.listBound('intake.lines', 'tenant text text', [q.tenantId, q.spaceId, q.intakeId], views.IntakeLinesView)
  }
  intakeAdd(q: Readonly<{ tenantId: string, spaceId: string, intakeId: string, position: number, fileId: string, digest: string, sizeBytes: number, batchRevision: number, verifiedMs: number }>) {
    return this.#db.writeBound('intake.add', 'tenant text text int text text int int int', [q.tenantId, q.spaceId, q.intakeId, q.position, q.fileId, q.digest, q.sizeBytes, q.batchRevision, q.verifiedMs])
  }
  intakeAdvance(q: Readonly<{ state: string, tenantId: string, spaceId: string, intakeId: string, revision: number, expiresMs: number }>) {
    return this.#db.writeBound('intake.advance', 'text tenant text text int int', [q.state, q.tenantId, q.spaceId, q.intakeId, q.revision, q.expiresMs])
  }
  intakeConfirm(q: Readonly<{ tenantId: string, spaceId: string, intakeId: string, revision: number, manifestDigest: string, jobId: string, actor: string, confirmedMs: number }>) {
    return this.#db.writeBound('intake.confirm', 'tenant text text int text text text int', [q.tenantId, q.spaceId, q.intakeId, q.revision, q.manifestDigest, q.jobId, q.actor, q.confirmedMs])
  }
  intakeConfirmed(q: Readonly<{ tenantId: string, spaceId: string, actor: string, jobId: string }>) {
    return this.#db.readBound('intake.confirmed', 'tenant text text text', [q.tenantId, q.spaceId, q.actor, q.jobId], views.IntakeGetView)
  }
  intakeCoverage(q: Readonly<{ tenantId: string, spaceId: string, jobId: string, actor: string }>) {
    return this.#db.readBound('intake.coverage', 'tenant text text text', [q.tenantId, q.spaceId, q.jobId, q.actor], views.IntakeCoverageView)
  }
  recoveryIntakeFiles(q: Readonly<{ tenantId: string, createdMs: number }>) {
    return this.#db.listBound('recovery.intakeFiles', 'tenant int', [q.tenantId, q.createdMs], views.RecoveryIntakeFilesView)
  }
}

export class SiteeditStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  siteeditBegin(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, editId: string, baseVersion: number, baseRevision: number, actor: string, runId: string, jobId: string, environmentId: string, modelId: string, modelVer: number, expiresMs: number }>) {
    return this.#db.writeBound('siteedit.begin', 'tenant text text text int int text text text text text int int', [q.tenantId, q.spaceId, q.siteId, q.editId, q.baseVersion, q.baseRevision, q.actor, q.runId, q.jobId, q.environmentId, q.modelId, q.modelVer, q.expiresMs])
  }
  siteeditById(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, editId: string, actor: string }>) {
    return this.#db.readBound('siteedit.byId', 'tenant text text text text', [q.tenantId, q.spaceId, q.siteId, q.editId, q.actor], views.SiteeditByIdView)
  }
  siteeditCheckpoint(q: Readonly<{ candidateId: string | null, candidateDigest: string | null, tenantId: string, spaceId: string, editId: string, actor: string, expiresMs: number }>) {
    return this.#db.writeBound('siteedit.checkpoint', 'text? text? tenant text text text int', [q.candidateId, q.candidateDigest, q.tenantId, q.spaceId, q.editId, q.actor, q.expiresMs])
  }
  siteeditFail(q: Readonly<{ tenantId: string, spaceId: string, editId: string, actor: string }>) {
    return this.#db.writeBound('siteedit.fail', 'tenant text text text', [q.tenantId, q.spaceId, q.editId, q.actor])
  }
  siteeditSave(q: Readonly<{ tenantId: string, spaceId: string, editId: string, actor: string, expiresMs: number }>) {
    return this.#db.writeBound('siteedit.save', 'tenant text text text int', [q.tenantId, q.spaceId, q.editId, q.actor, q.expiresMs])
  }
}

export class SitesStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  sitesStart(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, author: string, identityEpoch: number, membershipEpoch: number }>) {
    return this.#db.writeBound('sites.start', 'tenant text text text int int', [q.tenantId, q.spaceId, q.siteId, q.author, q.identityEpoch, q.membershipEpoch])
  }
  sitesGet(q: Readonly<{ tenantId: string, spaceId: string, siteId: string }>) {
    return this.#db.readBound('sites.get', 'tenant text text', [q.tenantId, q.spaceId, q.siteId], views.SitesGetView)
  }
  sitesList(q: Readonly<{ tenantId: string, spaceId: string, author: string, review: number }>) {
    return this.#db.listBound('sites.list', 'tenant text text int', [q.tenantId, q.spaceId, q.author, q.review], views.SitesGetView)
  }
  sitesVersion(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, version: number }>) {
    return this.#db.readBound('sites.version', 'tenant text text int', [q.tenantId, q.spaceId, q.siteId, q.version], views.SitesVersionView)
  }
  sitesCreateVersion(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, version: number, jobId: string, attemptId: string, contentId: string, digest: string, origin: string, baseVersion: number, createdMs: number }>) {
    return this.#db.writeBound('sites.createVersion', 'tenant text text int text text text text text int int', [q.tenantId, q.spaceId, q.siteId, q.version, q.jobId, q.attemptId, q.contentId, q.digest, q.origin, q.baseVersion, q.createdMs])
  }
  sitesDraft(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, revision: number, author: string }>) {
    return this.#db.writeBound('sites.draft', 'tenant text text int text', [q.tenantId, q.spaceId, q.siteId, q.revision, q.author])
  }
  sitesPreview(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, currentVersion: number, author: string }>) {
    return this.#db.writeBound('sites.preview', 'tenant text text int text', [q.tenantId, q.spaceId, q.siteId, q.currentVersion, q.author])
  }
  sitesSubmit(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, revision: number, author: string }>) {
    return this.#db.writeBound('sites.submit', 'tenant text text int text', [q.tenantId, q.spaceId, q.siteId, q.revision, q.author])
  }
  sitesRequest(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, version: number, reviewId: string, policyId: string, grantId: string, createdMs: number }>) {
    return this.#db.writeBound('sites.request', 'tenant text text int text text text int', [q.tenantId, q.spaceId, q.siteId, q.version, q.reviewId, q.policyId, q.grantId, q.createdMs])
  }
  sitesPublication(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, state: string }>) {
    return this.#db.readBound('sites.publication', 'tenant text text text', [q.tenantId, q.spaceId, q.siteId, q.state], views.SitesPublicationView)
  }
  sitesDecision(q: Readonly<{ state: string, endedMs: number | null, tenantId: string, spaceId: string, reviewId: string, previousState: string }>) {
    return this.#db.writeBound('sites.decision', 'text int? tenant text text text', [q.state, q.endedMs, q.tenantId, q.spaceId, q.reviewId, q.previousState])
  }
  sitesReview(q: Readonly<{ state: string, approve: number, tenantId: string, spaceId: string, siteId: string, revision: number, author: string }>) {
    return this.#db.writeBound('sites.review', 'text int tenant text text int text', [q.state, q.approve, q.tenantId, q.spaceId, q.siteId, q.revision, q.author])
  }
  sitesWithdraw(q: Readonly<{ tenantId: string, spaceId: string, siteId: string, revision: number, author: string }>) {
    return this.#db.writeBound('sites.withdraw', 'tenant text text int text', [q.tenantId, q.spaceId, q.siteId, q.revision, q.author])
  }
}
