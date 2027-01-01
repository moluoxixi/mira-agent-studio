// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  ChatGetView: { tenant_id: 'text', session_id: 'text', basis_id: 'text', grant_rev: 'int', agent_id: 'text', version: 'int', identity_epoch: 'int', membership_epoch: 'int', purpose: 'text', payer: 'text', fields: 'text', environment_id: 'text', environment_rev: 'int', choice_kind: 'text?', choice_revision: 'int?', pilot_expires_ms: 'int?', actor: 'text', space_id: 'text?', channel: 'text', round: 'int', latest_job: 'text' },
  JobGetView: { tenant_id: 'text', job_id: 'text', session_id: 'text', actor: 'text', space_id: 'text?', agent_id: 'text', version: 'int', basis_id: 'text', attempt_id: 'text', state: 'text', revision: 'int', created_ms: 'int', updated_ms: 'int', round: 'int', channel: 'text', authority_id: 'text', tool: 'text?', last_seq: 'int', first_seq: 'int', due_ms: 'int' },
  JobExecutionView: { tenant_id: 'text', job_id: 'text', attempt_id: 'text', attempt_no: 'int', execution_id: 'text', state: 'text', retryable: 'int' },
  JobOriginalView: { tenant_id: 'text', actor: 'text', channel: 'text', submission_id: 'text', digest: 'text', job_id: 'text', receipt_id: 'text' },
  JobInputsView: { tenant_id: 'text', job_id: 'text', ordinal: 'int', content_id: 'text', digest: 'text' },
  JobStepInfoView: { tenant_id: 'text', job_id: 'text', step_id: 'text', kind: 'text', call_id: 'text?', operation_id: 'text?', state: 'text', revision: 'int' },
  JobFileView: { tenant_id: 'text', file_id: 'text', actor: 'text', space_id: 'text?', membership_epoch: 'int', media_type: 'text', size_bytes: 'int', digest: 'text', content_id: 'text', created_ms: 'int' },
  JobFilesView: { tenant_id: 'text', job_id: 'text', file_id: 'text', ordinal: 'int', digest: 'text' },
  JobEventsView: { seq: 'int', attemptId: 'text', type: 'text', occurredMs: 'int' },
  JobAnswerView: { tenant_id: 'text', job_id: 'text', attempt_id: 'text', content_id: 'text', digest: 'text', utf16_length: 'int', updated_ms: 'int', phase: 'text' },
  JobBasisImpactView: { sessions: 'int', unfinished_jobs: 'int' },
  JobFileUsesView: { job_id: 'text' },
  JobSubjectsView: { ids: 'text' },
  ModelJobImpactView: { jobs: 'int', waiting: 'int' },
  JobReadyCallsView: { job_id: 'text', call_id: 'text?', tool: 'text?' },
  EnterpriseTodoView: { job_id: 'text', tool: 'text?', state: 'text' },
  JobRecipientView: { tenant_id: 'text', job_id: 'text', revision: 'int', delivery_id: 'text', recipient: 'text?', identity_epoch: 'int?', membership_epoch: 'int?', created_ms: 'int' },
} as const

