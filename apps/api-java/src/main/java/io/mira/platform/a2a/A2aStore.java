// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.a2a;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;

final class A2aStore {
    private final BoundStatements db;
    A2aStore(BoundStatements db) { this.db = db; }
    record A2aAccept(String tenantId, String channelHash, String messageId, String digest, String actor, String agentId, long version, String basisId, String jobId, long acceptedMs) {}
    int write(A2aAccept q) {
        return db.writeBound("a2a.accept", "tenant text text text text text int text text int", q.tenantId(), q.channelHash(), q.messageId(), q.digest(), q.actor(), q.agentId(), q.version(), q.basisId(), q.jobId(), q.acceptedMs());
    }
    record A2aInboundView(String tenant_id, String channel_hash, String message_id, String digest, String actor, String agent_id, long version, String basis_id, String job_id, long accepted_ms) {}
    private static A2aInboundView decodeA2aInboundView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new A2aInboundView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.text(8), r.text(9), r.integer(10));
    }
    record A2aInbound(String tenantId, String channelHash, String messageId) {}
    A2aInboundView read(A2aInbound q) {
        return db.readBound("a2a.inbound", "tenant text text", A2aStore::decodeA2aInboundView, q.tenantId(), q.channelHash(), q.messageId());
    }
    record A2aByJob(String tenantId, String channelHash, String jobId, String basisId) {}
    A2aInboundView read(A2aByJob q) {
        return db.readBound("a2a.byJob", "tenant text text text", A2aStore::decodeA2aInboundView, q.tenantId(), q.channelHash(), q.jobId(), q.basisId());
    }
    record A2aTasks(String tenantId, String channelHash, String basisId, String jobId, long take) {}
    java.util.List<A2aInboundView> list(A2aTasks q) {
        return db.listBound("a2a.tasks", "tenant text text text limit", A2aStore::decodeA2aInboundView, q.tenantId(), q.channelHash(), q.basisId(), q.jobId(), q.take());
    }
    record A2aBind(String tenantId, String cardId, String spaceId, String connectionId, long connRev, long grantRev, String name, String appVersion, String digest, String contentId, String approvedBy, long createdMs) {}
    int write(A2aBind q) {
        return db.writeBound("a2a.bind", "tenant text text text int int text text text text text int", q.tenantId(), q.cardId(), q.spaceId(), q.connectionId(), q.connRev(), q.grantRev(), q.name(), q.appVersion(), q.digest(), q.contentId(), q.approvedBy(), q.createdMs());
    }
    record A2aCardView(String tenant_id, String card_id, String space_id, String connection_id, long conn_rev, long grant_rev, String name, String app_version, String digest, String content_id, String approved_by, long created_ms) {}
    private static A2aCardView decodeA2aCardView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new A2aCardView(r.text(1), r.text(2), r.text(3), r.text(4), r.integer(5), r.integer(6), r.text(7), r.text(8), r.text(9), r.text(10), r.text(11), r.integer(12));
    }
    record A2aCard(String tenantId, String spaceId, String cardId) {}
    A2aCardView read(A2aCard q) {
        return db.readBound("a2a.card", "tenant text text", A2aStore::decodeA2aCardView, q.tenantId(), q.spaceId(), q.cardId());
    }
    record A2aCards(String tenantId, String spaceId) {}
    java.util.List<A2aCardView> list(A2aCards q) {
        return db.listBound("a2a.cards", "tenant text", A2aStore::decodeA2aCardView, q.tenantId(), q.spaceId());
    }
    record A2aOriginalView(String tenant_id, String delegation_id, String job_id, String step_id, long ordinal, String parent_run, String root_run, String kind, String actor, String target, long version, String basis_id, String request_hash, String message_id, String child_run, String child_space, String state, long created_ms, long deadline_ms) {}
    private static A2aOriginalView decodeA2aOriginalView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new A2aOriginalView(r.text(1), r.text(2), r.optionalText(3), r.text(4), r.integer(5), r.optionalText(6), r.optionalText(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.text(12), r.text(13), r.text(14), r.optionalText(15), r.optionalText(16), r.text(17), r.integer(18), r.integer(19));
    }
    record A2aOriginal(String tenantId, String actor, String stepId, String target, String messageId) {}
    java.util.List<A2aOriginalView> list(A2aOriginal q) {
        return db.listBound("a2a.original", "tenant text text text text", A2aStore::decodeA2aOriginalView, q.tenantId(), q.actor(), q.stepId(), q.target(), q.messageId());
    }
    record A2aUnresolvedView(String step_id, String message_id, String request_hash) {}
    private static A2aUnresolvedView decodeA2aUnresolvedView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new A2aUnresolvedView(r.text(1), r.text(2), r.text(3));
    }
    record A2aUnresolved(String tenantId, String actor, String basisId) {}
    java.util.List<A2aUnresolvedView> list(A2aUnresolved q) {
        return db.listBound("a2a.unresolved", "tenant text text", A2aStore::decodeA2aUnresolvedView, q.tenantId(), q.actor(), q.basisId());
    }
    record A2aGetView(String tenant_id, String delegation_id, String job_id, String step_id, long ordinal, String parent_run, String root_run, String kind, String actor, String target, long version, String basis_id, String request_hash, String message_id, String child_run, String child_space, String state, long created_ms, long deadline_ms, String remote_task, String context_id, String result_id, long revision) implements Projections.Delegation {}
    private static A2aGetView decodeA2aGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new A2aGetView(r.text(1), r.text(2), r.optionalText(3), r.text(4), r.integer(5), r.optionalText(6), r.optionalText(7), r.text(8), r.text(9), r.text(10), r.integer(11), r.text(12), r.text(13), r.text(14), r.optionalText(15), r.optionalText(16), r.text(17), r.integer(18), r.integer(19), r.optionalText(20), r.optionalText(21), r.optionalText(22), r.integer(23));
    }
    record A2aGet(String tenantId, String delegationId) {}
    A2aGetView read(A2aGet q) {
        return db.readBound("a2a.get", "tenant text", A2aStore::decodeA2aGetView, q.tenantId(), q.delegationId());
    }
    record A2aListView(String tenant_id, String delegation_id, String basis_id, String message_id, String state, long created_ms, long priority, long revision) implements Projections.Delegation {}
    private static A2aListView decodeA2aListView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new A2aListView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.integer(6), r.integer(7), r.integer(8));
    }
    record A2aList(long lastPriority, Long beforeMs, String afterId, String card, String message, String tenantId, String spaceId, String actor) {}
    java.util.List<A2aListView> list(A2aList q) {
        return db.listBound("a2a.list", "int int? text? text? text? tenant text text", A2aStore::decodeA2aListView, q.lastPriority(), q.beforeMs(), q.afterId(), q.card(), q.message(), q.tenantId(), q.spaceId(), q.actor());
    }
}
