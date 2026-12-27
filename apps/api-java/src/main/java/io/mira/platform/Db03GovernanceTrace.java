package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;

import java.nio.charset.StandardCharsets;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;

/** The job owner may follow references. No segment grants an additional business permission. */
final class Db03GovernanceTrace {
    private final Database db;
    private final Db03Access access;
    private final Db03Jobs jobs;

    Db03GovernanceTrace(Database db, Db03Access access, Db03Jobs jobs) {
        this.db = db;
        this.access = access;
        this.jobs = jobs;
    }

    Object handle(Db03Actor actor, String op, JsonNode in) {
        if (op.equals("governance.traceExport")) {
            Fields.shape(in, "jobId", "requestId");
            String job = Fields.id(in, "jobId");
            return access.command(actor, op, "governance.export", in, receipt -> {
                if (!Db03Access.digest(trace(actor, job)).equals(Db03Access.digest(receipt.path("summary")))) throw conflict();
            }, () -> {
                ObjectNode body = trace(actor, job);
                String id = Database.id();
                changed(db.update("trace.export", actor.tenant(), id, actor.actor(), job, Db03Access.digest(body),
                        System.currentTimeMillis()));
                return object().put("exportId", id).set("summary", body);
            });
        }
        return db.transaction(() -> {
            access.require(actor, "jobs.read");
            if ("governance.trace".equals(op)) {
                Fields.shape(in, "jobId");
                return trace(actor, Fields.id(in, "jobId"));
            }
            return search(actor, in, "notices.tasks".equals(op));
        });
    }

    private static String json(Object value) {
        return new String(Json.bytes(value), StandardCharsets.UTF_8);
    }

    private ObjectNode search(Db03Actor actor, JsonNode in, boolean pending) {
        String tenant = actor.tenant(), user = actor.actor();
        String after = in.has("after") ? Fields.id(in, "after") : "";
        List<Row> candidates;
        ObjectNode response = object().put("more", false);
        ArrayNode items = response.putArray("items");
        if (pending) {
            DomainInput.only(in, "after");
            candidates = db.all("trace.pending", tenant, user, actor.space(), after);
        } else {
            DomainInput.only(in, "kind", "value", "after");
            String kind = DomainInput.choice(in, "kind", "job", "submission", "basis", "grant", "attempt",
                    "call", "operation", "trace");
            String value = Fields.id(in, "value");
            if (kind.equals("call") || kind.equals("operation")) access.require(actor, "enterprise.receipt");
            if (kind.equals("trace")) {
                access.require(actor, "governance.inspect");
                value = incidentJob(actor, value, access.permissions(actor), new Db03GovernanceOrigins(db, access, tenant));
                if (value == null) return response;
                kind = "job";
            }
            candidates = db.all("trace.search", tenant, user, actor.space(), kind, value, after);
        }
        for (var candidate : candidates) {
            try {
                Row job = jobs.requireJob(actor, candidate.text("job_id"));
                if (items.size() == 50) return response.put("more", true);
                items.addObject().put("jobId", job.text("job_id")).put("agentId", job.text("agent_id"))
                        .put("version", job.number("version")).put("state", job.text("state"))
                        .put("updatedMs", job.number("updated_ms"));
            } catch (Failure hidden) {
                if (hidden.status >= 500) throw hidden;
            }
        }
        return response;
    }

    private static ObjectNode record(ArrayNode items, String id, String state) {
        return items.addObject().put("id", id).put("state", state);
    }

    private static ArrayNode section(ArrayNode list, String kind, boolean allowed) {
        return list.addObject().put("kind", kind).put("status", allowed ? "unused" : "restricted").putArray("items");
    }

    private String incidentJob(Db03Actor actor, String trace, Set<String> permissions, Db03GovernanceOrigins origins) {
        Row entry = db.one("trace.source", actor.tenant(), actor.actor(), trace);
        if (entry == null) return null;
        var context = access.content(actor, "incident.source", entry.text("source_ref"));
        String category = entry.text("category");
        origins.link(category, context);
        if (!Db03GovernanceOrigins.allowed(permissions, category, context)) return null;
        return context.path("jobId").textValue();
    }

