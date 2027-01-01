// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  QualityCaseView: { tenant_id: 'text', case_id: 'text', feedback_id: 'text', agent_id: 'text', version: 'int', basis_id: 'text', state: 'text', revision: 'int', actor: 'text', job_id: 'text', attempt_id: 'text', category: 'text' },
  QualityListView: { caseId: 'text', version: 'int', state: 'text', revision: 'int', category: 'text', attemptId: 'text', createdMs: 'int' },
  VerificationGetView: { tenant_id: 'text', batch_id: 'text', job_id: 'text', attempt_id: 'text', actor: 'text', file_id: 'text?', source_digest: 'text', answer_digest: 'text', sheet: 'text', rule_version: 'text', first_row: 'int', last_row: 'int', next_row: 'int', total_rows: 'int', revision: 'int', created_ms: 'int' },
  VerificationRowsView: { dataRow: 'int', sourceRow: 'int', revision: 'int', state: 'text', reason: 'text' },
  VerificationCountsView: { state: 'text', total: 'int' },
  GovernanceScanView: { category: 'text', source: 'text', origin: 'text', occurred: 'int', expected: 'int?', observed: 'int?' },
  GovernanceListView: { incidentId: 'text', revision: 'int', state: 'text', updatedMs: 'int', traceId: 'text', category: 'text', latest: 'text' },
  GovernanceIncidentView: { tenant_id: 'text', incident_id: 'text', impact_id: 'text', owner: 'text', revision: 'int', state: 'text', updated_ms: 'int', source_ref: 'text', trace_id: 'text', category: 'text', occurred_ms: 'int', expected_count: 'int?', observed_count: 'int?' },
  GovernanceFactsView: { revision: 'int', decision: 'text', actor: 'text', occurredMs: 'int' },
  NoticesListView: { noticeId: 'text', incidentId: 'text', revision: 'int', expiresMs: 'int', createdMs: 'int', seen: 'int', latest: 'text' },
  NoticesCurrentView: { incident_id: 'text', incident_rev: 'int' },
  NoticesRouteGetView: { revision: 'int' },
  NoticesAllowedView: { enabled: 'int' },
  NoticesReceiptView: { deliveryId: 'text', state: 'text', deliveredMs: 'int' },
  RecoveryPolicyView: { tenant_id: 'text', category: 'text', days: 'int', automatic: 'int', revision: 'int', updated_ms: 'int', next_check_ms: 'int', operator: 'text' },
  RecoveryPlansView: { category: 'text', days: 'int', automatic: 'int', revision: 'int' },
  RecoveryPlanView: { tenant_id: 'text', work_id: 'text', category: 'text', actor: 'text', policy_rev: 'int', digest: 'text', created_ms: 'int', expires_ms: 'int', completed_ms: 'int?', removed: 'int' },
  RecoveryHoldsView: { holdId: 'text', category: 'text', objectId: 'text', reason: 'text', revision: 'int', createdMs: 'int' },
  RecoveryHoldCursorView: { present: 'int' },
  RecoveryRetainedView: { hold_id: 'text' },
  RecoveryFilesView: { object_id: 'text', content_id: 'text', purpose: 'text', digest: 'text', created_ms: 'int', bound: 'int', shared: 'int' },
  RecoveryUncertainView: { pending: 'int' },
  VerificationBatchesView: { batchId: 'text', revision: 'int', firstRow: 'int', lastRow: 'int', nextRow: 'int', sheet: 'text', fileId: 'text?', totalRows: 'int', createdMs: 'int' },
  NoticesSettingsView: { enabled: 'int', revision: 'int', consent: 'int', consentRevision: 'int' },
  QualityEvaluationView: { tenant_id: 'text', case_id: 'text', feedback_id: 'text', agent_id: 'text', version: 'int', basis_id: 'text', state: 'text', revision: 'int', actor: 'text', job_id: 'text', attempt_id: 'text', content_id: 'text', category: 'text', decision: 'text?', score: 'int?', sample_ref: 'text?' },
  QualityRunForVersionView: { tenant_id: 'text', case_id: 'text', revision: 'int', origin_key: 'text', operator: 'text', sample_ref: 'text', rule: 'text', target_job_id: 'text', target_attempt_id: 'text', agent_id: 'text', version: 'int', release_digest: 'text', environment_id: 'text', environment_rev: 'int', model_id: 'text', model_ver: 'int', grant_rev: 'int', created_ms: 'int', state: 'text', finished_ms: 'int?' },
  TraceSearchView: { job_id: 'text' },
  TraceSourceView: { source_ref: 'text', category: 'text' },
  TraceBasisView: { submission_id: 'text', grant_id: 'text', grant_rev: 'int' },
  TraceAttemptsView: { attempt_id: 'text', attempt_no: 'int', state: 'text', run_id: 'text?', run_state: 'text?', started_ms: 'int?', resource_key: 'text?', origin: 'text?', model_state: 'text?', model_id: 'text?', model_ver: 'int?', created_ms: 'int?', phase: 'text?', updated_ms: 'int?' },
  TraceStepsView: { step_id: 'text', kind: 'text', call_id: 'text?', operation_id: 'text?', state: 'text' },
  TraceAlertsView: { kind: 'text', origin_ref: 'text', alert_id: 'text' },
  TraceIncidentsView: { incident_id: 'text', state: 'text', category: 'text', trace_id: 'text', occurred_ms: 'int' },
  TraceNoticesView: { notice_id: 'text', created_ms: 'int', expires_ms: 'int', seen_ms: 'int?', inbox_state: 'text?', external_state: 'text?' },
  ReminderRouteView: { tenant_id: 'text', receiver_ref: 'text', enabled: 'int', revision: 'int' },
  ReminderConsentView: { tenant_id: 'text', actor: 'text', route_revision: 'int', enabled: 'int', expires_ms: 'int', revision: 'int' },
  ReminderItemView: { tenant_id: 'text', notice_id: 'text', delivery_id: 'text', recipient: 'text', receiver_ref: 'text', route_revision: 'int', consent_revision: 'int', state: 'text', created_ms: 'int', checked_ms: 'int?', delivered_ms: 'int?' },
  ReminderPendingView: { notice_id: 'text' },
  TraceChargeView: { origin_key: 'text', purpose: 'text', reserved_ms: 'int' },
  TraceExecutionOwnerView: { job_id: 'text', attempt_id: 'text' },
  TraceToolOwnerView: { step_id: 'text', operation_id: 'text?' },
  TraceSentAttemptView: { attempt_id: 'text' },
  LogReadView: { traceId: 'text', occurredMs: 'int', category: 'text', state: 'text' },
} as const

