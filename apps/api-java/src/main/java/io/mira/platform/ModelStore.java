// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class ModelStore {
    private final BoundStatements db;
    ModelStore(BoundStatements db) { this.db = db; }
    record ConnStart(String tenantId, String connectionId) {}
    int write(ConnStart q) {
        return db.writeBound("conn.start", "tenant text", q.tenantId(), q.connectionId());
    }
    record ConnHeadView(String tenant_id, String connection_id, long revision, String state) {}
    private static ConnHeadView decodeConnHeadView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ConnHeadView(r.text(1), r.text(2), r.integer(3), r.text(4));
    }
    record ConnHead(String tenantId, String connectionId) {}
    ConnHeadView read(ConnHead q) {
        return db.readBound("conn.head", "tenant text", ModelStore::decodeConnHeadView, q.tenantId(), q.connectionId());
    }
    record ConnSave(String tenantId, String connectionId, long connRev, String kind, String targetRef, String fingerprint, long createdMs) {}
    int write(ConnSave q) {
        return db.writeBound("conn.save", "tenant text int text text text int", q.tenantId(), q.connectionId(), q.connRev(), q.kind(), q.targetRef(), q.fingerprint(), q.createdMs());
    }
    record ConnChange(String state, String tenantId, String connectionId, long revision) {}
    int write(ConnChange q) {
        return db.writeBound("conn.change", "text tenant text int", q.state(), q.tenantId(), q.connectionId(), q.revision());
    }
    record ConnVersionView(String tenant_id, String connection_id, long conn_rev, String kind, String target_ref, String fingerprint, long created_ms, String state) {}
    private static ConnVersionView decodeConnVersionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ConnVersionView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.text(8));
    }
    record ConnVersion(String tenantId, String connectionId, long connRev) {}
    ConnVersionView read(ConnVersion q) {
        return db.readBound("conn.version", "tenant text int", ModelStore::decodeConnVersionView, q.tenantId(), q.connectionId(), q.connRev());
    }
    record ConnListView(String id, long version, long revision, String state, String kind, long createdMs) {}
    private static ConnListView decodeConnListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ConnListView(r.text(1), r.integer(2), r.integer(3), r.text(4), r.text(5), r.integer(6));
    }
    record ConnList(String tenantId) {}
    java.util.List<ConnListView> list(ConnList q) {
        return db.listBound("conn.list", "tenant", ModelStore::decodeConnListView, q.tenantId());
    }
    record ConnGrantView(String tenant_id, String connection_id, long conn_rev, String space_id, String purpose, String agent_id, long revision, String state, long expires_ms) {}
    private static ConnGrantView decodeConnGrantView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ConnGrantView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.text(8), r.integer(9));
    }
    record ConnGrant(String tenantId, String connectionId, long connRev, String spaceId, String purpose, String agentId) {}
    ConnGrantView read(ConnGrant q) {
        return db.readBound("conn.grant", "tenant text int text text text", ModelStore::decodeConnGrantView, q.tenantId(), q.connectionId(), q.connRev(), q.spaceId(), q.purpose(), q.agentId());
    }
    record ConnGrantsView(String id, long version, String target, String purpose, String agentId, long revision, String state, long expiresMs) {}
    private static ConnGrantsView decodeConnGrantsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ConnGrantsView(r.text(1), r.integer(2), r.text(3), r.text(4), r.text(5), r.integer(6), r.text(7), r.integer(8));
    }
    record ConnGrants(String tenantId) {}
    java.util.List<ConnGrantsView> list(ConnGrants q) {
        return db.listBound("conn.grants", "tenant", ModelStore::decodeConnGrantsView, q.tenantId());
    }
    record ConnIssue(String tenantId, String connectionId, long connRev, String spaceId, String purpose, String agentId, long revision, String state, long expiresMs) {}
    int write(ConnIssue q) {
        return db.writeBound("conn.issue", "tenant text int text text text int text int", q.tenantId(), q.connectionId(), q.connRev(), q.spaceId(), q.purpose(), q.agentId(), q.revision(), q.state(), q.expiresMs());
    }
    record ConnImpactView(String id, long version, long connectionRevision, String state) {}
    private static ConnImpactView decodeConnImpactView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ConnImpactView(r.text(1), r.integer(2), r.integer(3), r.text(4));
    }
    record ConnImpact(String tenantId, String connectionId) {}
    java.util.List<ConnImpactView> list(ConnImpact q) {
        return db.listBound("conn.impact", "tenant text", ModelStore::decodeConnImpactView, q.tenantId(), q.connectionId());
    }
    record ConnClear(String tenantId, String connectionId) {}
    int write(ConnClear q) {
        return db.writeBound("conn.clear", "tenant text", q.tenantId(), q.connectionId());
    }
    record ModelSave(String tenantId, String modelId, long modelVer, String connectionId, long connRev, String model, long contextLimit, long maxOutput, String digest, String author, long createdMs) {}
    int write(ModelSave q) {
        return db.writeBound("model.save", "tenant text int text int text int int text text int", q.tenantId(), q.modelId(), q.modelVer(), q.connectionId(), q.connRev(), q.model(), q.contextLimit(), q.maxOutput(), q.digest(), q.author(), q.createdMs());
    }
    record ModelLastView(long revision) {}
    private static ModelLastView decodeModelLastView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelLastView(r.integer(1));
    }
    record ModelLast(String tenantId, String modelId) {}
    ModelLastView read(ModelLast q) {
        return db.readBound("model.last", "tenant text", ModelStore::decodeModelLastView, q.tenantId(), q.modelId());
    }
    record ModelVersionView(String tenant_id, String model_id, long model_ver, String connection_id, long conn_rev, String model, long context_limit, long max_output, String digest, String author, long created_ms, String evidence_id, String state) {}
    private static ModelVersionView decodeModelVersionView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelVersionView(r.text(1), r.text(2), r.integer(3), r.text(4), r.integer(5), r.text(6), r.integer(7), r.integer(8), r.text(9), r.text(10), r.integer(11), r.optionalText(12), r.text(13));
    }
    record ModelVersion(String tenantId, String modelId, long modelVer) {}
    ModelVersionView read(ModelVersion q) {
        return db.readBound("model.version", "tenant text int", ModelStore::decodeModelVersionView, q.tenantId(), q.modelId(), q.modelVer());
    }
    record ModelChange(String state, String evidenceId, String tenantId, String modelId, long modelVer, String previousState) {}
    int write(ModelChange q) {
        return db.writeBound("model.change", "text text? tenant text int text", q.state(), q.evidenceId(), q.tenantId(), q.modelId(), q.modelVer(), q.previousState());
    }
    record ModelSettingsView(String default_model_id, Long default_model_ver, long model_settings_rev) {}
    private static ModelSettingsView decodeModelSettingsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelSettingsView(r.optionalText(1), r.optionalInteger(2), r.integer(3));
    }
    record ModelSettings(String tenantId) {}
    ModelSettingsView read(ModelSettings q) {
        return db.readBound("model.settings", "tenant", ModelStore::decodeModelSettingsView, q.tenantId());
    }
    record ModelChoose(String defaultModelId, Long defaultModelVer, String tenantId, long modelSettingsRev) {}
    int write(ModelChoose q) {
        return db.writeBound("model.choose", "text? int? tenant int", q.defaultModelId(), q.defaultModelVer(), q.tenantId(), q.modelSettingsRev());
    }
    record ModelClear(String tenantId, String defaultModelId, long defaultModelVer) {}
    int write(ModelClear q) {
        return db.writeBound("model.clear", "tenant text int", q.tenantId(), q.defaultModelId(), q.defaultModelVer());
    }
    record ModelListView(String id, long version, String connectionId, long connectionRevision, String model, long maxOutput, long contextLimit, String state, String runId) {}
    private static ModelListView decodeModelListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelListView(r.text(1), r.integer(2), r.text(3), r.integer(4), r.text(5), r.integer(6), r.integer(7), r.text(8), r.optionalText(9));
    }
    record ModelList(String tenantId) {}
    java.util.List<ModelListView> list(ModelList q) {
        return db.listBound("model.list", "tenant", ModelStore::decodeModelListView, q.tenantId());
    }
    record ModelRunsView(String runId, String id, long version, String state, long createdMs) {}
    private static ModelRunsView decodeModelRunsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelRunsView(r.text(1), r.text(2), r.integer(3), r.text(4), r.integer(5));
    }
    record ModelRuns(String tenantId) {}
    java.util.List<ModelRunsView> list(ModelRuns q) {
        return db.listBound("model.runs", "tenant", ModelStore::decodeModelRunsView, q.tenantId());
    }
    record ModelImpactView(String purpose, String state, long calls) {}
    private static ModelImpactView decodeModelImpactView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelImpactView(r.text(1), r.text(2), r.integer(3));
    }
    record ModelImpact(String tenantId, String modelId, long modelVer) {}
    java.util.List<ModelImpactView> list(ModelImpact q) {
        return db.listBound("model.impact", "tenant text int", ModelStore::decodeModelImpactView, q.tenantId(), q.modelId(), q.modelVer());
    }
    record TestStart(String tenantId, String runId, String kind, String targetId, long targetRev, String digest, String actor, String spaceId, long createdMs) {}
    int write(TestStart q) {
        return db.writeBound("test.start", "tenant text text text int text text text int", q.tenantId(), q.runId(), q.kind(), q.targetId(), q.targetRev(), q.digest(), q.actor(), q.spaceId(), q.createdMs());
    }
    record TestFinish(String state, Long finishedMs, String proofId, String tenantId, String runId) {}
    int write(TestFinish q) {
        return db.writeBound("test.finish", "text int? text? tenant text", q.state(), q.finishedMs(), q.proofId(), q.tenantId(), q.runId());
    }
    record TestGetView(String tenant_id, String run_id, String kind, String target_id, long target_rev, String digest, String actor, String space_id, String state, long created_ms, Long finished_ms, String proof_id) {}
    private static TestGetView decodeTestGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new TestGetView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.text(6), r.text(7), r.text(8), r.text(9), r.integer(10), r.optionalInteger(11), r.optionalText(12));
    }
    record TestGet(String tenantId, String runId, String kind) {}
    TestGetView read(TestGet q) {
        return db.readBound("test.get", "tenant text text", ModelStore::decodeTestGetView, q.tenantId(), q.runId(), q.kind());
    }
    record TestAllocate(String tenantId, String runId, String allocationId, String environmentId, long revision, long createdMs) {}
    int write(TestAllocate q) {
        return db.writeBound("test.allocate", "tenant text text text int int", q.tenantId(), q.runId(), q.allocationId(), q.environmentId(), q.revision(), q.createdMs());
    }
    record TestRelease(Long releasedMs, String tenantId, String runId) {}
    int write(TestRelease q) {
        return db.writeBound("test.release", "int? tenant text", q.releasedMs(), q.tenantId(), q.runId());
    }
    record ModelDeliver(String tenantId, String origin, String actor, String spaceId, String purpose, String modelId, long modelVer, long grantRev, String inputDigest, long createdMs) {}
    int write(ModelDeliver q) {
        return db.writeBound("model.deliver", "tenant text text text text text int int text int", q.tenantId(), q.origin(), q.actor(), q.spaceId(), q.purpose(), q.modelId(), q.modelVer(), q.grantRev(), q.inputDigest(), q.createdMs());
    }
    record ModelFinish(String state, String responseId, Long tokens, Long finishedMs, String tenantId, String origin) {}
    int write(ModelFinish q) {
        return db.writeBound("model.finish", "text text? int? int? tenant text", q.state(), q.responseId(), q.tokens(), q.finishedMs(), q.tenantId(), q.origin());
    }
    record ModelDeliveryView(String tenant_id, String origin, String actor, String space_id, String purpose, String model_id, long model_ver, long grant_rev, String input_digest, String state, String response_id, Long tokens, long created_ms, Long finished_ms) {}
    private static ModelDeliveryView decodeModelDeliveryView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelDeliveryView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.integer(8), r.text(9), r.text(10), r.optionalText(11), r.optionalInteger(12), r.integer(13), r.optionalInteger(14));
    }
    record ModelDelivery(String tenantId, String origin) {}
    ModelDeliveryView read(ModelDelivery q) {
        return db.readBound("model.delivery", "tenant text", ModelStore::decodeModelDeliveryView, q.tenantId(), q.origin());
    }
    record ModelPendingImpactView(long pending, long heldE8) {}
    private static ModelPendingImpactView decodeModelPendingImpactView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new ModelPendingImpactView(r.integer(1), r.integer(2));
    }
    record ModelPendingImpact(String tenantId, String modelId, long modelVer) {}
    ModelPendingImpactView read(ModelPendingImpact q) {
        return db.readBound("model.pendingImpact", "tenant text int", ModelStore::decodeModelPendingImpactView, q.tenantId(), q.modelId(), q.modelVer());
    }
    record ModelInterrupted(Long finishedMs, String tenantId) {}
    int write(ModelInterrupted q) {
        return db.writeBound("model.interrupted", "int? tenant", q.finishedMs(), q.tenantId());
    }
}
