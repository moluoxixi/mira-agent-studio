// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class CollaborationStore {
    private final BoundStatements db;
    CollaborationStore(BoundStatements db) { this.db = db; }
    record CollabLink(String tenantId, String agentId, long version, long position, String otherAgent, long otherVersion, String basisId, long grantRev, long mandatory, String fields) {}
    int write(CollabLink q) {
        return db.writeBound("collab.link", "tenant text int int text int text int int text", q.tenantId(), q.agentId(), q.version(), q.position(), q.otherAgent(), q.otherVersion(), q.basisId(), q.grantRev(), q.mandatory(), q.fields());
    }
    record CollabLinksView(String tenant_id, String agent_id, long version, long position, String other_agent, long other_version, String basis_id, long grant_rev, long mandatory, String fields, String result_type) {}
    private static CollabLinksView decodeCollabLinksView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CollabLinksView(r.text(1), r.text(2), r.integer(3), r.integer(4), r.text(5), r.integer(6), r.text(7), r.integer(8), r.integer(9), r.text(10), r.text(11));
    }
    record CollabLinks(String tenantId, String agentId, long version) {}
    java.util.List<CollabLinksView> list(CollabLinks q) {
        return db.listBound("collab.links", "tenant text int", CollaborationStore::decodeCollabLinksView, q.tenantId(), q.agentId(), q.version());
    }
    record CollabRootView(String tenant_id, String space_id, String job_id, String workspace_id, long identity_epoch, long membership_epoch, String environment_id, String consumer_space, long created_ms, long not_before_ms, String job_state, String owner_id, String session_id, String suite_id, long revision, long synthetic, String scope_hash, long writer_epoch, long check_no, long active_check, long probe, String exclude_node, String provider, String engine, long timeout_seconds, long reserve_seconds, long idle_seconds, long proof_expires, long version, String copy_id, String thread_id, Long native_offset, String digest, Long size_bytes, String run_id, String node_id, String state, long deadline_ms, String instance_id, String resource_key, long acquired_epoch, Long ended_ms, long job_epoch, String job_lease, long job_until, Long job_end, long instance_epoch, String instance_lease, long instance_until, Long instance_end, String allocation_id, String provider_receipt, String owner_kind, long owner_epoch, String holder_id, long expires_ms, long hold_until_ms, long rev, String mount_id, String candidate_id, long base_version, long issued_writer, Long writer_end, String finish_kind) {}
    private static CollabRootView decodeCollabRootView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CollabRootView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.optionalText(7), r.optionalText(8), r.integer(9), r.integer(10), r.text(11), r.text(12), r.text(13), r.text(14), r.integer(15), r.integer(16), r.text(17), r.integer(18), r.integer(19), r.integer(20), r.integer(21), r.optionalText(22), r.text(23), r.text(24), r.integer(25), r.integer(26), r.integer(27), r.integer(28), r.integer(29), r.optionalText(30), r.optionalText(31), r.optionalInteger(32), r.optionalText(33), r.optionalInteger(34), r.text(35), r.text(36), r.text(37), r.integer(38), r.text(39), r.text(40), r.integer(41), r.optionalInteger(42), r.integer(43), r.text(44), r.integer(45), r.optionalInteger(46), r.integer(47), r.text(48), r.integer(49), r.optionalInteger(50), r.text(51), r.optionalText(52), r.text(53), r.integer(54), r.text(55), r.integer(56), r.integer(57), r.integer(58), r.text(59), r.text(60), r.integer(61), r.integer(62), r.optionalInteger(63), r.optionalText(64));
    }
    record CollabRoot(String tenantId, String jobId, long nowMs) {}
    CollabRootView read(CollabRoot q) {
        return db.readBound("collab.root", "tenant text int", CollaborationStore::decodeCollabRootView, q.tenantId(), q.jobId(), q.nowMs());
    }
    record CollabStart(String tenantId, String delegationId, String jobId, String stepId, long ordinal, String parentRun, String rootRun, String kind, String actor, String target, long version, String basisId, String requestHash, String messageId, String childRun, String childSpace, String state, long createdMs, long deadlineMs) {}
    int write(CollabStart q) {
        return db.writeBound("collab.start", "tenant text text? text int text? text? text text text int text text text text? text? text int int", q.tenantId(), q.delegationId(), q.jobId(), q.stepId(), q.ordinal(), q.parentRun(), q.rootRun(), q.kind(), q.actor(), q.target(), q.version(), q.basisId(), q.requestHash(), q.messageId(), q.childRun(), q.childSpace(), q.state(), q.createdMs(), q.deadlineMs());
    }
    record CollabReceipt(String tenantId, String delegationId, long revision, String state, String resultId, String remoteTask, String contextId, long receivedMs) {}
    int write(CollabReceipt q) {
        return db.writeBound("collab.receipt", "tenant text int text text? text? text? int", q.tenantId(), q.delegationId(), q.revision(), q.state(), q.resultId(), q.remoteTask(), q.contextId(), q.receivedMs());
    }
    record CollabChange(String state, String tenantId, String delegationId, String previousState) {}
    int write(CollabChange q) {
        return db.writeBound("collab.change", "text tenant text text", q.state(), q.tenantId(), q.delegationId(), q.previousState());
    }
    record CollabPreviousView(String tenant_id, String delegation_id, String job_id, String step_id, long ordinal, String parent_run, String root_run, String kind, String actor, String target, long version, String basis_id, String request_hash, String message_id, String child_run, String child_space, String state, long created_ms, long deadline_ms, String result_id) implements Projections.ChildResult {}
    private static CollabPreviousView decodeCollabPreviousView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CollabPreviousView(r.text(1), r.text(2), r.optionalText(3), r.text(4), r.integer(5), r.optionalText(6), r.optionalText(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.text(12), r.text(13), r.text(14), r.optionalText(15), r.optionalText(16), r.text(17), r.integer(18), r.integer(19), r.optionalText(20));
    }
    record CollabPrevious(String tenantId, String jobId, String stepId, long ordinal) {}
    CollabPreviousView read(CollabPrevious q) {
        return db.readBound("collab.previous", "tenant text? text int", CollaborationStore::decodeCollabPreviousView, q.tenantId(), q.jobId(), q.stepId(), q.ordinal());
    }
    record CollabItemsView(String tenant_id, String delegation_id, String job_id, String step_id, long ordinal, String parent_run, String root_run, String kind, String actor, String target, long version, String basis_id, String request_hash, String message_id, String child_run, String child_space, String state, long created_ms, long deadline_ms, String result_id, Long ended_ms, long amount_e8) implements Projections.ChildResult {}
    private static CollabItemsView decodeCollabItemsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CollabItemsView(r.text(1), r.text(2), r.optionalText(3), r.text(4), r.integer(5), r.optionalText(6), r.optionalText(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.text(12), r.text(13), r.text(14), r.optionalText(15), r.optionalText(16), r.text(17), r.integer(18), r.integer(19), r.optionalText(20), r.optionalInteger(21), r.integer(22));
    }
    record CollabItems(String tenantId, String jobId) {}
    java.util.List<CollabItemsView> list(CollabItems q) {
        return db.listBound("collab.items", "tenant text?", CollaborationStore::decodeCollabItemsView, q.tenantId(), q.jobId());
    }
    record CollabChildView(String tenant_id, String delegation_id, String job_id, String step_id, long ordinal, String parent_run, String root_run, String kind, String actor, String target, long version, String basis_id, String request_hash, String message_id, String child_run, String child_space, String state, long created_ms, long deadline_ms, String consumer_space, String instance_id, String resource_key, String lease_id, long rev, long owner_epoch, String outcome, Long cleaned_ms) {}
    private static CollabChildView decodeCollabChildView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CollabChildView(r.text(1), r.text(2), r.optionalText(3), r.text(4), r.integer(5), r.optionalText(6), r.optionalText(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.text(12), r.text(13), r.text(14), r.optionalText(15), r.optionalText(16), r.text(17), r.integer(18), r.integer(19), r.optionalText(20), r.text(21), r.text(22), r.text(23), r.integer(24), r.integer(25), r.optionalText(26), r.optionalInteger(27));
    }
    record CollabChild(String tenantId, String delegationId) {}
    CollabChildView read(CollabChild q) {
        return db.readBound("collab.child", "tenant text", CollaborationStore::decodeCollabChildView, q.tenantId(), q.delegationId());
    }
    record CollabStaleView(String delegation_id) {}
    private static CollabStaleView decodeCollabStaleView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CollabStaleView(r.text(1));
    }
    record CollabStale(String tenantId, long deadlineMs) {}
    java.util.List<CollabStaleView> list(CollabStale q) {
        return db.listBound("collab.stale", "tenant int", CollaborationStore::decodeCollabStaleView, q.tenantId(), q.deadlineMs());
    }
    record CollabPause(String stepId, long savedMs, long expiresMs, String tenantId, String delegationId) {}
    int write(CollabPause q) {
        return db.writeBound("collab.pause", "text int int tenant text", q.stepId(), q.savedMs(), q.expiresMs(), q.tenantId(), q.delegationId());
    }
    record CollabWaitView(String step_id, long expires_ms, String delegation_id) {}
    private static CollabWaitView decodeCollabWaitView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CollabWaitView(r.text(1), r.integer(2), r.text(3));
    }
    record CollabWait(String tenantId, String jobId) {}
    CollabWaitView read(CollabWait q) {
        return db.readBound("collab.wait", "tenant text?", CollaborationStore::decodeCollabWaitView, q.tenantId(), q.jobId());
    }
    record CollabConsume(Long resumedMs, String tenantId, String delegationId, long expiresMs) {}
    int write(CollabConsume q) {
        return db.writeBound("collab.consume", "int? tenant text int", q.resumedMs(), q.tenantId(), q.delegationId(), q.expiresMs());
    }
    record CollabResume(String rootRun, String parentRun, String childRun, long deadlineMs, String tenantId, String delegationId, String childSpace) {}
    int write(CollabResume q) {
        return db.writeBound("collab.resume", "text? text? text? int tenant text text", q.rootRun(), q.parentRun(), q.childRun(), q.deadlineMs(), q.tenantId(), q.delegationId(), q.childSpace());
    }
    record CollabParentView(long amount_e8, long instances, long released) {}
    private static CollabParentView decodeCollabParentView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CollabParentView(r.integer(1), r.integer(2), r.integer(3));
    }
    record CollabParent(String tenantId, String jobId) {}
    CollabParentView read(CollabParent q) {
        return db.readBound("collab.parent", "tenant text", CollaborationStore::decodeCollabParentView, q.tenantId(), q.jobId());
    }
    record CollabCostOriginsView(String origin, long uncertain) implements Projections.CostOrigin {}
    private static CollabCostOriginsView decodeCollabCostOriginsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CollabCostOriginsView(r.optionalText(1), r.integer(2));
    }
    record CollabCostOrigins(String tenantId, String jobId) {}
    java.util.List<CollabCostOriginsView> list(CollabCostOrigins q) {
        return db.listBound("collab.costOrigins", "tenant text?", CollaborationStore::decodeCollabCostOriginsView, q.tenantId(), q.jobId());
    }
    record CollabTraceOwnersView(String job_id, String root_run) {}
    private static CollabTraceOwnersView decodeCollabTraceOwnersView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CollabTraceOwnersView(r.text(1), r.text(2));
    }
    record CollabTraceOwners(String tenantId, String delegationId, String origin) {}
    java.util.List<CollabTraceOwnersView> list(CollabTraceOwners q) {
        return db.listBound("collab.traceOwners", "tenant text? tenant text", CollaborationStore::decodeCollabTraceOwnersView, q.tenantId(), q.delegationId(), q.tenantId(), q.origin());
    }
}
