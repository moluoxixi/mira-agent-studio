package io.mira.platform;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Json;

import java.nio.charset.StandardCharsets;
import java.util.Set;

final class Db03GovernanceOrigins {
    private final Database db;
    private final Db03Access access;
    private final String tenant;

    Db03GovernanceOrigins(Database db, Db03Access access, String tenant) {
        this.db = db;
        this.access = access;
        this.tenant = tenant;
    }

    static boolean allowed(Set<String> rights, String category, ObjectNode source) {
        if (category.startsWith("budget.") && !rights.contains("budget.alerts")) return false;
        if ("meter.pending".equals(category) && !rights.contains("budget.ledger")) return false;
        return !source.has("required") || rights.contains(source.path("required").asText());
    }

    void link(String category, ObjectNode source) {
        if (source.has("meterOrigin") || source.has("jobId") || source.has("unreserved")) return;
        boolean alert = category.startsWith("budget.");
        if (!alert && !category.equals("meter.pending")) return;
        String ref = source.path("origin").textValue();
        var bill =
                db.governance.read(
                        new GovernanceStore.TraceCharge(
                                tenant, alert ? null : ref, alert ? ref : null));
        // A later retry under the same origin must not retroactively fund a rejected request.
        boolean rejected = category.equals("budget.limit") || category.equals("budget.unpriced");
        if (bill == null
                || (alert && !Secrets.hash(tenant, bill.origin_key()).equals(ref))
                || (rejected && bill.reserved_ms() > source.path("occurredMs").asLong(0))) {
            source.put("unreserved", true);
            return;
        }
        String key = bill.origin_key();
        source.put("meterOrigin", key);
        String purpose = bill.purpose();
        if (purpose.startsWith("enterprise.") && key.startsWith("enterprise/")) {
            source.put("required", "enterprise.receipt");
            enterprise(source, key.substring("enterprise/".length()));
        } else if (key.startsWith("delegate-") || purpose.equals("runtime.delegate")) {
            source.put("required", "agents.collab.read");
            delegation(source, key);
        } else if (purpose.startsWith("knowledge.")) {
            source.put("required", "knowledge.citation");
            citation(source, key);
        } else {
            if (purpose.startsWith("model.")) source.put("required", "models.use");
            var owners = db.governance.list(new GovernanceStore.TraceExecutionOwner(tenant, key));
            if (owners.size() == 1) {
                var owner = owners.getFirst();
                source.put("jobId", owner.job_id()).put("attemptId", owner.attempt_id());
            }
        }
    }

    private void enterprise(ObjectNode source, String outboxId) {
        if (!access.config().capabilities().contains("enterprise")) return;
        var out = db.enterprise.read(new EnterpriseStore.EnterpriseBilledCall(tenant, outboxId));
        if (out == null) return;
        var step =
                db.governance.read(
                        new GovernanceStore.TraceToolOwner(tenant, out.call_id(), out.job_id()));
        if (step == null) return;
        source.put("jobId", out.job_id())
                .put("outboxId", outboxId)
                .put("stepId", step.step_id())
                .put("callId", out.call_id());
        String operation = out.operation_id() == null ? step.operation_id() : out.operation_id();
        if (operation != null) source.put("operationId", operation);
        var attempts =
                db.governance.list(
                        new GovernanceStore.TraceSentAttempt(
                                tenant, out.job_id(), out.consumed_ms()));
        if (attempts.size() == 1) source.put("attemptId", attempts.getFirst().attempt_id());
    }

    private void delegation(ObjectNode source, String key) {
        if (!access.config().capabilities().contains("collaboration")) return;
        String id = key.startsWith("delegate-") ? key.substring("delegate-".length()) : null;
        var owners =
                db.collaboration.list(new CollaborationStore.CollabTraceOwners(tenant, id, key));
        if (owners.size() != 1) return;
        var child = owners.getFirst();
        source.put("jobId", child.job_id());
        for (var attempt :
                db.governance.list(new GovernanceStore.TraceAttempts(tenant, child.job_id())))
            if (child.root_run().equals(attempt.run_id()))
                source.put("attemptId", attempt.attempt_id());
    }

    private void citation(ObjectNode source, String key) {
        if (!access.config().capabilities().contains("knowledge")) return;
        // Knowledge can be installed without jobs. Resolve only this use's candidates in batches.
        final int page = 50;
        String after = "";
        String owner = null;
        for (; ; ) {
            var rows = db.knowledge.list(new KnowledgeStore.KbTraceJobs(tenant, key, after, page));
            if (rows.isEmpty()) break;
            var use = rows.getFirst();
            var ids = rows.stream().map(KnowledgeStore.KbTraceJobsView::job_id).toList();
            var jobs =
                    db.governance.list(
                            new GovernanceStore.TraceCitationOwners(
                                    tenant,
                                    use.actor(),
                                    use.space_id(),
                                    new String(Json.bytes(ids), StandardCharsets.UTF_8)));
            if (jobs.size() > 1 || (owner != null && !jobs.isEmpty())) return;
            if (!jobs.isEmpty()) owner = jobs.getFirst().job_id();
            if (rows.size() < page) break;
            after = rows.getLast().job_id();
        }
        if (owner != null) source.put("jobId", owner);
    }
}
