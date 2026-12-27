// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class RuntimeStore {
    private final BoundStatements db;
    RuntimeStore(BoundStatements db) { this.db = db; }
    record RuntimeTemplate(String tenantId, String templateId, String provider, String engine) {}
    int write(RuntimeTemplate q) {
        return db.writeBound("runtime.template", "tenant text text text", q.tenantId(), q.templateId(), q.provider(), q.engine());
    }
    record RuntimeConfigure(String tenantId, String spaceId, String suiteId, long revision, String scopeHash, long timeoutSeconds, long reserveSeconds, long idleSeconds) {}
    int write(RuntimeConfigure q) {
        return db.writeBound("runtime.configure", "tenant text text int text int int int", q.tenantId(), q.spaceId(), q.suiteId(), q.revision(), q.scopeHash(), q.timeoutSeconds(), q.reserveSeconds(), q.idleSeconds());
    }
    record RuntimeProof(String tenantId, String spaceId, String suiteId, long revision, String evidence, String proofHash, long expiresMs, long checkNo) {}
    int write(RuntimeProof q) {
        return db.writeBound("runtime.proof", "tenant text text int text text int int", q.tenantId(), q.spaceId(), q.suiteId(), q.revision(), q.evidence(), q.proofHash(), q.expiresMs(), q.checkNo());
    }
    record RuntimeDecide(String tenantId, String spaceId, String suiteId, long revision, long sequence, String action, String actorId, long atMs, long checkNo) {}
    int write(RuntimeDecide q) {
        return db.writeBound("runtime.decide", "tenant text text int int text text int int", q.tenantId(), q.spaceId(), q.suiteId(), q.revision(), q.sequence(), q.action(), q.actorId(), q.atMs(), q.checkNo());
    }
    record RuntimeAllow(String tenantId, String spaceId, String suiteId, long revision, long sequence) {}
    int write(RuntimeAllow q) {
        return db.writeBound("runtime.allow", "tenant text text int int", q.tenantId(), q.spaceId(), q.suiteId(), q.revision(), q.sequence());
    }
    record RuntimeDisallow(String tenantId, String spaceId, String suiteId, long revision) {}
    int write(RuntimeDisallow q) {
        return db.writeBound("runtime.disallow", "tenant text text int", q.tenantId(), q.spaceId(), q.suiteId(), q.revision());
    }
    record RuntimeLatestView(String tenant_id, String space_id, String suite_id, long revision, String scope_hash, long timeout_seconds, long reserve_seconds, long idle_seconds, String provider, String engine, String evidence, String proof_hash, long expires_ms, long check_no, String action, Long released_check, long sequence, Long allowed_sequence) implements Projections.Suite {}
    private static RuntimeLatestView decodeRuntimeLatestView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeLatestView(r.text(1), r.text(2), r.text(3), r.integer(4), r.text(5), r.integer(6), r.integer(7), r.integer(8), r.text(9), r.text(10), r.text(11), r.text(12), r.integer(13), r.integer(14), r.optionalText(15), r.optionalInteger(16), r.integer(17), r.optionalInteger(18));
    }
    record RuntimeLatest(String tenantId, String spaceId, String suiteId) {}
    RuntimeLatestView read(RuntimeLatest q) {
        return db.readBound("runtime.latest", "tenant text text", RuntimeStore::decodeRuntimeLatestView, q.tenantId(), q.spaceId(), q.suiteId());
    }
    record RuntimeSuite(String tenantId, String spaceId, String suiteId, long revision) {}
    RuntimeLatestView read(RuntimeSuite q) {
        return db.readBound("runtime.suite", "tenant text text int", RuntimeStore::decodeRuntimeLatestView, q.tenantId(), q.spaceId(), q.suiteId(), q.revision());
    }
    record RuntimeBind(String tenantId, String spaceId, String environmentId, String suiteId, long revision, long releaseSequence) {}
    int write(RuntimeBind q) {
        return db.writeBound("runtime.bind", "tenant text text text int int", q.tenantId(), q.spaceId(), q.environmentId(), q.suiteId(), q.revision(), q.releaseSequence());
    }
    record RuntimeGrant(String tenantId, String spaceId, String environmentId, String authorId, long grantedMs) {}
    int write(RuntimeGrant q) {
        return db.writeBound("runtime.grant", "tenant text text text int", q.tenantId(), q.spaceId(), q.environmentId(), q.authorId(), q.grantedMs());
    }
    record RuntimeDefault(String tenantId, String spaceId, String environmentId) {}
    int write(RuntimeDefault q) {
        return db.writeBound("runtime.default", "tenant text text", q.tenantId(), q.spaceId(), q.environmentId());
    }
    record RuntimeBindingsView(String environmentId, String suiteId, String tenant_id, String space_id, String suite_id, long revision, String scope_hash, long timeout_seconds, long reserve_seconds, long idle_seconds, String provider, String engine, String evidence, String proof_hash, long expires_ms, long check_no, String action, Long released_check, long sequence, Long allowed_sequence) implements Projections.Suite {}
    private static RuntimeBindingsView decodeRuntimeBindingsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeBindingsView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.integer(6), r.text(7), r.integer(8), r.integer(9), r.integer(10), r.text(11), r.text(12), r.text(13), r.text(14), r.integer(15), r.integer(16), r.optionalText(17), r.optionalInteger(18), r.integer(19), r.optionalInteger(20));
    }
    record RuntimeBindings(String tenantId, String spaceId, Long expiresMs) {}
    java.util.List<RuntimeBindingsView> list(RuntimeBindings q) {
        return db.listBound("runtime.bindings", "tenant text int?", RuntimeStore::decodeRuntimeBindingsView, q.tenantId(), q.spaceId(), q.expiresMs());
    }
    record RuntimeEnvironment(String tenantId, String spaceId, String environmentId) {}
    RuntimeLatestView read(RuntimeEnvironment q) {
        return db.readBound("runtime.environment", "tenant text text", RuntimeStore::decodeRuntimeLatestView, q.tenantId(), q.spaceId(), q.environmentId());
    }
    record RuntimeWorkspaceView(long created_order, String tenant_id, String space_id, String workspace_id, String owner_id, String session_id, String suite_id, long revision, long synthetic, String scope_hash, long writer_epoch, long check_no, long head_version, String checkpoint_state) {}
    private static RuntimeWorkspaceView decodeRuntimeWorkspaceView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeWorkspaceView(r.integer(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.text(7), r.integer(8), r.integer(9), r.text(10), r.integer(11), r.integer(12), r.integer(13), r.text(14));
    }
    record RuntimeWorkspace(String tenantId, String spaceId, String ownerId, String sessionId, long synthetic) {}
    RuntimeWorkspaceView read(RuntimeWorkspace q) {
        return db.readBound("runtime.workspace", "tenant text text text int", RuntimeStore::decodeRuntimeWorkspaceView, q.tenantId(), q.spaceId(), q.ownerId(), q.sessionId(), q.synthetic());
    }
    record RuntimeNewWorkspace(String tenantId, String spaceId, String workspaceId, String ownerId, String sessionId, String suiteId, long revision, long synthetic, String scopeHash, long checkNo) {}
    int write(RuntimeNewWorkspace q) {
        return db.writeBound("runtime.newWorkspace", "tenant text text text text text int int text int", q.tenantId(), q.spaceId(), q.workspaceId(), q.ownerId(), q.sessionId(), q.suiteId(), q.revision(), q.synthetic(), q.scopeHash(), q.checkNo());
    }
    record RuntimeJobView(String tenant_id, String space_id, String job_id, String workspace_id, long identity_epoch, long membership_epoch, String environment_id, String consumer_space, String state, long created_ms, long not_before_ms) {}
    private static RuntimeJobView decodeRuntimeJobView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeJobView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.optionalText(7), r.optionalText(8), r.text(9), r.integer(10), r.integer(11));
    }
    record RuntimeJob(String tenantId, String spaceId, String jobId) {}
    RuntimeJobView read(RuntimeJob q) {
        return db.readBound("runtime.job", "tenant text text", RuntimeStore::decodeRuntimeJobView, q.tenantId(), q.spaceId(), q.jobId());
    }
    record RuntimeEnqueue(String tenantId, String spaceId, String jobId, String workspaceId, long identityEpoch, long membershipEpoch, String environmentId, String consumerSpace, long createdMs, long notBeforeMs) {}
    int write(RuntimeEnqueue q) {
        return db.writeBound("runtime.enqueue", "tenant text text text int int text? text? int int", q.tenantId(), q.spaceId(), q.jobId(), q.workspaceId(), q.identityEpoch(), q.membershipEpoch(), q.environmentId(), q.consumerSpace(), q.createdMs(), q.notBeforeMs());
    }
    record RuntimeResourcesView(String resourceKey, String allocationId, String state, long ownerEpoch, long expiresAt, long holdUntil, long revision) {}
    private static RuntimeResourcesView decodeRuntimeResourcesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeResourcesView(r.text(1), r.text(2), r.text(3), r.integer(4), r.integer(5), r.integer(6), r.integer(7));
    }
    record RuntimeResources(String tenantId, String spaceId) {}
    java.util.List<RuntimeResourcesView> list(RuntimeResources q) {
        return db.listBound("runtime.resources", "tenant text", RuntimeStore::decodeRuntimeResourcesView, q.tenantId(), q.spaceId());
    }
    record RuntimeDisksView(String workspaceId, String suiteId, long revision, long writerEpoch, long headVersion, String checkpointState) {}
    private static RuntimeDisksView decodeRuntimeDisksView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeDisksView(r.text(1), r.text(2), r.integer(3), r.integer(4), r.integer(5), r.text(6));
    }
    record RuntimeDisks(String tenantId, String spaceId) {}
    java.util.List<RuntimeDisksView> list(RuntimeDisks q) {
        return db.listBound("runtime.disks", "tenant text", RuntimeStore::decodeRuntimeDisksView, q.tenantId(), q.spaceId());
    }
    record RuntimeSelectView(String tenant_id, String space_id, String job_id, String workspace_id, long identity_epoch, long membership_epoch, String environment_id, String consumer_space, long created_ms, long not_before_ms, String job_state, String owner_id, String session_id, String suite_id, long revision, long synthetic, String scope_hash, long writer_epoch, long check_no, long active_check, long probe, String exclude_node, String provider, String engine, long timeout_seconds, long reserve_seconds, long idle_seconds, long proof_expires, long version, String copy_id, String thread_id, Long native_offset, String digest, Long size_bytes) implements Projections.Execution {}
    private static RuntimeSelectView decodeRuntimeSelectView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeSelectView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.optionalText(7), r.optionalText(8), r.integer(9), r.integer(10), r.text(11), r.text(12), r.text(13), r.text(14), r.integer(15), r.integer(16), r.text(17), r.integer(18), r.integer(19), r.integer(20), r.integer(21), r.optionalText(22), r.text(23), r.text(24), r.integer(25), r.integer(26), r.integer(27), r.integer(28), r.integer(29), r.optionalText(30), r.optionalText(31), r.optionalInteger(32), r.optionalText(33), r.optionalInteger(34));
    }
    record RuntimeSelect(String tenantId, String spaceId, Long notBeforeMs, String jobId, String provider, String excludeNode) {}
    java.util.List<RuntimeSelectView> list(RuntimeSelect q) {
        return db.listBound("runtime.select", "tenant text int? text? text? text? text? text", RuntimeStore::decodeRuntimeSelectView, q.tenantId(), q.spaceId(), q.notBeforeMs(), q.jobId(), q.jobId(), q.provider(), q.provider(), q.excludeNode());
    }
    record RuntimeNode(String tenantId, String spaceId, String nodeId, long seenMs) {}
    int write(RuntimeNode q) {
        return db.writeBound("runtime.node", "tenant text text int", q.tenantId(), q.spaceId(), q.nodeId(), q.seenMs());
    }
    record RuntimeResourceView(String tenant_id, String space_id, String resource_key, String workspace_id, String allocation_id, String provider_receipt, String owner_kind, long owner_epoch, String holder_id, long expires_ms, long hold_until_ms, long rev, String pool_id) {}
    private static RuntimeResourceView decodeRuntimeResourceView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeResourceView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.optionalText(6), r.text(7), r.integer(8), r.text(9), r.integer(10), r.integer(11), r.integer(12), r.optionalText(13));
    }
    record RuntimeResource(String tenantId, String spaceId, String workspaceId) {}
    RuntimeResourceView read(RuntimeResource q) {
        return db.readBound("runtime.resource", "tenant text text", RuntimeStore::decodeRuntimeResourceView, q.tenantId(), q.spaceId(), q.workspaceId());
    }
    record RuntimeOccupiedView(long n) {}
    private static RuntimeOccupiedView decodeRuntimeOccupiedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeOccupiedView(r.integer(1));
    }
    record RuntimeOccupied(String tenantId) {}
    RuntimeOccupiedView read(RuntimeOccupied q) {
        return db.readBound("runtime.occupied", "tenant", RuntimeStore::decodeRuntimeOccupiedView, q.tenantId());
    }
    record RuntimeAllocate(String tenantId, String spaceId, String resourceKey, String workspaceId, String allocationId, String holderId, long expiresMs) {}
    int write(RuntimeAllocate q) {
        return db.writeBound("runtime.allocate", "tenant text text text text text int", q.tenantId(), q.spaceId(), q.resourceKey(), q.workspaceId(), q.allocationId(), q.holderId(), q.expiresMs());
    }
    record RuntimeCapacity(String tenantId, String spaceId, String resourceKey, long heldMs) {}
    int write(RuntimeCapacity q) {
        return db.writeBound("runtime.capacity", "tenant text text int", q.tenantId(), q.spaceId(), q.resourceKey(), q.heldMs());
    }
    record RuntimeClaim(String tenantId, String spaceId, String jobId, long notBeforeMs) {}
    int write(RuntimeClaim q) {
        return db.writeBound("runtime.claim", "tenant text text int", q.tenantId(), q.spaceId(), q.jobId(), q.notBeforeMs());
    }
    record RuntimeRun(String tenantId, String spaceId, String runId, String jobId, String nodeId, String state, long startedMs, long deadlineMs) {}
    int write(RuntimeRun q) {
        return db.writeBound("runtime.run", "tenant text text text text text int int", q.tenantId(), q.spaceId(), q.runId(), q.jobId(), q.nodeId(), q.state(), q.startedMs(), q.deadlineMs());
    }
    record RuntimeLease(String tenantId, String spaceId, String runId, String leaseId, String holder, long expiresMs) {}
    int write(RuntimeLease q) {
        return db.writeBound("runtime.lease", "tenant text text text text int", q.tenantId(), q.spaceId(), q.runId(), q.leaseId(), q.holder(), q.expiresMs());
    }
    record RuntimeInstance(String tenantId, String spaceId, String instanceId, String runId, String resourceKey, long acquiredEpoch) {}
    int write(RuntimeInstance q) {
        return db.writeBound("runtime.instance", "tenant text text text text int", q.tenantId(), q.spaceId(), q.instanceId(), q.runId(), q.resourceKey(), q.acquiredEpoch());
    }
    record RuntimeInstanceLease(String tenantId, String spaceId, String instanceId, String leaseId, String holder, long expiresMs) {}
    int write(RuntimeInstanceLease q) {
        return db.writeBound("runtime.instanceLease", "tenant text text text text int", q.tenantId(), q.spaceId(), q.instanceId(), q.leaseId(), q.holder(), q.expiresMs());
    }
    record RuntimeMountPlan(String tenantId, String spaceId, String runId, String mountId, String candidateId, long baseVersion) {}
    int write(RuntimeMountPlan q) {
        return db.writeBound("runtime.mountPlan", "tenant text text text text int", q.tenantId(), q.spaceId(), q.runId(), q.mountId(), q.candidateId(), q.baseVersion());
    }
    record RuntimeNextWriter(String tenantId, String spaceId, String workspaceId, long writerEpoch) {}
    int write(RuntimeNextWriter q) {
        return db.writeBound("runtime.nextWriter", "tenant text text int", q.tenantId(), q.spaceId(), q.workspaceId(), q.writerEpoch());
    }
    record RuntimeWriter(String tenantId, String spaceId, String workspaceId, long writerEpoch, String runId) {}
    int write(RuntimeWriter q) {
        return db.writeBound("runtime.writer", "tenant text text int text", q.tenantId(), q.spaceId(), q.workspaceId(), q.writerEpoch(), q.runId());
    }
    record RuntimeActiveView(String tenant_id, String space_id, String job_id, String workspace_id, long identity_epoch, long membership_epoch, String environment_id, String consumer_space, long created_ms, long not_before_ms, String job_state, String owner_id, String session_id, String suite_id, long revision, long synthetic, String scope_hash, long writer_epoch, long check_no, long active_check, long probe, String exclude_node, String provider, String engine, long timeout_seconds, long reserve_seconds, long idle_seconds, long proof_expires, long version, String copy_id, String thread_id, Long native_offset, String digest, Long size_bytes, String run_id, String node_id, String state, long deadline_ms, String instance_id, String resource_key, long acquired_epoch, Long ended_ms, long job_epoch, String job_lease, long job_until, Long job_end, long instance_epoch, String instance_lease, long instance_until, Long instance_end, String allocation_id, String provider_receipt, String owner_kind, long owner_epoch, String holder_id, long expires_ms, long hold_until_ms, long rev, String mount_id, String candidate_id, long base_version, long issued_writer, Long writer_end, String finish_kind) implements Projections.Execution, Projections.Resource {}
    private static RuntimeActiveView decodeRuntimeActiveView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeActiveView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.optionalText(7), r.optionalText(8), r.integer(9), r.integer(10), r.text(11), r.text(12), r.text(13), r.text(14), r.integer(15), r.integer(16), r.text(17), r.integer(18), r.integer(19), r.integer(20), r.integer(21), r.optionalText(22), r.text(23), r.text(24), r.integer(25), r.integer(26), r.integer(27), r.integer(28), r.integer(29), r.optionalText(30), r.optionalText(31), r.optionalInteger(32), r.optionalText(33), r.optionalInteger(34), r.text(35), r.text(36), r.text(37), r.integer(38), r.text(39), r.text(40), r.integer(41), r.optionalInteger(42), r.integer(43), r.text(44), r.integer(45), r.optionalInteger(46), r.integer(47), r.text(48), r.integer(49), r.optionalInteger(50), r.text(51), r.optionalText(52), r.text(53), r.integer(54), r.text(55), r.integer(56), r.integer(57), r.integer(58), r.text(59), r.text(60), r.integer(61), r.integer(62), r.optionalInteger(63), r.optionalText(64));
    }
    record RuntimeActive(String tenantId, String spaceId, String runId) {}
    RuntimeActiveView read(RuntimeActive q) {
        return db.readBound("runtime.active", "tenant text text", RuntimeStore::decodeRuntimeActiveView, q.tenantId(), q.spaceId(), q.runId());
    }
    record RuntimeState(String state, String tenantId, String spaceId, String runId, String previousState) {}
    int write(RuntimeState q) {
        return db.writeBound("runtime.state", "text tenant text text text", q.state(), q.tenantId(), q.spaceId(), q.runId(), q.previousState());
    }
    record RuntimeRenewJob(long expiresMs, String tenantId, String spaceId, String runId, String leaseId, long jobEpoch, String holder, long previousExpiresMs) {}
    int write(RuntimeRenewJob q) {
        return db.writeBound("runtime.renewJob", "int tenant text text text int text int", q.expiresMs(), q.tenantId(), q.spaceId(), q.runId(), q.leaseId(), q.jobEpoch(), q.holder(), q.previousExpiresMs());
    }
    record RuntimeRenewInstance(long expiresMs, String tenantId, String spaceId, String instanceId, String leaseId, long instanceEpoch, String holder, long previousExpiresMs) {}
    int write(RuntimeRenewInstance q) {
        return db.writeBound("runtime.renewInstance", "int tenant text text text int text int", q.expiresMs(), q.tenantId(), q.spaceId(), q.instanceId(), q.leaseId(), q.instanceEpoch(), q.holder(), q.previousExpiresMs());
    }
    record RuntimeObserve(String tenantId, String spaceId, String resourceKey, long ownerEpoch, String requestId, String kind, String proofHash, long observedMs) {}
    int write(RuntimeObserve q) {
        return db.writeBound("runtime.observe", "tenant text text int text text text int", q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.requestId(), q.kind(), q.proofHash(), q.observedMs());
    }
    record RuntimeFindReceiptView(long occupied) {}
    private static RuntimeFindReceiptView decodeRuntimeFindReceiptView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeFindReceiptView(r.integer(1));
    }
    record RuntimeFindReceipt(String providerReceipt) {}
    RuntimeFindReceiptView read(RuntimeFindReceipt q) {
        return db.readBound("runtime.findReceipt", "text", RuntimeStore::decodeRuntimeFindReceiptView, q.providerReceipt());
    }
    record RuntimeRecord(String ownerKind, String providerReceipt, String tenantId, String spaceId, String resourceKey, long ownerEpoch, String holderId, long rev) {}
    int write(RuntimeRecord q) {
        return db.writeBound("runtime.record", "text text? tenant text text int text int", q.ownerKind(), q.providerReceipt(), q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.holderId(), q.rev());
    }
    record RuntimeFinish(String tenantId, String spaceId, String runId, String kind, long createdMs) {}
    int write(RuntimeFinish q) {
        return db.writeBound("runtime.finish", "tenant text text text int", q.tenantId(), q.spaceId(), q.runId(), q.kind(), q.createdMs());
    }
    record RuntimeRetire(String tenantId, String spaceId, String resourceKey, long ownerEpoch, long rev) {}
    int write(RuntimeRetire q) {
        return db.writeBound("runtime.retire", "tenant text text int int", q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.rev());
    }
    record RuntimeReleaseIntent(String tenantId, String spaceId, String resourceKey, long ownerEpoch, String requestId, String holder, long createdMs) {}
    int write(RuntimeReleaseIntent q) {
        return db.writeBound("runtime.releaseIntent", "tenant text text int text text int", q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.requestId(), q.holder(), q.createdMs());
    }
    record RuntimeDispatchCleanup(Long dispatchedMs, String tenantId, String spaceId, String resourceKey, long ownerEpoch, String holder, String requestId) {}
    int write(RuntimeDispatchCleanup q) {
        return db.writeBound("runtime.dispatchCleanup", "int? tenant text text int text text", q.dispatchedMs(), q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.holder(), q.requestId());
    }
    record RuntimeReleaseReceipt(Long confirmedMs, String tenantId, String spaceId, String resourceKey, long ownerEpoch, String holder) {}
    int write(RuntimeReleaseReceipt q) {
        return db.writeBound("runtime.releaseReceipt", "int? tenant text text int text", q.confirmedMs(), q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.holder());
    }
    record RuntimeRelease(String tenantId, String spaceId, String resourceKey, long ownerEpoch, long rev) {}
    int write(RuntimeRelease q) {
        return db.writeBound("runtime.release", "tenant text text int int", q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.rev());
    }
    record RuntimeUnallocated(String tenantId, String spaceId, String resourceKey, long ownerEpoch, long rev) {}
    int write(RuntimeUnallocated q) {
        return db.writeBound("runtime.unallocated", "tenant text text int int", q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.rev());
    }
    record RuntimeFree(Long releasedMs, String tenantId, String spaceId, String resourceKey) {}
    int write(RuntimeFree q) {
        return db.writeBound("runtime.free", "int? tenant text text", q.releasedMs(), q.tenantId(), q.spaceId(), q.resourceKey());
    }
    record RuntimeStopWriter(Long endedMs, String tenantId, String spaceId, String runId, long writerEpoch) {}
    int write(RuntimeStopWriter q) {
        return db.writeBound("runtime.stopWriter", "int? tenant text text int", q.endedMs(), q.tenantId(), q.spaceId(), q.runId(), q.writerEpoch());
    }
    record RuntimeStopInstance(Long endedMs, String outcome, String tenantId, String spaceId, String instanceId, long acquiredEpoch) {}
    int write(RuntimeStopInstance q) {
        return db.writeBound("runtime.stopInstance", "int? text? tenant text text int", q.endedMs(), q.outcome(), q.tenantId(), q.spaceId(), q.instanceId(), q.acquiredEpoch());
    }
    record RuntimeStopInstanceLease(Long endedMs, String tenantId, String spaceId, String instanceId, String leaseId) {}
    int write(RuntimeStopInstanceLease q) {
        return db.writeBound("runtime.stopInstanceLease", "int? tenant text text text", q.endedMs(), q.tenantId(), q.spaceId(), q.instanceId(), q.leaseId());
    }
    record RuntimeStopJobLease(Long endedMs, String tenantId, String spaceId, String runId, String leaseId) {}
    int write(RuntimeStopJobLease q) {
        return db.writeBound("runtime.stopJobLease", "int? tenant text text text", q.endedMs(), q.tenantId(), q.spaceId(), q.runId(), q.leaseId());
    }
    record RuntimeEnd(String state, String tenantId, String spaceId, String jobId) {}
    int write(RuntimeEnd q) {
        return db.writeBound("runtime.end", "text tenant text text", q.state(), q.tenantId(), q.spaceId(), q.jobId());
    }
    record RuntimeMount(String proof, String tenantId, String spaceId, String runId, String mountId) {}
    int write(RuntimeMount q) {
        return db.writeBound("runtime.mount", "text? tenant text text text", q.proof(), q.tenantId(), q.spaceId(), q.runId(), q.mountId());
    }
    record RuntimeRestore(String tenantId, String spaceId, String runId, String scopeHash, String proofHash) {}
    int write(RuntimeRestore q) {
        return db.writeBound("runtime.restore", "tenant text text text text", q.tenantId(), q.spaceId(), q.runId(), q.scopeHash(), q.proofHash());
    }
    record RuntimeTurn(String tenantId, String spaceId, String runId, String origin, String requestHash) {}
    int write(RuntimeTurn q) {
        return db.writeBound("runtime.turn", "tenant text text text text", q.tenantId(), q.spaceId(), q.runId(), q.origin(), q.requestHash());
    }
    record RuntimeAnswer(String resultId, String resultHash, String tenantId, String spaceId, String runId, String requestHash) {}
    int write(RuntimeAnswer q) {
        return db.writeBound("runtime.answer", "text? text? tenant text text text", q.resultId(), q.resultHash(), q.tenantId(), q.spaceId(), q.runId(), q.requestHash());
    }
    record RuntimeResultView(String tenant_id, String space_id, String run_id, String origin, String request_hash, String result_id, String result_hash) {}
    private static RuntimeResultView decodeRuntimeResultView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeResultView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.optionalText(6), r.optionalText(7));
    }
    record RuntimeResult(String tenantId, String spaceId, String runId) {}
    RuntimeResultView read(RuntimeResult q) {
        return db.readBound("runtime.result", "tenant text text", RuntimeStore::decodeRuntimeResultView, q.tenantId(), q.spaceId(), q.runId());
    }
    record RuntimeCopy(String tenantId, String spaceId, String copyId, String workspaceId, String digest, long sizeBytes, long confirmedMs, String runId, String threadId, long nativeOffset) {}
    int write(RuntimeCopy q) {
        return db.writeBound("runtime.copy", "tenant text text text text int int text text int", q.tenantId(), q.spaceId(), q.copyId(), q.workspaceId(), q.digest(), q.sizeBytes(), q.confirmedMs(), q.runId(), q.threadId(), q.nativeOffset());
    }
    record RuntimeCheckpoint(String tenantId, String spaceId, String workspaceId, long version, String runId, String copyId, String threadId, long nativeOffset) {}
    int write(RuntimeCheckpoint q) {
        return db.writeBound("runtime.checkpoint", "tenant text text int text text text int", q.tenantId(), q.spaceId(), q.workspaceId(), q.version(), q.runId(), q.copyId(), q.threadId(), q.nativeOffset());
    }
    record RuntimePublish(String tenantId, String spaceId, String workspaceId, long version) {}
    int write(RuntimePublish q) {
        return db.writeBound("runtime.publish", "tenant text text int", q.tenantId(), q.spaceId(), q.workspaceId(), q.version());
    }
    record RuntimeHandback(long holdUntilMs, String tenantId, String spaceId, String resourceKey, long ownerEpoch, String holderId, long rev) {}
    int write(RuntimeHandback q) {
        return db.writeBound("runtime.handback", "int tenant text text int text int", q.holdUntilMs(), q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.holderId(), q.rev());
    }
    record RuntimeReuse(String holderId, String tenantId, String spaceId, String resourceKey, long ownerEpoch, long rev, long holdUntilMs, long expiresMs) {}
    int write(RuntimeReuse q) {
        return db.writeBound("runtime.reuse", "text tenant text text int int int int", q.holderId(), q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.rev(), q.holdUntilMs(), q.expiresMs());
    }
    record RuntimeOwnedView(String tenant_id, String space_id, String resource_key, String workspace_id, String allocation_id, String provider_receipt, String owner_kind, long owner_epoch, String holder_id, long expires_ms, long hold_until_ms, long rev, String pool_id, String owner_id, String scope_hash, long version, String cleanup_request, String cleaner, Long confirmed_ms, Long dispatched_ms, Long cleanup_since) implements Projections.Resource, Projections.Cleanup {}
    private static RuntimeOwnedView decodeRuntimeOwnedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeOwnedView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.optionalText(6), r.text(7), r.integer(8), r.text(9), r.integer(10), r.integer(11), r.integer(12), r.optionalText(13), r.text(14), r.text(15), r.integer(16), r.optionalText(17), r.optionalText(18), r.optionalInteger(19), r.optionalInteger(20), r.optionalInteger(21));
    }
    record RuntimeOwned(String tenantId, String spaceId, String resourceKey) {}
    RuntimeOwnedView read(RuntimeOwned q) {
        return db.readBound("runtime.owned", "tenant text text", RuntimeStore::decodeRuntimeOwnedView, q.tenantId(), q.spaceId(), q.resourceKey());
    }
    record RuntimeExpired(String tenantId, String spaceId, String resourceKey) {}
    RuntimeActiveView read(RuntimeExpired q) {
        return db.readBound("runtime.expired", "tenant text text", RuntimeStore::decodeRuntimeActiveView, q.tenantId(), q.spaceId(), q.resourceKey());
    }
    record RuntimeSweepView(String tenant_id, String space_id, String job_id, String workspace_id, long identity_epoch, long membership_epoch, String environment_id, String consumer_space, long created_ms, long not_before_ms, String job_state, String owner_id, String session_id, String suite_id, long revision, long synthetic, String scope_hash, long writer_epoch, long check_no, long active_check, long probe, String exclude_node, String provider, String engine, long timeout_seconds, long reserve_seconds, long idle_seconds, long proof_expires, long version, String copy_id, String thread_id, Long native_offset, String digest, Long size_bytes, String run_id, String node_id, String state, long deadline_ms, String instance_id, String resource_key, long acquired_epoch, Long ended_ms, long job_epoch, String job_lease, long job_until, Long job_end, long instance_epoch, String instance_lease, long instance_until, Long instance_end, String allocation_id, String provider_receipt, String owner_kind, long owner_epoch, String holder_id, long expires_ms, long hold_until_ms, long rev, String mount_id, String candidate_id, long base_version, long issued_writer, Long writer_end, String finish_kind, String cleanup_request, String cleaner, Long cleanup_since) implements Projections.Execution, Projections.Cleanup {}
    private static RuntimeSweepView decodeRuntimeSweepView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeSweepView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.optionalText(7), r.optionalText(8), r.integer(9), r.integer(10), r.text(11), r.text(12), r.text(13), r.text(14), r.integer(15), r.integer(16), r.text(17), r.integer(18), r.integer(19), r.integer(20), r.integer(21), r.optionalText(22), r.text(23), r.text(24), r.integer(25), r.integer(26), r.integer(27), r.integer(28), r.integer(29), r.optionalText(30), r.optionalText(31), r.optionalInteger(32), r.optionalText(33), r.optionalInteger(34), r.text(35), r.text(36), r.text(37), r.integer(38), r.text(39), r.text(40), r.integer(41), r.optionalInteger(42), r.integer(43), r.text(44), r.integer(45), r.optionalInteger(46), r.integer(47), r.text(48), r.integer(49), r.optionalInteger(50), r.text(51), r.optionalText(52), r.text(53), r.integer(54), r.text(55), r.integer(56), r.integer(57), r.integer(58), r.text(59), r.text(60), r.integer(61), r.integer(62), r.optionalInteger(63), r.optionalText(64), r.optionalText(65), r.optionalText(66), r.optionalInteger(67));
    }
    record RuntimeSweep(String tenantId, String spaceId, String provider, long nowMs) {}
    java.util.List<RuntimeSweepView> list(RuntimeSweep q) {
        return db.listBound("runtime.sweep", "tenant text text? int", RuntimeStore::decodeRuntimeSweepView, q.tenantId(), q.spaceId(), q.provider(), q.nowMs());
    }
    record RuntimeHoldPolicyView(long authorized_until) {}
    private static RuntimeHoldPolicyView decodeRuntimeHoldPolicyView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeHoldPolicyView(r.integer(1));
    }
    record RuntimeHoldPolicy(String tenantId, String spaceId, String originKey) {}
    RuntimeHoldPolicyView read(RuntimeHoldPolicy q) {
        return db.readBound("runtime.holdPolicy", "tenant text text", RuntimeStore::decodeRuntimeHoldPolicyView, q.tenantId(), q.spaceId(), q.originKey());
    }
    record RuntimeIsolate(String tenantId, String spaceId, String runId, String ownerId, String originHash, String purpose, String environmentId, String fileKey, String consumerSpace, long expiresMs) {}
    int write(RuntimeIsolate q) {
        return db.writeBound("runtime.isolate", "tenant text text text text text text text text? int", q.tenantId(), q.spaceId(), q.runId(), q.ownerId(), q.originHash(), q.purpose(), q.environmentId(), q.fileKey(), q.consumerSpace(), q.expiresMs());
    }
    record RuntimePriorIsolationView(String tenant_id, String space_id, String run_id, String owner_id, String origin_hash, String purpose, String environment_id, String file_key, String consumer_space, long expires_ms, String outcome, Long cleaned_ms) {}
    private static RuntimePriorIsolationView decodeRuntimePriorIsolationView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimePriorIsolationView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.text(7), r.text(8), r.optionalText(9), r.integer(10), r.optionalText(11), r.optionalInteger(12));
    }
    record RuntimePriorIsolation(String tenantId, String spaceId, String ownerId, String originHash) {}
    RuntimePriorIsolationView read(RuntimePriorIsolation q) {
        return db.readBound("runtime.priorIsolation", "tenant text text text", RuntimeStore::decodeRuntimePriorIsolationView, q.tenantId(), q.spaceId(), q.ownerId(), q.originHash());
    }
    record RuntimeIsolation(String tenantId, String spaceId, String runId) {}
    RuntimePriorIsolationView read(RuntimeIsolation q) {
        return db.readBound("runtime.isolation", "tenant text text", RuntimeStore::decodeRuntimePriorIsolationView, q.tenantId(), q.spaceId(), q.runId());
    }
    record RuntimeByOwner(String tenantId, String ownerId, String runId) {}
    RuntimePriorIsolationView read(RuntimeByOwner q) {
        return db.readBound("runtime.byOwner", "tenant text text", RuntimeStore::decodeRuntimePriorIsolationView, q.tenantId(), q.ownerId(), q.runId());
    }
    record RuntimeOutstanding(String tenantId) {}
    java.util.List<RuntimePriorIsolationView> list(RuntimeOutstanding q) {
        return db.listBound("runtime.outstanding", "tenant", RuntimeStore::decodeRuntimePriorIsolationView, q.tenantId());
    }
    record RuntimeCleaned(String outcome, Long cleanedMs, String tenantId, String spaceId, String runId) {}
    int write(RuntimeCleaned q) {
        return db.writeBound("runtime.cleaned", "text? int? tenant text text", q.outcome(), q.cleanedMs(), q.tenantId(), q.spaceId(), q.runId());
    }
    record RuntimeSample(String tenantId, String spaceId, String jobId, String contentId) {}
    int write(RuntimeSample q) {
        return db.writeBound("runtime.sample", "tenant text text text", q.tenantId(), q.spaceId(), q.jobId(), q.contentId());
    }
    record RuntimeExampleView(String content_id) {}
    private static RuntimeExampleView decodeRuntimeExampleView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeExampleView(r.text(1));
    }
    record RuntimeExample(String tenantId, String spaceId, String jobId) {}
    RuntimeExampleView read(RuntimeExample q) {
        return db.readBound("runtime.example", "tenant text text", RuntimeStore::decodeRuntimeExampleView, q.tenantId(), q.spaceId(), q.jobId());
    }
    record RuntimeInspectView(String tenant_id, String space_id, String job_id, String workspace_id, long identity_epoch, long membership_epoch, String environment_id, String consumer_space, long created_ms, long not_before_ms, String job_state, String owner_id, String session_id, String suite_id, long revision, long synthetic, String scope_hash, long writer_epoch, long check_no, long active_check, long probe, String exclude_node, String provider, String engine, long timeout_seconds, long reserve_seconds, long idle_seconds, long proof_expires, long version, String copy_id, String thread_id, Long native_offset, String digest, Long size_bytes, String state, String run_id, String result_id) implements Projections.Execution {}
    private static RuntimeInspectView decodeRuntimeInspectView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeInspectView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.optionalText(7), r.optionalText(8), r.integer(9), r.integer(10), r.text(11), r.text(12), r.text(13), r.text(14), r.integer(15), r.integer(16), r.text(17), r.integer(18), r.integer(19), r.integer(20), r.integer(21), r.optionalText(22), r.text(23), r.text(24), r.integer(25), r.integer(26), r.integer(27), r.integer(28), r.integer(29), r.optionalText(30), r.optionalText(31), r.optionalInteger(32), r.optionalText(33), r.optionalInteger(34), r.text(35), r.text(36), r.optionalText(37));
    }
    record RuntimeInspect(String tenantId, String spaceId, String ownerId, String jobId) {}
    RuntimeInspectView read(RuntimeInspect q) {
        return db.readBound("runtime.inspect", "tenant text text? text?", RuntimeStore::decodeRuntimeInspectView, q.tenantId(), q.spaceId(), q.ownerId(), q.jobId());
    }
    record RuntimeHistoryView(String job_id, String result_id) {}
    private static RuntimeHistoryView decodeRuntimeHistoryView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeHistoryView(r.text(1), r.optionalText(2));
    }
    record RuntimeHistory(String tenantId, String spaceId, String workspaceId, long version) {}
    java.util.List<RuntimeHistoryView> list(RuntimeHistory q) {
        return db.listBound("runtime.history", "tenant text text int", RuntimeStore::decodeRuntimeHistoryView, q.tenantId(), q.spaceId(), q.workspaceId(), q.version());
    }
    record RuntimeConnectIntent(String tenantId, String spaceId, String runId, String requestId, long oldExpiry) {}
    int write(RuntimeConnectIntent q) {
        return db.writeBound("runtime.connectIntent", "tenant text text text int", q.tenantId(), q.spaceId(), q.runId(), q.requestId(), q.oldExpiry());
    }
    record RuntimeConnected(Long newExpiry, Long connectedMs, String tenantId, String spaceId, String runId, long oldExpiry) {}
    int write(RuntimeConnected q) {
        return db.writeBound("runtime.connected", "int? int? tenant text text int", q.newExpiry(), q.connectedMs(), q.tenantId(), q.spaceId(), q.runId(), q.oldExpiry());
    }
    record RuntimeWindow(long expiresMs, String tenantId, String spaceId, String resourceKey, long ownerEpoch, String holderId, long rev, long previousExpiresMs) {}
    int write(RuntimeWindow q) {
        return db.writeBound("runtime.window", "int tenant text text int text int int", q.expiresMs(), q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.holderId(), q.rev(), q.previousExpiresMs());
    }
    record RuntimeCancel(String tenantId, String spaceId, String runId) {}
    int write(RuntimeCancel q) {
        return db.writeBound("runtime.cancel", "tenant text text", q.tenantId(), q.spaceId(), q.runId());
    }
    record RuntimeCandidateView(String tenant_id, String space_id, String copy_id, String workspace_id, String digest, long size_bytes, long confirmed_ms, String run_id, String thread_id, long native_offset) {}
    private static RuntimeCandidateView decodeRuntimeCandidateView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeCandidateView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.integer(6), r.integer(7), r.text(8), r.text(9), r.integer(10));
    }
    record RuntimeCandidate(String tenantId, String spaceId, String copyId, String runId) {}
    RuntimeCandidateView read(RuntimeCandidate q) {
        return db.readBound("runtime.candidate", "tenant text text text", RuntimeStore::decodeRuntimeCandidateView, q.tenantId(), q.spaceId(), q.copyId(), q.runId());
    }
    record RuntimeCancelJob(String tenantId, String jobId) {}
    int write(RuntimeCancelJob q) {
        return db.writeBound("runtime.cancelJob", "tenant text", q.tenantId(), q.jobId());
    }
    record RuntimeRecoverJob(String leaseId, String holder, long expiresMs, String tenantId, String spaceId, String runId, String previousLeaseId, long jobEpoch) {}
    int write(RuntimeRecoverJob q) {
        return db.writeBound("runtime.recoverJob", "text text int tenant text text text int", q.leaseId(), q.holder(), q.expiresMs(), q.tenantId(), q.spaceId(), q.runId(), q.previousLeaseId(), q.jobEpoch());
    }
    record RuntimeRecoverInstance(String leaseId, String holder, long expiresMs, String tenantId, String spaceId, String instanceId, String previousLeaseId, long instanceEpoch) {}
    int write(RuntimeRecoverInstance q) {
        return db.writeBound("runtime.recoverInstance", "text text int tenant text text text int", q.leaseId(), q.holder(), q.expiresMs(), q.tenantId(), q.spaceId(), q.instanceId(), q.previousLeaseId(), q.instanceEpoch());
    }
    record RuntimeRecover(String nodeId, String state, String tenantId, String spaceId, String runId, String previousNodeId, String previousState) {}
    int write(RuntimeRecover q) {
        return db.writeBound("runtime.recover", "text text tenant text text text text", q.nodeId(), q.state(), q.tenantId(), q.spaceId(), q.runId(), q.previousNodeId(), q.previousState());
    }
    record RuntimeAssumeCleanup(String holder, String tenantId, String spaceId, String resourceKey, long ownerEpoch) {}
    int write(RuntimeAssumeCleanup q) {
        return db.writeBound("runtime.assumeCleanup", "text tenant text text int", q.holder(), q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch());
    }
    record RuntimeHandoff(String tenantId, String spaceId, String resourceKey, long ownerEpoch, long rev) {}
    int write(RuntimeHandoff q) {
        return db.writeBound("runtime.handoff", "tenant text text int int", q.tenantId(), q.spaceId(), q.resourceKey(), q.ownerEpoch(), q.rev());
    }
    record RuntimeStartProbe(String tenantId, String spaceId, String suiteId, long revision, long checkNo, long sequence, String inspector, String firstJob) {}
    int write(RuntimeStartProbe q) {
        return db.writeBound("runtime.startProbe", "tenant text text int int int text text", q.tenantId(), q.spaceId(), q.suiteId(), q.revision(), q.checkNo(), q.sequence(), q.inspector(), q.firstJob());
    }
    record RuntimeContinueProbe(String secondJob, String tenantId, String spaceId, String suiteId, long revision, long checkNo, long sequence, String inspector) {}
    int write(RuntimeContinueProbe q) {
        return db.writeBound("runtime.continueProbe", "text? tenant text text int int int text", q.secondJob(), q.tenantId(), q.spaceId(), q.suiteId(), q.revision(), q.checkNo(), q.sequence(), q.inspector());
    }
    record RuntimeProbeView(String first_job, String inspector, String phase) {}
    private static RuntimeProbeView decodeRuntimeProbeView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new RuntimeProbeView(r.text(1), r.text(2), r.text(3));
    }
    record RuntimeProbe(String tenantId, String spaceId, String suiteId, long revision, long checkNo, long sequence) {}
    RuntimeProbeView read(RuntimeProbe q) {
        return db.readBound("runtime.probe", "tenant text text int int int", RuntimeStore::decodeRuntimeProbeView, q.tenantId(), q.spaceId(), q.suiteId(), q.revision(), q.checkNo(), q.sequence());
    }
}
