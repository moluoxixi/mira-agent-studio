// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  KbProofView: { tenant_id: 'text', run_id: 'text', provider: 'text', package_digest: 'text', source_id: 'text', source_digest: 'text', expected_revision: 'int', actor: 'text', space_id: 'text', membership_epoch: 'int', grant_rev: 'int', expires_ms: 'int', used_ms: 'int?' },
  KbBindingView: { tenant_id: 'text', binding_id: 'text', source_id: 'text', source_identity: 'text', source_digest: 'text', revision: 'int', connection_id: 'text', conn_rev: 'int', verification_id: 'text', state: 'text' },
  KbAllowView: { present: 'int' },
  KbReadView: { tenant_id: 'text', use_id: 'text', actor: 'text', space_id: 'text', membership_epoch: 'int', action: 'text', source_id: 'text', source_digest: 'text', revision: 'int', grant_rev: 'int', state: 'text', result_id: 'text?', created_ms: 'int' },
  KbCiteView: { tenant_id: 'text', use_id: 'text', actor: 'text', space_id: 'text', membership_epoch: 'int', action: 'text', source_id: 'text', source_digest: 'text', revision: 'int', grant_rev: 'int', state: 'text', result_id: 'text?', created_ms: 'int', content_id: 'text', digest: 'text' },
  RecoveryKnowledgeView: { object_id: 'text', content_id: 'text', purpose: 'text', digest: 'text', created_ms: 'int', bound: 'int', shared: 'int' },
  KbChatSourcesView: { citation_id: 'text' },
  KbCitesView: { citation_id: 'text', content_id: 'text', digest: 'text', revision: 'int', source_id: 'text', source_digest: 'text', membership_epoch: 'int', grant_rev: 'int', subject_id: 'text?' },
  IndexKnowledgeView: { position: 'int', space_id: 'text', expires_ms: 'int', binding_id: 'text', revision: 'int', source_id: 'text', source_digest: 'text' },
  KbTraceJobsView: { actor: 'text', space_id: 'text', job_id: 'text' },
} as const

