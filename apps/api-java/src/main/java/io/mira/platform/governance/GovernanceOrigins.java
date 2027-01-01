package io.mira.platform.governance;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Json;

import java.nio.charset.StandardCharsets;
import java.util.Set;

final class GovernanceOrigins {
    private final TraceSources audit;
    private final GovernanceStore governanceStore;
    private final Database db;
    private final Access access;
    private final String tenant;

    GovernanceOrigins(Database db, Access access, String tenant, TraceSources audit) {
        this.audit = audit;
        this.db = db;
        this.governanceStore = new GovernanceStore(this.db);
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
        if (!alert && !"meter.pending".equals(category)) return;
        String ref = source.path("origin").textValue();
        var bill =
                governanceStore.read(
                        new GovernanceStore.TraceCharge(
                                tenant, alert ? null : ref, alert ? ref : null));
        // A later retry under the same origin must not retroactively fund a rejected request.
        boolean rejected = "budget.limit".equals(category) || "budget.unpriced".equals(category);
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
        } else if (key.startsWith("delegate-") || "runtime.delegate".equals(purpose)) {
            source.put("required", "agents.collab.read");
            delegation(source, key);
        } else if (purpose.startsWith("knowledge.")) {
            source.put("required", "knowledge.citation");
            citation(source, key);
        } else {
            if (purpose.startsWith("model.")) source.put("required", "models.use");
            var owners = governanceStore.list(new GovernanceStore.TraceExecutionOwner(tenant, key));
            if (owners.size() == 1) {
                var owner = owners.getFirst();
                source.put("jobId", owner.job_id()).put("attemptId", owner.attempt_id());
            }
        }
    }

    private void enterprise(ObjectNode source, String outboxId) {
        if (!access.config().capabilities().contains("enterprise")) return;
        var out = audit.enterprise().billed(tenant, outboxId);
        if (out == null) return;
        var step =
                governanceStore.read(
                        new GovernanceStore.TraceToolOwner(tenant, out.call_id(), out.job_id()));
        if (step == null) return;
        source.put("jobId", out.job_id())
                .put("outboxId", outboxId)
                .put("stepId", step.step_id())
                .put("callId", out.call_id());
        String operation = out.operation_id() == null ? step.operation_id() : out.operation_id();
        if (operation != null) source.put("operationId", operation);
        var attempts =
                governanceStore.list(
                        new GovernanceStore.TraceSentAttempt(
                                tenant, out.job_id(), out.consumed_ms()));
        if (attempts.size() == 1) source.put("attemptId", attempts.getFirst().attempt_id());
    }

    private void delegation(ObjectNode source, String key) {
        if (!access.config().capabilities().contains("collaboration")) return;
        String id = key.startsWith("delegate-") ? key.substring("delegate-".length()) : null;
        var owners = audit.collaboration().originOwners(tenant, id, key);
        if (owners.size() != 1) return;
        var child = owners.getFirst();
        source.put("jobId", child.job_id());
        for (var attempt :
                governanceStore.list(new GovernanceStore.TraceAttempts(tenant, child.job_id())))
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
            var rows = audit.knowledge().traceJobs(tenant, key, after, page);
            if (rows.isEmpty()) break;
            var use = rows.getFirst();
            var ids = rows.stream().map(Projections.KbTraceJobsView::job_id).toList();
            var jobs =
                    governanceStore.list(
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
