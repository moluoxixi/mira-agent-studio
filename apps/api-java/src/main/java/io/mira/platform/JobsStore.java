// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class JobsStore {
    private final BoundStatements db;
    JobsStore(BoundStatements db) { this.db = db; }
    record ChatCreate(String tenantId, String sessionId, String actor, String spaceId, String channel, String latestJob, long createdMs) {}
    int write(ChatCreate q) {
        return db.writeBound("chat.create", "tenant text text text? text text int", q.tenantId(), q.sessionId(), q.actor(), q.spaceId(), q.channel(), q.latestJob(), q.createdMs());
    }
    record ChatBind(String tenantId, String sessionId, String basisId, long grantRev, String agentId, long version, long identityEpoch, long membershipEpoch, String purpose, String payer, String fields, String environmentId, long environmentRev, String choiceKind, Long choiceRevision, Long pilotExpiresMs) {}
    int write(ChatBind q) {
        return db.writeBound("chat.bind", "tenant text text int text int int int text text text text int text? int? int?", q.tenantId(), q.sessionId(), q.basisId(), q.grantRev(), q.agentId(), q.version(), q.identityEpoch(), q.membershipEpoch(), q.purpose(), q.payer(), q.fields(), q.environmentId(), q.environmentRev(), q.choiceKind(), q.choiceRevision(), q.pilotExpiresMs());
    }
    record ChatGetView(String tenant_id, String session_id, String basis_id, long grant_rev, String agent_id, long version, long identity_epoch, long membership_epoch, String purpose, String payer, String fields, String environment_id, long environment_rev, String choice_kind, Long choice_revision, Long pilot_expires_ms, String actor, String space_id, String channel, long round, String latest_job) implements Projections.Submission {}
    private static ChatGetView decodeChatGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ChatGetView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.integer(6), r.integer(7), r.integer(8), r.text(9), r.text(10), r.text(11), r.text(12), r.integer(13), r.optionalText(14), r.optionalInteger(15), r.optionalInteger(16), r.text(17), r.optionalText(18), r.text(19), r.integer(20), r.text(21));
    }
    record ChatGet(String tenantId, String sessionId) {}
    ChatGetView read(ChatGet q) {
        return db.readBound("chat.get", "tenant text", JobsStore::decodeChatGetView, q.tenantId(), q.sessionId());
    }
    record ChatForJobs(String tenantId, String actor, String spaceId, String sessionIds) {}
    java.util.List<ChatGetView> list(ChatForJobs q) {
        return db.listBound("chat.forJobs", "tenant text text? text", JobsStore::decodeChatGetView, q.tenantId(), q.actor(), q.spaceId(), q.sessionIds());
    }
    record ChatAdvance(String latestJob, String tenantId, String sessionId, long round, String actor) {}
    int write(ChatAdvance q) {
        return db.writeBound("chat.advance", "text tenant text int text", q.latestJob(), q.tenantId(), q.sessionId(), q.round(), q.actor());
    }
    record JobNew(String tenantId, String jobId, String sessionId, String actor, String spaceId, String agentId, long version, String basisId, String attemptId, String state, long createdMs, long updatedMs, long round, String channel, String authorityId, String tool, long dueMs) {}
    int write(JobNew q) {
        return db.writeBound("job.new", "tenant text text text text? text int text text text int int int text text text? int", q.tenantId(), q.jobId(), q.sessionId(), q.actor(), q.spaceId(), q.agentId(), q.version(), q.basisId(), q.attemptId(), q.state(), q.createdMs(), q.updatedMs(), q.round(), q.channel(), q.authorityId(), q.tool(), q.dueMs());
    }
    record JobGetView(String tenant_id, String job_id, String session_id, String actor, String space_id, String agent_id, long version, String basis_id, String attempt_id, String state, long revision, long created_ms, long updated_ms, long round, String channel, String authority_id, String tool, long last_seq, long first_seq, long due_ms) implements Projections.Submission {}
    private static JobGetView decodeJobGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobGetView(r.text(1), r.text(2), r.text(3), r.text(4), r.optionalText(5), r.text(6), r.integer(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.integer(12), r.integer(13), r.integer(14), r.text(15), r.text(16), r.optionalText(17), r.integer(18), r.integer(19), r.integer(20));
    }
    record JobGet(String tenantId, String jobId) {}
    JobGetView read(JobGet q) {
        return db.readBound("job.get", "tenant text", JobsStore::decodeJobGetView, q.tenantId(), q.jobId());
    }
    record JobByExecution(String tenantId, String executionId) {}
    JobGetView read(JobByExecution q) {
        return db.readBound("job.byExecution", "tenant text", JobsStore::decodeJobGetView, q.tenantId(), q.executionId());
    }
    record JobExecutionView(String tenant_id, String job_id, String attempt_id, long attempt_no, String execution_id, String state, long retryable) {}
    private static JobExecutionView decodeJobExecutionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobExecutionView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.text(6), r.integer(7));
    }
    record JobExecution(String tenantId, String jobId, String attemptId) {}
    JobExecutionView read(JobExecution q) {
        return db.readBound("job.execution", "tenant text text", JobsStore::decodeJobExecutionView, q.tenantId(), q.jobId(), q.attemptId());
    }
    record JobAttempt(String tenantId, String jobId, String attemptId, long attemptNo, String executionId, String state) {}
    int write(JobAttempt q) {
        return db.writeBound("job.attempt", "tenant text text int text text", q.tenantId(), q.jobId(), q.attemptId(), q.attemptNo(), q.executionId(), q.state());
    }
    record JobAttemptState(String state, long retryable, String tenantId, String jobId, String attemptId) {}
    int write(JobAttemptState q) {
        return db.writeBound("job.attemptState", "text int tenant text text", q.state(), q.retryable(), q.tenantId(), q.jobId(), q.attemptId());
    }
    record JobAdvance(String state, String attemptId, long updatedMs, String tenantId, String jobId, long revision, String previousState) {}
    int write(JobAdvance q) {
        return db.writeBound("job.advance", "text text int tenant text int text", q.state(), q.attemptId(), q.updatedMs(), q.tenantId(), q.jobId(), q.revision(), q.previousState());
    }
    record JobRecent(String tenantId, String actor, String spaceId) {}
    java.util.List<JobGetView> list(JobRecent q) {
        return db.listBound("job.recent", "tenant text text?", JobsStore::decodeJobGetView, q.tenantId(), q.actor(), q.spaceId());
    }
    record JobSubmit(String tenantId, String actor, String channel, String submissionId, String digest, String jobId, String receiptId) {}
    int write(JobSubmit q) {
        return db.writeBound("job.submit", "tenant text text text text text text", q.tenantId(), q.actor(), q.channel(), q.submissionId(), q.digest(), q.jobId(), q.receiptId());
    }
    record JobOriginalView(String tenant_id, String actor, String channel, String submission_id, String digest, String job_id, String receipt_id) {}
    private static JobOriginalView decodeJobOriginalView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobOriginalView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.text(7));
    }
    record JobOriginal(String tenantId, String actor, String channel, String submissionId) {}
    JobOriginalView read(JobOriginal q) {
        return db.readBound("job.original", "tenant text text text", JobsStore::decodeJobOriginalView, q.tenantId(), q.actor(), q.channel(), q.submissionId());
    }
    record JobInput(String tenantId, String jobId, long ordinal, String contentId, String digest) {}
    int write(JobInput q) {
        return db.writeBound("job.input", "tenant text int text text", q.tenantId(), q.jobId(), q.ordinal(), q.contentId(), q.digest());
    }
    record JobInputsView(String tenant_id, String job_id, long ordinal, String content_id, String digest) {}
    private static JobInputsView decodeJobInputsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobInputsView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5));
    }
    record JobInputs(String tenantId, String jobId) {}
    java.util.List<JobInputsView> list(JobInputs q) {
        return db.listBound("job.inputs", "tenant text", JobsStore::decodeJobInputsView, q.tenantId(), q.jobId());
    }
    record JobStep(String tenantId, String jobId, String stepId, String kind, String state) {}
    int write(JobStep q) {
        return db.writeBound("job.step", "tenant text text text text", q.tenantId(), q.jobId(), q.stepId(), q.kind(), q.state());
    }
    record JobChangeStep(String callId, String operationId, String state, String tenantId, String jobId, String stepId, long revision, String previousCallId) {}
    int write(JobChangeStep q) {
        return db.writeBound("job.changeStep", "text? text? text tenant text text int text?", q.callId(), q.operationId(), q.state(), q.tenantId(), q.jobId(), q.stepId(), q.revision(), q.previousCallId());
    }
    record JobStepInfoView(String tenant_id, String job_id, String step_id, String kind, String call_id, String operation_id, String state, long revision) {}
    private static JobStepInfoView decodeJobStepInfoView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobStepInfoView(r.text(1), r.text(2), r.text(3), r.text(4), r.optionalText(5), r.optionalText(6), r.text(7), r.integer(8));
    }
    record JobStepInfo(String tenantId, String jobId, String stepId) {}
    JobStepInfoView read(JobStepInfo q) {
        return db.readBound("job.stepInfo", "tenant text text", JobsStore::decodeJobStepInfoView, q.tenantId(), q.jobId(), q.stepId());
    }
    record JobWait(String tenantId, String jobId, String stepId, long enteredMs, String reason) {}
    int write(JobWait q) {
        return db.writeBound("job.wait", "tenant text text int text", q.tenantId(), q.jobId(), q.stepId(), q.enteredMs(), q.reason());
    }
    record JobEndWait(Long closedMs, String tenantId, String jobId) {}
    int write(JobEndWait q) {
        return db.writeBound("job.endWait", "int? tenant text", q.closedMs(), q.tenantId(), q.jobId());
    }
    record JobCommand(String tenantId, String jobId, String requestId, String action, String actor, long expectedRevision, long createdMs) {}
    int write(JobCommand q) {
        return db.writeBound("job.command", "tenant text text text text int int", q.tenantId(), q.jobId(), q.requestId(), q.action(), q.actor(), q.expectedRevision(), q.createdMs());
    }
    record JobUpload(String tenantId, String fileId, String actor, String spaceId, long membershipEpoch, String mediaType, long sizeBytes, String digest, String contentId, long createdMs) {}
    int write(JobUpload q) {
        return db.writeBound("job.upload", "tenant text text text? int text int text text int", q.tenantId(), q.fileId(), q.actor(), q.spaceId(), q.membershipEpoch(), q.mediaType(), q.sizeBytes(), q.digest(), q.contentId(), q.createdMs());
    }
    record JobFileView(String tenant_id, String file_id, String actor, String space_id, long membership_epoch, String media_type, long size_bytes, String digest, String content_id, long created_ms) {}
    private static JobFileView decodeJobFileView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobFileView(r.text(1), r.text(2), r.text(3), r.optionalText(4), r.integer(5), r.text(6), r.integer(7), r.text(8), r.text(9), r.integer(10));
    }
    record JobFile(String tenantId, String fileId) {}
    JobFileView read(JobFile q) {
        return db.readBound("job.file", "tenant text", JobsStore::decodeJobFileView, q.tenantId(), q.fileId());
    }
    record JobAttach(String tenantId, String jobId, String fileId, long ordinal, String digest) {}
    int write(JobAttach q) {
        return db.writeBound("job.attach", "tenant text text int text", q.tenantId(), q.jobId(), q.fileId(), q.ordinal(), q.digest());
    }
    record JobFilesView(String tenant_id, String job_id, String file_id, long ordinal, String digest) implements Projections.Attachment {}
    private static JobFilesView decodeJobFilesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobFilesView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5));
    }
    record JobFiles(String tenantId, String jobId) {}
    java.util.List<JobFilesView> list(JobFiles q) {
        return db.listBound("job.files", "tenant text", JobsStore::decodeJobFilesView, q.tenantId(), q.jobId());
    }
    record JobSource(String tenantId, String streamId) {}
    int write(JobSource q) {
        return db.writeBound("job.source", "tenant text", q.tenantId(), q.streamId());
    }
    record JobStream(String tenantId, String streamId, String jobId, long attachedMs) {}
    int write(JobStream q) {
        return db.writeBound("job.stream", "tenant text text int", q.tenantId(), q.streamId(), q.jobId(), q.attachedMs());
    }
    record JobItem(String tenantId, String streamId, long sourceSeq, String kind, long occurredMs) {}
    int write(JobItem q) {
        return db.writeBound("job.item", "tenant text int text int", q.tenantId(), q.streamId(), q.sourceSeq(), q.kind(), q.occurredMs());
    }
    record JobEmit(String tenantId, String jobId, long seq, String attemptId, String type, long occurredMs) {}
    int write(JobEmit q) {
        return db.writeBound("job.emit", "tenant text int text text int", q.tenantId(), q.jobId(), q.seq(), q.attemptId(), q.type(), q.occurredMs());
    }
    record JobSequence(String tenantId, String jobId, long lastSeq) {}
    int write(JobSequence q) {
        return db.writeBound("job.sequence", "tenant text int", q.tenantId(), q.jobId(), q.lastSeq());
    }
    record JobEventsView(long seq, String attemptId, String type, long occurredMs) {}
    private static JobEventsView decodeJobEventsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobEventsView(r.integer(1), r.text(2), r.text(3), r.integer(4));
    }
    record JobEvents(String tenantId, String jobId, long seq) {}
    java.util.List<JobEventsView> list(JobEvents q) {
        return db.listBound("job.events", "tenant text int", JobsStore::decodeJobEventsView, q.tenantId(), q.jobId(), q.seq());
    }
    record JobNode(String tenantId, String attemptId, String executionId, String requestDigest, long sentMs) {}
    int write(JobNode q) {
        return db.writeBound("job.node", "tenant text text text int", q.tenantId(), q.attemptId(), q.executionId(), q.requestDigest(), q.sentMs());
    }
    record JobReceipt(String tenantId, String attemptId, String answerDigest, long receivedMs) {}
    int write(JobReceipt q) {
        return db.writeBound("job.receipt", "tenant text text int", q.tenantId(), q.attemptId(), q.answerDigest(), q.receivedMs());
    }
    record JobSnapshot(String tenantId, String jobId, String attemptId, String contentId, String digest, long utf16Length, long updatedMs, String phase) {}
    int write(JobSnapshot q) {
        return db.writeBound("job.snapshot", "tenant text text text text int int text", q.tenantId(), q.jobId(), q.attemptId(), q.contentId(), q.digest(), q.utf16Length(), q.updatedMs(), q.phase());
    }
    record JobDropPartial(String tenantId, String contentId) {}
    int write(JobDropPartial q) {
        return db.writeBound("job.dropPartial", "tenant text", q.tenantId(), q.contentId());
    }
    record JobRebind(String authorityId, String tenantId, String jobId, String actor, long revision) {}
    int write(JobRebind q) {
        return db.writeBound("job.rebind", "text tenant text text int", q.authorityId(), q.tenantId(), q.jobId(), q.actor(), q.revision());
    }
    record JobAnswerView(String tenant_id, String job_id, String attempt_id, String content_id, String digest, long utf16_length, long updated_ms, String phase) {}
    private static JobAnswerView decodeJobAnswerView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobAnswerView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.integer(6), r.integer(7), r.text(8));
    }
    record JobAnswer(String tenantId, String jobId, String attemptId) {}
    JobAnswerView read(JobAnswer q) {
        return db.readBound("job.answer", "tenant text text", JobsStore::decodeJobAnswerView, q.tenantId(), q.jobId(), q.attemptId());
    }
    record JobBasisImpactView(long sessions, long unfinished_jobs) {}
    private static JobBasisImpactView decodeJobBasisImpactView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobBasisImpactView(r.integer(1), r.integer(2));
    }
    record JobBasisImpact(String tenantId, String basisId) {}
    JobBasisImpactView read(JobBasisImpact q) {
        return db.readBound("job.basisImpact", "tenant text", JobsStore::decodeJobBasisImpactView, q.tenantId(), q.basisId());
    }
    record JobPurchase(String tenantId, String jobId) {}
    JobStepInfoView read(JobPurchase q) {
        return db.readBound("job.purchase", "tenant text", JobsStore::decodeJobStepInfoView, q.tenantId(), q.jobId());
    }
    record JobFileUsesView(String job_id) {}
    private static JobFileUsesView decodeJobFileUsesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobFileUsesView(r.text(1));
    }
    record JobFileUses(String tenantId, String fileId) {}
    java.util.List<JobFileUsesView> list(JobFileUses q) {
        return db.listBound("job.fileUses", "tenant text", JobsStore::decodeJobFileUsesView, q.tenantId(), q.fileId());
    }
    record JobHistory(String tenantId, String sessionId, String actor, String spaceId, long round) {}
    java.util.List<JobGetView> list(JobHistory q) {
        return db.listBound("job.history", "tenant text text text? int", JobsStore::decodeJobGetView, q.tenantId(), q.sessionId(), q.actor(), q.spaceId(), q.round());
    }
    record JobSubjectsView(String ids) {}
    private static JobSubjectsView decodeJobSubjectsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobSubjectsView(r.text(1));
    }
    record JobSubjects(String tenantId, String sessionId, long round, String jobId) {}
    JobSubjectsView read(JobSubjects q) {
        return db.readBound("job.subjects", "tenant text int text", JobsStore::decodeJobSubjectsView, q.tenantId(), q.sessionId(), q.round(), q.jobId());
    }
    record ModelJobImpactView(long jobs, long waiting) {}
    private static ModelJobImpactView decodeModelJobImpactView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelJobImpactView(r.integer(1), r.integer(2));
    }
    record ModelJobImpact(String tenantId, String modelId, long modelVer) {}
    ModelJobImpactView read(ModelJobImpact q) {
        return db.readBound("model.jobImpact", "tenant text int", JobsStore::decodeModelJobImpactView, q.tenantId(), q.modelId(), q.modelVer());
    }
    record JobReadyCallsView(String job_id, String call_id, String tool) {}
    private static JobReadyCallsView decodeJobReadyCallsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobReadyCallsView(r.text(1), r.optionalText(2), r.optionalText(3));
    }
    record JobReadyCalls(String tenantId, String spaceId, String actor, String jobIds) {}
    java.util.List<JobReadyCallsView> list(JobReadyCalls q) {
        return db.listBound("job.readyCalls", "tenant text text text", JobsStore::decodeJobReadyCallsView, q.tenantId(), q.spaceId(), q.actor(), q.jobIds());
    }
    record EnterpriseTodoView(String job_id, String tool, String state) {}
    private static EnterpriseTodoView decodeEnterpriseTodoView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new EnterpriseTodoView(r.text(1), r.optionalText(2), r.text(3));
    }
    record EnterpriseTodo(String tenantId, String spaceId, String actor, long dueMs) {}
    java.util.List<EnterpriseTodoView> list(EnterpriseTodo q) {
        return db.listBound("enterprise.todo", "tenant text text int", JobsStore::decodeEnterpriseTodoView, q.tenantId(), q.spaceId(), q.actor(), q.dueMs());
    }
    record JobRecipientView(String tenant_id, String job_id, long revision, String delivery_id, String recipient, Long identity_epoch, Long membership_epoch, long created_ms) {}
    private static JobRecipientView decodeJobRecipientView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new JobRecipientView(r.text(1), r.text(2), r.integer(3), r.text(4), r.optionalText(5), r.optionalInteger(6), r.optionalInteger(7), r.integer(8));
    }
    record JobRecipient(String tenantId, String jobId) {}
    JobRecipientView read(JobRecipient q) {
        return db.readBound("job.recipient", "tenant text", JobsStore::decodeJobRecipientView, q.tenantId(), q.jobId());
    }
    record JobDeliver(String tenantId, String jobId, long revision, String deliveryId, String recipient, Long identityEpoch, Long membershipEpoch, long createdMs) {}
    int write(JobDeliver q) {
        return db.writeBound("job.deliver", "tenant text int text text? int? int? int", q.tenantId(), q.jobId(), q.revision(), q.deliveryId(), q.recipient(), q.identityEpoch(), q.membershipEpoch(), q.createdMs());
    }
    record JobReceived(String tenantId, String recipient, String spaceId, String deliveryId) {}
    JobRecipientView read(JobReceived q) {
        return db.readBound("job.received", "tenant text text? text", JobsStore::decodeJobRecipientView, q.tenantId(), q.recipient(), q.spaceId(), q.deliveryId());
    }
    record JobInbox(String tenantId, String recipient, String spaceId, String deliveryId) {}
    java.util.List<JobRecipientView> list(JobInbox q) {
        return db.listBound("job.inbox", "tenant text text? text", JobsStore::decodeJobRecipientView, q.tenantId(), q.recipient(), q.spaceId(), q.deliveryId());
    }
}