export class GovernanceStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  qualityFeedback(q: Readonly<{ tenantId: string, feedbackId: string, jobId: string, attemptId: string, actor: string, category: string, contentId: string, createdMs: number }>) {
    return this.#db.writeBound('quality.feedback', 'tenant text text text text text text int', [q.tenantId, q.feedbackId, q.jobId, q.attemptId, q.actor, q.category, q.contentId, q.createdMs])
  }
  qualityOpen(q: Readonly<{ tenantId: string, caseId: string, feedbackId: string, agentId: string, version: number, basisId: string }>) {
    return this.#db.writeBound('quality.open', 'tenant text text text int text', [q.tenantId, q.caseId, q.feedbackId, q.agentId, q.version, q.basisId])
  }
  qualityCase(q: Readonly<{ tenantId: string, caseId: string }>) {
    return this.#db.readBound('quality.case', 'tenant text', [q.tenantId, q.caseId], views.QualityCaseView)
  }
  qualityList(q: Readonly<{ tenantId: string, jobId: string, actor: string }>) {
    return this.#db.listBound('quality.list', 'tenant text text', [q.tenantId, q.jobId, q.actor], views.QualityListView)
  }
  qualityRevise(q: Readonly<{ state: string, tenantId: string, caseId: string, revision: number }>) {
    return this.#db.writeBound('quality.revise', 'text tenant text int', [q.state, q.tenantId, q.caseId, q.revision])
  }
  qualityAssess(q: Readonly<{ tenantId: string, caseId: string, revision: number, operator: string, decision: string, score: number | null, sampleRef: string | null, createdMs: number }>) {
    return this.#db.writeBound('quality.assess', 'tenant text int text text int? text? int', [q.tenantId, q.caseId, q.revision, q.operator, q.decision, q.score, q.sampleRef, q.createdMs])
  }
  verificationStart(q: Readonly<{ tenantId: string, batchId: string, jobId: string, attemptId: string, actor: string, fileId: string | null, sourceDigest: string, answerDigest: string, sheet: string, ruleVersion: string, firstRow: number, lastRow: number, nextRow: number, totalRows: number, createdMs: number }>) {
    return this.#db.writeBound('verification.start', 'tenant text text text text text? text text text text int int int int int', [q.tenantId, q.batchId, q.jobId, q.attemptId, q.actor, q.fileId, q.sourceDigest, q.answerDigest, q.sheet, q.ruleVersion, q.firstRow, q.lastRow, q.nextRow, q.totalRows, q.createdMs])
  }
  verificationGet(q: Readonly<{ tenantId: string, batchId: string, actor: string }>) {
    return this.#db.readBound('verification.get', 'tenant text text', [q.tenantId, q.batchId, q.actor], views.VerificationGetView)
  }
  verificationAdvance(q: Readonly<{ nextRow: number, tenantId: string, batchId: string, revision: number, previousNextRow: number }>) {
    return this.#db.writeBound('verification.advance', 'int tenant text int int', [q.nextRow, q.tenantId, q.batchId, q.revision, q.previousNextRow])
  }
  verificationFact(q: Readonly<{ tenantId: string, batchId: string, dataRow: number, sourceRow: number, revision: number, state: string, reason: string, contentId: string | null, createdMs: number }>) {
    return this.#db.writeBound('verification.fact', 'tenant text int int int text text text? int', [q.tenantId, q.batchId, q.dataRow, q.sourceRow, q.revision, q.state, q.reason, q.contentId, q.createdMs])
  }
  verificationRows(q: Readonly<{ tenantId: string, batchId: string, dataRow: number }>) {
    return this.#db.listBound('verification.rows', 'tenant text int', [q.tenantId, q.batchId, q.dataRow], views.VerificationRowsView)
  }
  verificationCounts(q: Readonly<{ tenantId: string, batchId: string }>) {
    return this.#db.listBound('verification.counts', 'tenant text', [q.tenantId, q.batchId], views.VerificationCountsView)
  }
  governancePolicy(q: Readonly<{ tenantId: string }>) {
    return this.#db.writeBound('governance.policy', 'tenant', [q.tenantId])
  }
  governanceBatch(q: Readonly<{ tenantId: string, batchId: string, scannedMs: number, operator: string }>) {
    return this.#db.writeBound('governance.batch', 'tenant text int text', [q.tenantId, q.batchId, q.scannedMs, q.operator])
  }
  governanceScan(q: Readonly<{ tenantId: string, sentMs: number }>) {
    return this.#db.listBound('governance.scan', 'tenant int', [q.tenantId, q.sentMs], views.GovernanceScanView)
  }
  governanceEvent(q: Readonly<{ tenantId: string, batchId: string, traceId: string, category: string, occurredMs: number }>) {
    return this.#db.writeBound('governance.event', 'tenant text text text int', [q.tenantId, q.batchId, q.traceId, q.category, q.occurredMs])
  }
  governanceGap(q: Readonly<{ tenantId: string, traceId: string, expectedCount: number, observedCount: number }>) {
    return this.#db.writeBound('governance.gap', 'tenant text int int', [q.tenantId, q.traceId, q.expectedCount, q.observedCount])
  }
  governanceCursor(q: Readonly<{ tenantId: string, scannedMs: number, batchId: string }>) {
    return this.#db.writeBound('governance.cursor', 'tenant int text', [q.tenantId, q.scannedMs, q.batchId])
  }
  governanceImpact(q: Readonly<{ tenantId: string, impactId: string, traceId: string, sourceRef: string }>) {
    return this.#db.writeBound('governance.impact', 'tenant text text text', [q.tenantId, q.impactId, q.traceId, q.sourceRef])
  }
  governanceReview(q: Readonly<{ tenantId: string, impactId: string, revision: number, reviewer: string, decision: string, occurredMs: number }>) {
    return this.#db.writeBound('governance.review', 'tenant text int text text int', [q.tenantId, q.impactId, q.revision, q.reviewer, q.decision, q.occurredMs])
  }
  governanceOpen(q: Readonly<{ tenantId: string, incidentId: string, impactId: string, owner: string, updatedMs: number }>) {
    return this.#db.writeBound('governance.open', 'tenant text text text int', [q.tenantId, q.incidentId, q.impactId, q.owner, q.updatedMs])
  }
  governanceFact(q: Readonly<{ tenantId: string, incidentId: string, revision: number, actor: string, decision: string, occurredMs: number }>) {
    return this.#db.writeBound('governance.fact', 'tenant text int text text int', [q.tenantId, q.incidentId, q.revision, q.actor, q.decision, q.occurredMs])
  }
  governanceList(q: Readonly<{ tenantId: string, owner: string, incidentId: string }>) {
    return this.#db.listBound('governance.list', 'tenant text text', [q.tenantId, q.owner, q.incidentId], views.GovernanceListView)
  }
  governanceIncident(q: Readonly<{ tenantId: string, incidentId: string, owner: string }>) {
    return this.#db.readBound('governance.incident', 'tenant text text', [q.tenantId, q.incidentId, q.owner], views.GovernanceIncidentView)
  }
  governanceFacts(q: Readonly<{ tenantId: string, incidentId: string }>) {
    return this.#db.listBound('governance.facts', 'tenant text', [q.tenantId, q.incidentId], views.GovernanceFactsView)
  }
  governanceAdvance(q: Readonly<{ owner: string, state: string, updatedMs: number, tenantId: string, incidentId: string, previousOwner: string, revision: number }>) {
    return this.#db.writeBound('governance.advance', 'text text int tenant text text int', [q.owner, q.state, q.updatedMs, q.tenantId, q.incidentId, q.previousOwner, q.revision])
  }
  governanceExport(q: Readonly<{ tenantId: string, exportId: string, actor: string, incidentId: string, contentId: string, createdMs: number, expiresMs: number }>) {
    return this.#db.writeBound('governance.export', 'tenant text text text text int int', [q.tenantId, q.exportId, q.actor, q.incidentId, q.contentId, q.createdMs, q.expiresMs])
  }
  noticesIntent(q: Readonly<{ tenantId: string, noticeId: string, recipient: string, incidentId: string, incidentRev: number, createdMs: number, expiresMs: number }>) {
    return this.#db.writeBound('notices.intent', 'tenant text text text int int int', [q.tenantId, q.noticeId, q.recipient, q.incidentId, q.incidentRev, q.createdMs, q.expiresMs])
  }
  noticesList(q: Readonly<{ beforeMs: number | null, afterId: string, tenantId: string, recipient: string, expiresMs: number }>) {
    return this.#db.listBound('notices.list', 'int? text tenant text int', [q.beforeMs, q.afterId, q.tenantId, q.recipient, q.expiresMs], views.NoticesListView)
  }
  noticesCurrent(q: Readonly<{ tenantId: string, noticeId: string, recipient: string, expiresMs: number }>) {
    return this.#db.readBound('notices.current', 'tenant text text int', [q.tenantId, q.noticeId, q.recipient, q.expiresMs], views.NoticesCurrentView)
  }
  noticesSeen(q: Readonly<{ tenantId: string, noticeId: string, recipient: string, seenMs: number }>) {
    return this.#db.writeBound('notices.seen', 'tenant text text int', [q.tenantId, q.noticeId, q.recipient, q.seenMs])
  }
  noticesRouteGet(q: Readonly<{ tenantId: string }>) {
    return this.#db.readBound('notices.routeGet', 'tenant', [q.tenantId], views.NoticesRouteGetView)
  }
  noticesRoute(q: Readonly<{ tenantId: string, enabled: number, revision: number }>) {
    return this.#db.writeBound('notices.route', 'tenant int int', [q.tenantId, q.enabled, q.revision])
  }
  noticesConsentGet(q: Readonly<{ tenantId: string, actor: string }>) {
    return this.#db.readBound('notices.consentGet', 'tenant text', [q.tenantId, q.actor], views.NoticesRouteGetView)
  }
  noticesConsent(q: Readonly<{ tenantId: string, actor: string, enabled: number, revision: number }>) {
    return this.#db.writeBound('notices.consent', 'tenant text int int', [q.tenantId, q.actor, q.enabled, q.revision])
  }
  noticesAllowed(q: Readonly<{ tenantId: string, actor: string }>) {
    return this.#db.readBound('notices.allowed', 'tenant text', [q.tenantId, q.actor], views.NoticesAllowedView)
  }
  noticesDelivery(q: Readonly<{ tenantId: string, noticeId: string, deliveryId: string, deliveredMs: number }>) {
    return this.#db.writeBound('notices.delivery', 'tenant text text int', [q.tenantId, q.noticeId, q.deliveryId, q.deliveredMs])
  }
  noticesReceipt(q: Readonly<{ tenantId: string, noticeId: string }>) {
    return this.#db.readBound('notices.receipt', 'tenant text', [q.tenantId, q.noticeId], views.NoticesReceiptView)
  }
  recoveryPolicy(q: Readonly<{ tenantId: string, category: string }>) {
    return this.#db.readBound('recovery.policy', 'tenant text', [q.tenantId, q.category], views.RecoveryPolicyView)
  }
  recoverySet(q: Readonly<{ tenantId: string, category: string, days: number, automatic: number, updatedMs: number, nextCheckMs: number, operator: string, revision: number }>) {
    return this.#db.writeBound('recovery.set', 'tenant text int int int int text int', [q.tenantId, q.category, q.days, q.automatic, q.updatedMs, q.nextCheckMs, q.operator, q.revision])
  }
  recoveryPlans(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('recovery.plans', 'tenant', [q.tenantId], views.RecoveryPlansView)
  }
  recoveryDue(q: Readonly<{ tenantId: string, nextCheckMs: number }>) {
    return this.#db.listBound('recovery.due', 'tenant int', [q.tenantId, q.nextCheckMs], views.RecoveryPolicyView)
  }
  recoveryDelay(q: Readonly<{ nextCheckMs: number, tenantId: string, category: string, revision: number, previousNextCheckMs: number }>) {
    return this.#db.writeBound('recovery.delay', 'int tenant text int int', [q.nextCheckMs, q.tenantId, q.category, q.revision, q.previousNextCheckMs])
  }
  recoveryWork(q: Readonly<{ tenantId: string, workId: string, category: string, actor: string, policyRev: number, digest: string, createdMs: number, expiresMs: number }>) {
    return this.#db.writeBound('recovery.work', 'tenant text text text int text int int', [q.tenantId, q.workId, q.category, q.actor, q.policyRev, q.digest, q.createdMs, q.expiresMs])
  }
  recoveryPlan(q: Readonly<{ tenantId: string, workId: string, actor: string }>) {
    return this.#db.readBound('recovery.plan', 'tenant text text', [q.tenantId, q.workId, q.actor], views.RecoveryPlanView)
  }
  recoveryComplete(q: Readonly<{ completedMs: number | null, removed: number, tenantId: string, workId: string, expiresMs: number }>) {
    return this.#db.writeBound('recovery.complete', 'int? int tenant text int', [q.completedMs, q.removed, q.tenantId, q.workId, q.expiresMs])
  }
  recoveryHold(q: Readonly<{ tenantId: string, holdId: string, scope: string, objectId: string, actor: string, reason: string, createdMs: number }>) {
    return this.#db.writeBound('recovery.hold', 'tenant text text text text text int', [q.tenantId, q.holdId, q.scope, q.objectId, q.actor, q.reason, q.createdMs])
  }
  recoveryRelease(q: Readonly<{ releasedMs: number | null, releasedBy: string | null, tenantId: string, holdId: string, revision: number }>) {
    return this.#db.writeBound('recovery.release', 'int? text? tenant text int', [q.releasedMs, q.releasedBy, q.tenantId, q.holdId, q.revision])
  }
  recoveryHolds(q: Readonly<{ tenantId: string, createdMs: number, holdId: string }>) {
    return this.#db.listBound('recovery.holds', 'tenant int text', [q.tenantId, q.createdMs, q.holdId], views.RecoveryHoldsView)
  }
  recoveryHoldCursor(q: Readonly<{ tenantId: string, createdMs: number, holdId: string }>) {
    return this.#db.readBound('recovery.holdCursor', 'tenant int text', [q.tenantId, q.createdMs, q.holdId], views.RecoveryHoldCursorView)
  }
  recoveryRetained(q: Readonly<{ tenantId: string, scope: string, objectId: string }>) {
    return this.#db.listBound('recovery.retained', 'tenant text text', [q.tenantId, q.scope, q.objectId], views.RecoveryRetainedView)
  }
  recoveryFiles(q: Readonly<{ tenantId: string, createdMs: number }>) {
    return this.#db.listBound('recovery.files', 'tenant int', [q.tenantId, q.createdMs], views.RecoveryFilesView)
  }
  recoveryEvidence(q: Readonly<{ tenantId: string, category: string, cutoff: number }>) {
    return this.#db.listBound('recovery.evidence', 'tenant text int', [q.tenantId, q.category, q.cutoff], views.RecoveryFilesView)
  }
  recoveryEraseUnlinked(q: Readonly<{ tenantId: string, contentId: string, purpose: string, digest: string }>) {
    return this.#db.writeBound('recovery.eraseUnlinked', 'tenant text text text', [q.tenantId, q.contentId, q.purpose, q.digest])
  }
  recoveryUncertain(q: Readonly<{ tenantId: string, nowMs: number }>) {
    return this.#db.readBound('recovery.uncertain', 'tenant int', [q.tenantId, q.nowMs], views.RecoveryUncertainView)
  }
  recoveryUnbind(q: Readonly<{ tenantId: string, fileId: string, contentId: string, digest: string }>) {
    return this.#db.writeBound('recovery.unbind', 'tenant text text text tenant text', [q.tenantId, q.fileId, q.contentId, q.digest, q.tenantId, q.fileId])
  }
  recoveryErase(q: Readonly<{ tenantId: string, contentId: string }>) {
    return this.#db.writeBound('recovery.erase', 'tenant text', [q.tenantId, q.contentId])
  }
  recoveryGc(q: Readonly<{ tenantId: string, objectId: string, category: string, workId: string, objectDigest: string, removedMs: number }>) {
    return this.#db.writeBound('recovery.gc', 'tenant text text text text int', [q.tenantId, q.objectId, q.category, q.workId, q.objectDigest, q.removedMs])
  }
  verificationBatches(q: Readonly<{ tenantId: string, jobId: string, actor: string, attemptId: string }>) {
    return this.#db.listBound('verification.batches', 'tenant text text text', [q.tenantId, q.jobId, q.actor, q.attemptId], views.VerificationBatchesView)
  }
  noticesSettings(q: Readonly<{ actor: string, tenantId: string }>) {
    return this.#db.readBound('notices.settings', 'text tenant', [q.actor, q.tenantId], views.NoticesSettingsView)
  }
  qualityEvaluation(q: Readonly<{ tenantId: string, caseId: string }>) {
    return this.#db.readBound('quality.evaluation', 'tenant text', [q.tenantId, q.caseId], views.QualityEvaluationView)
  }
  qualityPlan(q: Readonly<{ tenantId: string, caseId: string, revision: number, originKey: string, operator: string, sampleRef: string, rule: string, targetJobId: string, targetAttemptId: string, agentId: string, version: number, releaseDigest: string, environmentId: string, environmentRev: number, modelId: string, modelVer: number, grantRev: number, createdMs: number }>) {
    return this.#db.writeBound('quality.plan', 'tenant text int text text text text text text text int text text int text int int int', [q.tenantId, q.caseId, q.revision, q.originKey, q.operator, q.sampleRef, q.rule, q.targetJobId, q.targetAttemptId, q.agentId, q.version, q.releaseDigest, q.environmentId, q.environmentRev, q.modelId, q.modelVer, q.grantRev, q.createdMs])
  }
  qualityRunForVersion(q: Readonly<{ tenantId: string, caseId: string, version: number }>) {
    return this.#db.readBound('quality.runForVersion', 'tenant text int', [q.tenantId, q.caseId, q.version], views.QualityRunForVersionView)
  }
  qualityRuns(q: Readonly<{ tenantId: string, caseId: string }>) {
    return this.#db.listBound('quality.runs', 'tenant text', [q.tenantId, q.caseId], views.QualityRunForVersionView)
  }
  qualityComplete(q: Readonly<{ state: string, finishedMs: number | null, tenantId: string, caseId: string, revision: number }>) {
    return this.#db.writeBound('quality.complete', 'text int? tenant text int', [q.state, q.finishedMs, q.tenantId, q.caseId, q.revision])
  }
  traceSearch(q: Readonly<{ tenantId: string, actor: string, space: string | null, kind: string, value: string, after: string }>) {
    return this.#db.listBound('trace.search', 'tenant text text? text text text', [q.tenantId, q.actor, q.space, q.kind, q.value, q.after], views.TraceSearchView)
  }
  traceSource(q: Readonly<{ tenantId: string, owner: string, traceId: string }>) {
    return this.#db.readBound('trace.source', 'tenant text text', [q.tenantId, q.owner, q.traceId], views.TraceSourceView)
  }
  traceBasis(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.readBound('trace.basis', 'tenant text', [q.tenantId, q.jobId], views.TraceBasisView)
  }
  traceAttempts(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.listBound('trace.attempts', 'tenant text', [q.tenantId, q.jobId], views.TraceAttemptsView)
  }
  traceSteps(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.listBound('trace.steps', 'tenant text', [q.tenantId, q.jobId], views.TraceStepsView)
  }
  traceAlerts(q: Readonly<{ tenantId: string, originRefs: string }>) {
    return this.#db.listBound('trace.alerts', 'tenant text', [q.tenantId, q.originRefs], views.TraceAlertsView)
  }
  traceIncidents(q: Readonly<{ tenantId: string, owner: string, traceIds: string }>) {
    return this.#db.listBound('trace.incidents', 'tenant text text', [q.tenantId, q.owner, q.traceIds], views.TraceIncidentsView)
  }
  traceNotices(q: Readonly<{ tenantId: string, incidentId: string, recipient: string }>) {
    return this.#db.listBound('trace.notices', 'tenant text text', [q.tenantId, q.incidentId, q.recipient], views.TraceNoticesView)
  }
  traceExport(q: Readonly<{ tenantId: string, exportId: string, actor: string, jobId: string, digest: string, createdMs: number }>) {
    return this.#db.writeBound('trace.export', 'tenant text text text text int', [q.tenantId, q.exportId, q.actor, q.jobId, q.digest, q.createdMs])
  }
  tracePending(q: Readonly<{ tenantId: string, actor: string, spaceId: string | null, jobId: string }>) {
    return this.#db.listBound('trace.pending', 'tenant text text? text', [q.tenantId, q.actor, q.spaceId, q.jobId], views.TraceSearchView)
  }
  reminderRoute(q: Readonly<{ tenantId: string }>) {
    return this.#db.readBound('reminder.route', 'tenant', [q.tenantId], views.ReminderRouteView)
  }
  reminderSetRoute(q: Readonly<{ tenantId: string, receiverRef: string, enabled: number, revision: number }>) {
    return this.#db.writeBound('reminder.setRoute', 'tenant text int int', [q.tenantId, q.receiverRef, q.enabled, q.revision])
  }
  reminderConsent(q: Readonly<{ tenantId: string, actor: string }>) {
    return this.#db.readBound('reminder.consent', 'tenant text', [q.tenantId, q.actor], views.ReminderConsentView)
  }
  reminderSetConsent(q: Readonly<{ tenantId: string, actor: string, routeRevision: number, enabled: number, expiresMs: number, revision: number }>) {
    return this.#db.writeBound('reminder.setConsent', 'tenant text int int int int', [q.tenantId, q.actor, q.routeRevision, q.enabled, q.expiresMs, q.revision])
  }
  reminderItem(q: Readonly<{ tenantId: string, noticeId: string, recipient: string }>) {
    return this.#db.readBound('reminder.item', 'tenant text text', [q.tenantId, q.noticeId, q.recipient], views.ReminderItemView)
  }
  reminderPrepare(q: Readonly<{ tenantId: string, noticeId: string, deliveryId: string, recipient: string, receiverRef: string, routeRevision: number, consentRevision: number, createdMs: number }>) {
    return this.#db.writeBound('reminder.prepare', 'tenant text text text text int int int', [q.tenantId, q.noticeId, q.deliveryId, q.recipient, q.receiverRef, q.routeRevision, q.consentRevision, q.createdMs])
  }
  reminderClaim(q: Readonly<{ tenantId: string, noticeId: string }>) {
    return this.#db.writeBound('reminder.claim', 'tenant text', [q.tenantId, q.noticeId])
  }
  reminderObserve(q: Readonly<{ state: string, checkedMs: number | null, deliveredMs: number | null, tenantId: string, noticeId: string, deliveryId: string }>) {
    return this.#db.writeBound('reminder.observe', 'text int? int? tenant text text', [q.state, q.checkedMs, q.deliveredMs, q.tenantId, q.noticeId, q.deliveryId])
  }
  reminderPending(q: Readonly<{ tenantId: string, recipient: string, expiresMs: number }>) {
    return this.#db.listBound('reminder.pending', 'tenant text int', [q.tenantId, q.recipient, q.expiresMs], views.ReminderPendingView)
  }
  traceCharge(q: Readonly<{ tenantId: string, origin: string | null, reference: string | null }>) {
    return this.#db.readBound('trace.charge', 'tenant text? tenant text?', [q.tenantId, q.origin, q.tenantId, q.reference], views.TraceChargeView)
  }
  traceExecutionOwner(q: Readonly<{ tenantId: string, origin: string }>) {
    return this.#db.listBound('trace.executionOwner', 'tenant text', [q.tenantId, q.origin], views.TraceExecutionOwnerView)
  }
  traceToolOwner(q: Readonly<{ tenantId: string, callId: string, jobId: string }>) {
    return this.#db.readBound('trace.toolOwner', 'tenant text text', [q.tenantId, q.callId, q.jobId], views.TraceToolOwnerView)
  }
  traceSentAttempt(q: Readonly<{ tenantId: string, job: string, sent: number }>) {
    return this.#db.listBound('trace.sentAttempt', 'tenant text int', [q.tenantId, q.job, q.sent], views.TraceSentAttemptView)
  }
  traceCitationOwners(q: Readonly<{ tenantId: string, actor: string, spaceId: string, jobIds: string }>) {
    return this.#db.listBound('trace.citationOwners', 'text tenant text text', [q.jobIds, q.tenantId, q.actor, q.spaceId], views.TraceSearchView)
  }
  logRead(q: Readonly<{ tenantId: string, occurredMs: number }>) {
    return this.#db.listBound('log.read', 'tenant int', [q.tenantId, q.occurredMs], views.LogReadView)
  }
  logReadAt(q: Readonly<{ tenantId: string, occurredMs: number }>) {
    return this.#db.listBound('log.readAt', 'tenant int', [q.tenantId, q.occurredMs], views.LogReadView)
  }
  logExport(q: Readonly<{ tenantId: string, traceId: string }>) {
    return this.#db.readBound('log.export', 'tenant text', [q.tenantId, q.traceId], views.LogReadView)
  }
}