export class KnowledgeStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  kbPackage(q: Readonly<{ provider: string, digest: string, installedMs: number }>) {
    return this.#db.writeBound('kb.package', 'text text int', [q.provider, q.digest, q.installedMs])
  }
  kbTest(q: Readonly<{ tenantId: string, runId: string, provider: string, packageDigest: string, sourceId: string, sourceDigest: string, expectedRevision: number, actor: string, spaceId: string, membershipEpoch: number, grantRev: number, expiresMs: number }>) {
    return this.#db.writeBound('kb.test', 'tenant text text text text text int text text int int int', [q.tenantId, q.runId, q.provider, q.packageDigest, q.sourceId, q.sourceDigest, q.expectedRevision, q.actor, q.spaceId, q.membershipEpoch, q.grantRev, q.expiresMs])
  }
  kbProof(q: Readonly<{ tenantId: string, runId: string, actor: string, spaceId: string, expectedRevision: number, expiresMs: number }>) {
    return this.#db.readBound('kb.proof', 'tenant text text text int int', [q.tenantId, q.runId, q.actor, q.spaceId, q.expectedRevision, q.expiresMs], views.KbProofView)
  }
  kbConsume(q: Readonly<{ usedMs: number | null, tenantId: string, runId: string }>) {
    return this.#db.writeBound('kb.consume', 'int? tenant text', [q.usedMs, q.tenantId, q.runId])
  }
  kbBinding(q: Readonly<{ tenantId: string }>) {
    return this.#db.readBound('kb.binding', 'tenant', [q.tenantId], views.KbBindingView)
  }
  kbCreate(q: Readonly<{ tenantId: string, bindingId: string, sourceId: string, sourceIdentity: string, sourceDigest: string, connectionId: string, connRev: number, verificationId: string }>) {
    return this.#db.writeBound('kb.create', 'tenant text text text text text int text', [q.tenantId, q.bindingId, q.sourceId, q.sourceIdentity, q.sourceDigest, q.connectionId, q.connRev, q.verificationId])
  }
  kbRepair(q: Readonly<{ sourceId: string, sourceDigest: string, connectionId: string, connRev: number, verificationId: string, tenantId: string, sourceIdentity: string, revision: number }>) {
    return this.#db.writeBound('kb.repair', 'text text text int text tenant text int', [q.sourceId, q.sourceDigest, q.connectionId, q.connRev, q.verificationId, q.tenantId, q.sourceIdentity, q.revision])
  }
  kbDisable(q: Readonly<{ tenantId: string, revision: number }>) {
    return this.#db.writeBound('kb.disable', 'tenant int', [q.tenantId, q.revision])
  }
  kbScope(q: Readonly<{ tenantId: string, bindingId: string, revision: number, spaceId: string, expiresMs: number }>) {
    return this.#db.writeBound('kb.scope', 'tenant text int text int', [q.tenantId, q.bindingId, q.revision, q.spaceId, q.expiresMs])
  }
  kbAuthorize(q: Readonly<{ tenantId: string, bindingId: string, revision: number, spaceId: string, action: string }>) {
    return this.#db.writeBound('kb.authorize', 'tenant text int text text', [q.tenantId, q.bindingId, q.revision, q.spaceId, q.action])
  }
  kbAllow(q: Readonly<{ tenantId: string, bindingId: string | null, revision: number, spaceId: string, action: string, expiresMs: number }>) {
    return this.#db.readBound('kb.allow', 'tenant text? int text text int', [q.tenantId, q.bindingId, q.revision, q.spaceId, q.action, q.expiresMs], views.KbAllowView)
  }
  kbEvent(q: Readonly<{ tenantId: string, bindingId: string, revision: number, actor: string, action: string, occurredMs: number }>) {
    return this.#db.writeBound('kb.event', 'tenant text int text text int', [q.tenantId, q.bindingId, q.revision, q.actor, q.action, q.occurredMs])
  }
  kbUse(q: Readonly<{ tenantId: string, useId: string, actor: string, spaceId: string, membershipEpoch: number, action: string, sourceId: string, sourceDigest: string, revision: number, grantRev: number, createdMs: number }>) {
    return this.#db.writeBound('kb.use', 'tenant text text text int text text text int int int', [q.tenantId, q.useId, q.actor, q.spaceId, q.membershipEpoch, q.action, q.sourceId, q.sourceDigest, q.revision, q.grantRev, q.createdMs])
  }
  kbFinish(q: Readonly<{ state: string, resultId: string | null, tenantId: string, useId: string }>) {
    return this.#db.writeBound('kb.finish', 'text text? tenant text', [q.state, q.resultId, q.tenantId, q.useId])
  }
  kbRead(q: Readonly<{ tenantId: string, useId: string, actor: string, spaceId: string }>) {
    return this.#db.readBound('kb.read', 'tenant text text text', [q.tenantId, q.useId, q.actor, q.spaceId], views.KbReadView)
  }
  kbSnapshot(q: Readonly<{ tenantId: string, citationId: string, useId: string, contentId: string, digest: string }>) {
    return this.#db.writeBound('kb.snapshot', 'tenant text text text text', [q.tenantId, q.citationId, q.useId, q.contentId, q.digest])
  }
  kbCite(q: Readonly<{ tenantId: string, citationId: string, actor: string, spaceId: string }>) {
    return this.#db.readBound('kb.cite', 'tenant text text text', [q.tenantId, q.citationId, q.actor, q.spaceId], views.KbCiteView)
  }
  kbLineage(q: Readonly<{ tenantId: string, citationId: string, subjectKind: string, subjectId: string, createdMs: number }>) {
    return this.#db.writeBound('kb.lineage', 'tenant text text text int', [q.tenantId, q.citationId, q.subjectKind, q.subjectId, q.createdMs])
  }
  kbFolder(q: Readonly<{ tenantId: string, bindingId: string, folderId: string }>) {
    return this.#db.writeBound('kb.folder', 'tenant text text', [q.tenantId, q.bindingId, q.folderId])
  }
  kbDoc(q: Readonly<{ tenantId: string, docId: string, folderId: string | null, remoteDigest: string }>) {
    return this.#db.writeBound('kb.doc', 'tenant text text? text', [q.tenantId, q.docId, q.folderId, q.remoteDigest])
  }
  kbPage(q: Readonly<{ tenantId: string, docId: string, docVer: string, contentId: string, createdMs: number }>) {
    return this.#db.writeBound('kb.page', 'tenant text text text int', [q.tenantId, q.docId, q.docVer, q.contentId, q.createdMs])
  }
  kbVersion(q: Readonly<{ tenantId: string, docId: string, docVer: string }>) {
    return this.#db.readBound('kb.version', 'tenant text text', [q.tenantId, q.docId, q.docVer], views.KbAllowView)
  }
  kbIssue(q: Readonly<{ tenantId: string, docId: string, docVer: string, spaceId: string, actor: string, issuedMs: number }>) {
    return this.#db.writeBound('kb.issue', 'tenant text text text text int', [q.tenantId, q.docId, q.docVer, q.spaceId, q.actor, q.issuedMs])
  }
  kbUnissue(q: Readonly<{ revokedMs: number | null, tenantId: string, docId: string, docVer: string, spaceId: string }>) {
    return this.#db.writeBound('kb.unissue', 'int? tenant text text text', [q.revokedMs, q.tenantId, q.docId, q.docVer, q.spaceId])
  }
  recoveryKnowledge(q: Readonly<{ tenantId: string, category: string, cutoff: number }>) {
    return this.#db.listBound('recovery.knowledge', 'tenant text int', [q.tenantId, q.category, q.cutoff], views.RecoveryKnowledgeView)
  }
  kbChatSources(q: Readonly<{ tenantId: string, jobIds: string }>) {
    return this.#db.listBound('kb.chatSources', 'tenant text', [q.tenantId, q.jobIds], views.KbChatSourcesView)
  }
  kbCites(q: Readonly<{ tenantId: string, actor: string, spaceId: string, citationIds: string }>) {
    return this.#db.listBound('kb.cites', 'tenant text text text', [q.tenantId, q.actor, q.spaceId, q.citationIds], views.KbCitesView)
  }
  kbInterrupted(q: Readonly<{ tenantId: string }>) {
    return this.#db.writeBound('kb.interrupted', 'tenant', [q.tenantId])
  }
  indexKnowledge(q: Readonly<{ tenantId: string, after: number }>) {
    return this.#db.listBound('index.knowledge', 'tenant int', [q.tenantId, q.after], views.IndexKnowledgeView)
  }
  kbTraceJobs(q: Readonly<{ tenantId: string, useId: string, after: string, take: number }>) {
    return this.#db.listBound('kb.traceJobs', 'tenant text text tenant text limit', [q.tenantId, q.useId, q.after, q.tenantId, q.useId, q.take], views.KbTraceJobsView)
  }
}