    private ObjectNode trace(Db03Actor actor, String job) {
        var row = jobs.requireJob(actor, job);
        String tenant = actor.tenant();
        var basis = found(db.one("trace.basis", tenant, job));
        var result = object().put("jobId", job).put("state", row.text("state")).put("agentId", row.text("agent_id"))
                .put("version", row.number("version")).put("basisId", row.text("basis_id"))
                .put("submissionId", basis.text("submission_id")).put("grantId", basis.text("grant_id"))
                .put("grantRevision", basis.number("grant_rev")).put("attemptId", row.text("attempt_id"));
        var groups = result.putArray("segments");
        var permissions = access.permissions(actor);
        var installed = access.config().capabilities();
        Set<String> origins = new LinkedHashSet<>(), traces = new LinkedHashSet<>();
        traces.add(Secrets.hash("incident", tenant, "log.gap", job, job));
        var attempts = section(groups, "attempt", true);
        var runs = section(groups, "runtime", true);
        boolean model = permissions.contains("models.use");
        var models = section(groups, "model", model);
        var deliveries = section(groups, "delivery", true);
        for (Row item : db.all("trace.attempts", tenant, job)) {
            String attempt = item.text("attempt_id");
            record(attempts, attempt, item.text("state")).put("ordinal", item.number("attempt_no"));
            for (String category : List.of("job.unknown", "job.enterprise_pending"))
                traces.add(Secrets.hash("incident", tenant, category, job, attempt));
            if (item.text("run_id") != null) {
                record(runs, item.text("run_id"), item.text("run_state"))
                        .put("related", attempt).put("atMs", item.number("started_ms"));
                if (item.text("resource_key") != null) origins.add(item.text("resource_key"));
            }
            if (model && item.text("origin") != null) {
                var line = record(models, Secrets.hash(tenant, item.text("origin")), item.text("model_state"))
                        .put("related", attempt).put("atMs", item.number("created_ms"));
                if (permissions.contains("models.list"))
                    line.put("kind", item.text("model_id")).put("version", item.number("model_ver"));
                origins.add(item.text("origin"));
            }
            if (item.text("phase") != null)
                record(deliveries, attempt, item.text("phase")).put("atMs", item.number("updated_ms"));
        }
        boolean knowledge = installed.contains("knowledge");
        boolean citations = permissions.contains("knowledge.citation");
        var sources = section(groups, "knowledge", !knowledge || citations);
        if (knowledge && citations) {
            for (Row citation : db.all("kb.chatSources", tenant, json(List.of(job)))) {
                String id = citation.text("citation_id");
                var use = db.one("kb.cite", tenant, id, actor.actor(), actor.space());
                if (use == null) {
                    record(sources, id, "unknown");
                    continue;
                }
                record(sources, id, use.text("state")).put("version", use.number("revision"))
                        .put("related", Secrets.hash(tenant, use.text("use_id"))).put("atMs", use.number("created_ms"));
                origins.add(use.text("use_id"));
            }
        }
        boolean enterprise = installed.contains("enterprise");
        boolean receipts = permissions.contains("enterprise.receipt");
        var calls = section(groups, "mcp", !enterprise || receipts);
        if (enterprise && receipts) {
            for (var step : db.all("trace.steps", tenant, job)) {
                String call = step.text("call_id");
                if (call == null) continue;
                var source = db.one("enterprise.call", tenant, call);
                if (source == null || !job.equals(source.text("job_id"))) {
                    record(calls, call, "unknown");
                    continue;
                }
                var line = record(calls, call, step.text("state")).put("kind", step.text("step_id"));
                if (step.text("operation_id") != null) line.put("related", step.text("operation_id"));
                var sent = db.one("enterprise.consumed", tenant, call);
                if (sent != null) {
                    line.put("atMs", sent.number("consumed_ms"));
                    origins.add("enterprise/" + sent.text("outbox_id"));
                }
            }
        }
        boolean collab = installed.contains("collaboration");
        boolean readChildren = permissions.contains("agents.collab.read");
        var children = section(groups, "collaboration", !collab || readChildren);
        if (collab && readChildren) {
            for (var child : db.all("collab.items", tenant, job)) {
                String id = child.text("delegation_id");
                record(children, id, child.text("state")).put("kind", child.text("step_id"))
                        .put("version", child.number("version")).put("atMs", child.number("created_ms"));
                origins.add("delegate-" + id);
                if (child.text("child_run") != null) origins.add(child.text("child_run"));
            }
        }
        boolean ledger = permissions.contains("budget.ledger");
        var charges = section(groups, "billing", ledger);
        Set<String> references = new LinkedHashSet<>();
        for (String origin : origins) {
            String reference = Secrets.hash(tenant, origin);
            references.add(reference);
            if (!ledger) continue;
            traces.add(Secrets.hash("incident", tenant, "meter.pending", origin, origin));
            Row cost = db.one("budget.call", tenant, origin);
            if (cost == null) continue;
            var line = record(charges, reference, cost.text("state")).put("kind", cost.text("purpose"))
                    .put("maximumE8", cost.number("max_e8")).put("atMs", cost.number("reserved_ms"));
            if (cost.fields().get("amount_e8") != null) line.put("actualE8", cost.number("amount_e8"));
        }
        if (permissions.contains("budget.alerts") && !references.isEmpty()) {
            for (var alert : db.all("trace.alerts", tenant, json(references)))
                traces.add(Secrets.hash("incident", tenant, "budget." + alert.text("kind"),
                        alert.text("alert_id"), alert.text("origin_ref")));
        }
        boolean inspect = permissions.contains("governance.inspect");
        boolean list = inspect && permissions.contains("notices.list");
        var incidents = section(groups, "incident", inspect);
        var notices = section(groups, "notice", list);
        var links = new Db03GovernanceOrigins(db, access, tenant);
        if (inspect) for (var incident : db.all("trace.incidents", tenant, actor.actor(), json(traces))) {
            String category = incident.text("category");
            if ((category.startsWith("budget.") || category.equals("meter.pending"))
                    && !job.equals(incidentJob(actor, incident.text("trace_id"), permissions, links))) continue;
            String id = incident.text("incident_id");
            record(incidents, id, incident.text("state")).put("related", incident.text("trace_id"))
                    .put("kind", incident.text("category")).put("atMs", incident.number("occurred_ms"));
            if (!list) continue;
            for (var notice : db.all("trace.notices", tenant, id, actor.actor())) {
                String noticeId = notice.text("notice_id");
                String state = notice.fields().get("seen_ms") == null ? "unread" : "read";
                record(notices, noticeId, state).put("kind", "inbox").put("related", id)
                        .put("atMs", notice.number("created_ms"));
                if (permissions.contains("notices.receipt")) {
                    if (notice.text("inbox_state") != null)
                        record(notices, noticeId, notice.text("inbox_state")).put("kind", "reminder").put("related", id);
                    if (notice.text("external_state") != null)
                        record(notices, noticeId, notice.text("external_state")).put("kind", "enterprise").put("related", id);
                }
            }
        }
        for (JsonNode group : groups) if (!group.path("items").isEmpty()) ((ObjectNode) group).put("status", "included");
        return result;
    }
}