export class JobsStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  chatCreate(q: Readonly<{ tenantId: string, sessionId: string, actor: string, spaceId: string | null, channel: string, latestJob: string, createdMs: number }>) {
    return this.#db.writeBound('chat.create', 'tenant text text text? text text int', [q.tenantId, q.sessionId, q.actor, q.spaceId, q.channel, q.latestJob, q.createdMs])
  }
  chatBind(q: Readonly<{ tenantId: string, sessionId: string, basisId: string, grantRev: number, agentId: string, version: number, identityEpoch: number, membershipEpoch: number, purpose: string, payer: string, fields: string, environmentId: string, environmentRev: number, choiceKind: string | null, choiceRevision: number | null, pilotExpiresMs: number | null }>) {
    return this.#db.writeBound('chat.bind', 'tenant text text int text int int int text text text text int text? int? int?', [q.tenantId, q.sessionId, q.basisId, q.grantRev, q.agentId, q.version, q.identityEpoch, q.membershipEpoch, q.purpose, q.payer, q.fields, q.environmentId, q.environmentRev, q.choiceKind, q.choiceRevision, q.pilotExpiresMs])
  }
  chatGet(q: Readonly<{ tenantId: string, sessionId: string }>) {
    return this.#db.readBound('chat.get', 'tenant text', [q.tenantId, q.sessionId], views.ChatGetView)
  }
  chatForJobs(q: Readonly<{ tenantId: string, actor: string, spaceId: string | null, sessionIds: string }>) {
    return this.#db.listBound('chat.forJobs', 'tenant text text? text', [q.tenantId, q.actor, q.spaceId, q.sessionIds], views.ChatGetView)
  }
  chatAdvance(q: Readonly<{ latestJob: string, tenantId: string, sessionId: string, round: number, actor: string }>) {
    return this.#db.writeBound('chat.advance', 'text tenant text int text', [q.latestJob, q.tenantId, q.sessionId, q.round, q.actor])
  }
  jobNew(q: Readonly<{ tenantId: string, jobId: string, sessionId: string, actor: string, spaceId: string | null, agentId: string, version: number, basisId: string, attemptId: string, state: string, createdMs: number, updatedMs: number, round: number, channel: string, authorityId: string, tool: string | null, dueMs: number }>) {
    return this.#db.writeBound('job.new', 'tenant text text text text? text int text text text int int int text text text? int', [q.tenantId, q.jobId, q.sessionId, q.actor, q.spaceId, q.agentId, q.version, q.basisId, q.attemptId, q.state, q.createdMs, q.updatedMs, q.round, q.channel, q.authorityId, q.tool, q.dueMs])
  }
  jobGet(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.readBound('job.get', 'tenant text', [q.tenantId, q.jobId], views.JobGetView)
  }
  jobByExecution(q: Readonly<{ tenantId: string, executionId: string }>) {
    return this.#db.readBound('job.byExecution', 'tenant text', [q.tenantId, q.executionId], views.JobGetView)
  }
  jobExecution(q: Readonly<{ tenantId: string, jobId: string, attemptId: string }>) {
    return this.#db.readBound('job.execution', 'tenant text text', [q.tenantId, q.jobId, q.attemptId], views.JobExecutionView)
  }
  jobAttempt(q: Readonly<{ tenantId: string, jobId: string, attemptId: string, attemptNo: number, executionId: string, state: string }>) {
    return this.#db.writeBound('job.attempt', 'tenant text text int text text', [q.tenantId, q.jobId, q.attemptId, q.attemptNo, q.executionId, q.state])
  }
  jobAttemptState(q: Readonly<{ state: string, retryable: number, tenantId: string, jobId: string, attemptId: string }>) {
    return this.#db.writeBound('job.attemptState', 'text int tenant text text', [q.state, q.retryable, q.tenantId, q.jobId, q.attemptId])
  }
  jobAdvance(q: Readonly<{ state: string, attemptId: string, updatedMs: number, tenantId: string, jobId: string, revision: number, previousState: string }>) {
    return this.#db.writeBound('job.advance', 'text text int tenant text int text', [q.state, q.attemptId, q.updatedMs, q.tenantId, q.jobId, q.revision, q.previousState])
  }
  jobRecent(q: Readonly<{ tenantId: string, actor: string, spaceId: string | null }>) {
    return this.#db.listBound('job.recent', 'tenant text text?', [q.tenantId, q.actor, q.spaceId], views.JobGetView)
  }
  jobSubmit(q: Readonly<{ tenantId: string, actor: string, channel: string, submissionId: string, digest: string, jobId: string, receiptId: string }>) {
    return this.#db.writeBound('job.submit', 'tenant text text text text text text', [q.tenantId, q.actor, q.channel, q.submissionId, q.digest, q.jobId, q.receiptId])
  }
  jobOriginal(q: Readonly<{ tenantId: string, actor: string, channel: string, submissionId: string }>) {
    return this.#db.readBound('job.original', 'tenant text text text', [q.tenantId, q.actor, q.channel, q.submissionId], views.JobOriginalView)
  }
  jobInput(q: Readonly<{ tenantId: string, jobId: string, ordinal: number, contentId: string, digest: string }>) {
    return this.#db.writeBound('job.input', 'tenant text int text text', [q.tenantId, q.jobId, q.ordinal, q.contentId, q.digest])
  }
  jobInputs(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.listBound('job.inputs', 'tenant text', [q.tenantId, q.jobId], views.JobInputsView)
  }
  jobStep(q: Readonly<{ tenantId: string, jobId: string, stepId: string, kind: string, state: string }>) {
    return this.#db.writeBound('job.step', 'tenant text text text text', [q.tenantId, q.jobId, q.stepId, q.kind, q.state])
  }
  jobChangeStep(q: Readonly<{ callId: string | null, operationId: string | null, state: string, tenantId: string, jobId: string, stepId: string, revision: number, previousCallId: string | null }>) {
    return this.#db.writeBound('job.changeStep', 'text? text? text tenant text text int text?', [q.callId, q.operationId, q.state, q.tenantId, q.jobId, q.stepId, q.revision, q.previousCallId])
  }
  jobStepInfo(q: Readonly<{ tenantId: string, jobId: string, stepId: string }>) {
    return this.#db.readBound('job.stepInfo', 'tenant text text', [q.tenantId, q.jobId, q.stepId], views.JobStepInfoView)
  }
  jobWait(q: Readonly<{ tenantId: string, jobId: string, stepId: string, enteredMs: number, reason: string }>) {
    return this.#db.writeBound('job.wait', 'tenant text text int text', [q.tenantId, q.jobId, q.stepId, q.enteredMs, q.reason])
  }
  jobEndWait(q: Readonly<{ closedMs: number | null, tenantId: string, jobId: string }>) {
    return this.#db.writeBound('job.endWait', 'int? tenant text', [q.closedMs, q.tenantId, q.jobId])
  }
  jobCommand(q: Readonly<{ tenantId: string, jobId: string, requestId: string, action: string, actor: string, expectedRevision: number, createdMs: number }>) {
    return this.#db.writeBound('job.command', 'tenant text text text text int int', [q.tenantId, q.jobId, q.requestId, q.action, q.actor, q.expectedRevision, q.createdMs])
  }
  jobUpload(q: Readonly<{ tenantId: string, fileId: string, actor: string, spaceId: string | null, membershipEpoch: number, mediaType: string, sizeBytes: number, digest: string, contentId: string, createdMs: number }>) {
    return this.#db.writeBound('job.upload', 'tenant text text text? int text int text text int', [q.tenantId, q.fileId, q.actor, q.spaceId, q.membershipEpoch, q.mediaType, q.sizeBytes, q.digest, q.contentId, q.createdMs])
  }
  jobFile(q: Readonly<{ tenantId: string, fileId: string }>) {
    return this.#db.readBound('job.file', 'tenant text', [q.tenantId, q.fileId], views.JobFileView)
  }
  jobAttach(q: Readonly<{ tenantId: string, jobId: string, fileId: string, ordinal: number, digest: string }>) {
    return this.#db.writeBound('job.attach', 'tenant text text int text', [q.tenantId, q.jobId, q.fileId, q.ordinal, q.digest])
  }
  jobFiles(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.listBound('job.files', 'tenant text', [q.tenantId, q.jobId], views.JobFilesView)
  }
  jobSource(q: Readonly<{ tenantId: string, streamId: string }>) {
    return this.#db.writeBound('job.source', 'tenant text', [q.tenantId, q.streamId])
  }
  jobStream(q: Readonly<{ tenantId: string, streamId: string, jobId: string, attachedMs: number }>) {
    return this.#db.writeBound('job.stream', 'tenant text text int', [q.tenantId, q.streamId, q.jobId, q.attachedMs])
  }
  jobItem(q: Readonly<{ tenantId: string, streamId: string, sourceSeq: number, kind: string, occurredMs: number }>) {
    return this.#db.writeBound('job.item', 'tenant text int text int', [q.tenantId, q.streamId, q.sourceSeq, q.kind, q.occurredMs])
  }
  jobEmit(q: Readonly<{ tenantId: string, jobId: string, seq: number, attemptId: string, type: string, occurredMs: number }>) {
    return this.#db.writeBound('job.emit', 'tenant text int text text int', [q.tenantId, q.jobId, q.seq, q.attemptId, q.type, q.occurredMs])
  }
  jobSequence(q: Readonly<{ tenantId: string, jobId: string, lastSeq: number }>) {
    return this.#db.writeBound('job.sequence', 'tenant text int', [q.tenantId, q.jobId, q.lastSeq])
  }
  jobEvents(q: Readonly<{ tenantId: string, jobId: string, seq: number }>) {
    return this.#db.listBound('job.events', 'tenant text int', [q.tenantId, q.jobId, q.seq], views.JobEventsView)
  }
  jobNode(q: Readonly<{ tenantId: string, attemptId: string, executionId: string, requestDigest: string, sentMs: number }>) {
    return this.#db.writeBound('job.node', 'tenant text text text int', [q.tenantId, q.attemptId, q.executionId, q.requestDigest, q.sentMs])
  }
  jobReceipt(q: Readonly<{ tenantId: string, attemptId: string, answerDigest: string, receivedMs: number }>) {
    return this.#db.writeBound('job.receipt', 'tenant text text int', [q.tenantId, q.attemptId, q.answerDigest, q.receivedMs])
  }
  jobSnapshot(q: Readonly<{ tenantId: string, jobId: string, attemptId: string, contentId: string, digest: string, utf16Length: number, updatedMs: number, phase: string }>) {
    return this.#db.writeBound('job.snapshot', 'tenant text text text text int int text', [q.tenantId, q.jobId, q.attemptId, q.contentId, q.digest, q.utf16Length, q.updatedMs, q.phase])
  }
  jobDropPartial(q: Readonly<{ tenantId: string, contentId: string }>) {
    return this.#db.writeBound('job.dropPartial', 'tenant text', [q.tenantId, q.contentId])
  }
  jobRebind(q: Readonly<{ authorityId: string, tenantId: string, jobId: string, actor: string, revision: number }>) {
    return this.#db.writeBound('job.rebind', 'text tenant text text int', [q.authorityId, q.tenantId, q.jobId, q.actor, q.revision])
  }
  jobAnswer(q: Readonly<{ tenantId: string, jobId: string, attemptId: string }>) {
    return this.#db.readBound('job.answer', 'tenant text text', [q.tenantId, q.jobId, q.attemptId], views.JobAnswerView)
  }
  jobBasisImpact(q: Readonly<{ tenantId: string, basisId: string }>) {
    return this.#db.readBound('job.basisImpact', 'tenant text', [q.tenantId, q.basisId], views.JobBasisImpactView)
  }
  jobPurchase(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.readBound('job.purchase', 'tenant text', [q.tenantId, q.jobId], views.JobStepInfoView)
  }
  jobFileUses(q: Readonly<{ tenantId: string, fileId: string }>) {
    return this.#db.listBound('job.fileUses', 'tenant text', [q.tenantId, q.fileId], views.JobFileUsesView)
  }
  jobHistory(q: Readonly<{ tenantId: string, sessionId: string, actor: string, spaceId: string | null, round: number }>) {
    return this.#db.listBound('job.history', 'tenant text text text? int', [q.tenantId, q.sessionId, q.actor, q.spaceId, q.round], views.JobGetView)
  }
  jobSubjects(q: Readonly<{ tenantId: string, sessionId: string, round: number, jobId: string }>) {
    return this.#db.readBound('job.subjects', 'tenant text int text', [q.tenantId, q.sessionId, q.round, q.jobId], views.JobSubjectsView)
  }
  modelJobImpact(q: Readonly<{ tenantId: string, modelId: string, modelVer: number }>) {
    return this.#db.readBound('model.jobImpact', 'tenant text int', [q.tenantId, q.modelId, q.modelVer], views.ModelJobImpactView)
  }
  jobReadyCalls(q: Readonly<{ tenantId: string, spaceId: string, actor: string, jobIds: string }>) {
    return this.#db.listBound('job.readyCalls', 'tenant text text text', [q.tenantId, q.spaceId, q.actor, q.jobIds], views.JobReadyCallsView)
  }
  enterpriseTodo(q: Readonly<{ tenantId: string, spaceId: string, actor: string, dueMs: number }>) {
    return this.#db.listBound('enterprise.todo', 'tenant text text int', [q.tenantId, q.spaceId, q.actor, q.dueMs], views.EnterpriseTodoView)
  }
  jobRecipient(q: Readonly<{ tenantId: string, jobId: string }>) {
    return this.#db.readBound('job.recipient', 'tenant text', [q.tenantId, q.jobId], views.JobRecipientView)
  }
  jobDeliver(q: Readonly<{ tenantId: string, jobId: string, revision: number, deliveryId: string, recipient: string | null, identityEpoch: number | null, membershipEpoch: number | null, createdMs: number }>) {
    return this.#db.writeBound('job.deliver', 'tenant text int text text? int? int? int', [q.tenantId, q.jobId, q.revision, q.deliveryId, q.recipient, q.identityEpoch, q.membershipEpoch, q.createdMs])
  }
  jobReceived(q: Readonly<{ tenantId: string, recipient: string, spaceId: string | null, deliveryId: string }>) {
    return this.#db.readBound('job.received', 'tenant text text? text', [q.tenantId, q.recipient, q.spaceId, q.deliveryId], views.JobRecipientView)
  }
  jobInbox(q: Readonly<{ tenantId: string, recipient: string, spaceId: string | null, deliveryId: string }>) {
    return this.#db.listBound('job.inbox', 'tenant text text? text', [q.tenantId, q.recipient, q.spaceId, q.deliveryId], views.JobRecipientView)
  }
}
