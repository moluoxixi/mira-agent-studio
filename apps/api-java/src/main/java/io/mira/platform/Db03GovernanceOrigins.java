package io.mira.platform;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Bind alerts only to recorded charges. This index belongs to one tenant and one transaction. */
final class Db03GovernanceOrigins {
    private final Database db;
    private final Db03Access access;
    private final String tenant;
    private Map<String, String> origins;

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

    private String find(String reference) {
        if (origins == null) {
            origins = new HashMap<>();
            for (Row row : db.all("trace.origins", tenant)) {
                String key = row.text("origin_key");
                origins.put(Secrets.hash(tenant, key), key);
            }
        }
        return origins.get(reference);
    }

    void link(String category, ObjectNode source) {
        if (source.has("meterOrigin") || source.has("jobId") || source.has("unreserved")) return;
        String key = source.path("origin").textValue();
        if (category.startsWith("budget.")) key = find(key);
        else if (!category.equals("meter.pending")) return;
        // A later retry under the same origin must not retroactively fund a rejected request.
        var bill = key == null ? null : db.one("budget.call", tenant, key);
        boolean rejected = category.equals("budget.limit") || category.equals("budget.unpriced");
        if (bill == null || (rejected && bill.number("reserved_ms") > source.path("occurredMs").asLong(0))) {
            source.put("unreserved", true);
            return;
        }
        source.put("meterOrigin", key);
        String purpose = bill.text("purpose");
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
            var owners = db.all("trace.executionOwner", tenant, key);
            if (owners.size() == 1) {
                var owner = owners.getFirst();
                source.put("jobId", owner.text("job_id")).put("attemptId", owner.text("attempt_id"));
            }
        }
    }

    private void enterprise(ObjectNode source, String outboxId) {
        if (!access.config().capabilities().contains("enterprise")) return;
        for (var step : db.all("trace.toolOwners", tenant)) {
            String call = step.text("call_id");
            var out = db.one("enterprise.lookup", tenant, outboxId, call);
            if (out == null || out.fields().get("consumed_ms") == null) continue;
            String job = step.text("job_id");
            var original = db.one("enterprise.call", tenant, call);
            if (original == null || !job.equals(original.text("job_id"))) continue;
            source.put("jobId", job).put("outboxId", outboxId).put("stepId", step.text("step_id"))
                    .put("callId", call);
            String operation = out.text("operation_id");
            if (operation == null) operation = step.text("operation_id");
            if (operation != null) source.put("operationId", operation);
            var attempts = db.all("trace.sentAttempt", tenant, job, out.number("consumed_ms"));
            if (attempts.size() == 1) source.put("attemptId", attempts.getFirst().text("attempt_id"));
            return;
        }
    }

    private void delegation(ObjectNode source, String key) {
        if (!access.config().capabilities().contains("collaboration")) return;
        for (var job : db.all("trace.candidateJobs", tenant)) {
            String id = job.text("job_id");
            for (var child : db.all("collab.items", tenant, id)) {
                if (!key.equals("delegate-" + child.text("delegation_id")) && !key.equals(child.text("child_run"))) continue;
                source.put("jobId", id);
                for (var attempt : db.all("trace.attempts", tenant, id))
                    if (child.text("root_run").equals(attempt.text("run_id")))
                        source.put("attemptId", attempt.text("attempt_id"));
                return;
            }
        }
    }

    private void citation(ObjectNode source, String key) {
        if (!access.config().capabilities().contains("knowledge")) return;
        String owner = null;
        for (var job : db.all("trace.candidateJobs", tenant)) {
            String id = job.text("job_id");
            String selected = new String(Json.bytes(List.of(id)), StandardCharsets.UTF_8);
            for (var citation : db.all("kb.chatSources", tenant, selected)) {
                var use = db.one("kb.cite", tenant, citation.text("citation_id"), job.text("actor"), job.text("space_id"));
                if (use == null || !key.equals(use.text("use_id"))) continue;
                if (owner != null && !owner.equals(id)) return;
                owner = id;
            }
        }
        if (owner != null) source.put("jobId", owner);
    }

}
