package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.nio.charset.StandardCharsets;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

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
        if ("governance.traceExport".equals(op)) {
            Fields.shape(in, "jobId", "requestId");
            String job = Fields.id(in, "jobId");
            return access.command(
                    actor,
                    op,
                    "governance.export",
                    in,
                    receipt -> {
                        if (!Secrets.digest(trace(actor, job))
                                .equals(Secrets.digest(receipt.path("summary"))))
                            throw conflict();
                    },
                    () -> {
                        ObjectNode body = trace(actor, job);
                        String id = Database.id();
                        changed(
                                db.governance.write(
                                        new GovernanceStore.TraceExport(
                                                actor.tenant(),
                                                id,
                                                actor.actor(),
                                                job,
                                                Secrets.digest(body),
                                                System.currentTimeMillis())));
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

    private List<GovernanceStore.TraceSearchView> pendingJobs(Db03Actor actor, String after) {
        return db.governance.list(
                new GovernanceStore.TracePending(actor.tenant(), actor.actor(), actor.space(), after));
    }

    private ObjectNode search(Db03Actor actor, JsonNode in, boolean pending) {
        String tenant = actor.tenant();
        String user = actor.actor();
        String after = in.has("after") ? Fields.id(in, "after") : "";
        List<GovernanceStore.TraceSearchView> candidates;
        ObjectNode response = object().put("more", false);
        ArrayNode items = response.putArray("items");
        if (pending) {
            Fields.only(in, "after");
            candidates = pendingJobs(actor, after);
        } else {
            Fields.only(in, "kind", "value", "after");
            String kind = Fields.choice(in, "kind", "job", "submission", "basis", "grant", "attempt",
                    "call", "operation", "trace");
            String value = Fields.id(in, "value");
            if ("call".equals(kind) || "operation".equals(kind)) access.require(actor, "enterprise.receipt");
            if ("trace".equals(kind)) {
                access.require(actor, "governance.inspect");
                value = incidentJob(actor, value, access.permissions(actor), new Db03GovernanceOrigins(db, access, tenant));
                if (value == null) return response;
                kind = "job";
            }
            candidates =
                    db.governance.list(
                            new GovernanceStore.TraceSearch(
                                    tenant, user, actor.space(), kind, value, after));
        }
        for (;;) {
            for (var candidate : candidates) {
                try {
                    JobsStore.JobGetView job = jobs.requireJob(actor, candidate.job_id());
                    if (items.size() == 50) return response.put("more", true);
                    items.addObject()
                            .put("jobId", job.job_id())
                            .put("agentId", job.agent_id())
                            .put("version", job.version())
                            .put("state", job.state())
                            .put("updatedMs", job.updated_ms());
                } catch (Failure hidden) {
                    if (hidden.isServerError()) throw hidden;
                }
            }
            if (!pending || candidates.size() < 51) return response;
            // Advance past hidden candidates too. Only a visible extra job sets more.
            candidates = pendingJobs(actor, candidates.getLast().job_id());
        }
    }

    private static ObjectNode record(ArrayNode items, String id, String state) {
        return items.addObject().put("id", id).put("state", state);
    }

    private static ArrayNode section(ArrayNode list, String kind, boolean allowed) {
        return list.addObject().put("kind", kind).put("status", allowed ? "unused" : "restricted").putArray("items");
    }

    private String incidentJob(Db03Actor actor, String trace, Set<String> permissions, Db03GovernanceOrigins origins) {
        GovernanceStore.TraceSourceView entry =
                db.governance.read(
                        new GovernanceStore.TraceSource(actor.tenant(), actor.actor(), trace));
        if (entry == null) return null;
        var context = access.content(actor, "incident.source", entry.source_ref());
        String category = entry.category();
        origins.link(category, context);
        if (!Db03GovernanceOrigins.allowed(permissions, category, context)) return null;
        return context.path("jobId").textValue();
    }

    private ObjectNode trace(Db03Actor actor, String job) {
        var row = jobs.requireJob(actor, job);
        String tenant = actor.tenant();
        var basis = found(db.governance.read(new GovernanceStore.TraceBasis(tenant, job)));
        var result =
                object().put("jobId", job)
                        .put("state", row.state())
                        .put("agentId", row.agent_id())
                        .put("version", row.version())
                        .put("basisId", row.basis_id())
                        .put("submissionId", basis.submission_id())
                        .put("grantId", basis.grant_id())
                        .put("grantRevision", basis.grant_rev())
                        .put("attemptId", row.attempt_id());
        var groups = result.putArray("segments");
        var permissions = access.permissions(actor);
        var installed = access.config().capabilities();
        Set<String> origins = new LinkedHashSet<>();
        Set<String> traces = new LinkedHashSet<>();
        traces.add(Secrets.hash("incident", tenant, "log.gap", job, job));
        var attempts = section(groups, "attempt", true);
        var runs = section(groups, "runtime", true);
        boolean model = permissions.contains("models.use");
        var models = section(groups, "model", model);
        var deliveries = section(groups, "delivery", true);
        for (GovernanceStore.TraceAttemptsView item :
                db.governance.list(new GovernanceStore.TraceAttempts(tenant, job))) {
            String attempt = item.attempt_id();
            record(attempts, attempt, item.state()).put("ordinal", item.attempt_no());
            for (String category : List.of("job.unknown", "job.enterprise_pending"))
                traces.add(Secrets.hash("incident", tenant, category, job, attempt));
            if (item.run_id() != null) {
                record(runs, item.run_id(), item.run_state())
                        .put("related", attempt)
                        .put("atMs", item.started_ms());
                if (item.resource_key() != null) origins.add(item.resource_key());
            }
            if (model && item.origin() != null) {
                var line =
                        record(models, Secrets.hash(tenant, item.origin()), item.model_state())
                                .put("related", attempt)
                                .put("atMs", item.created_ms());
                if (permissions.contains("models.list"))
                    line.put("kind", item.model_id()).put("version", item.model_ver());
                origins.add(item.origin());
            }
            if (item.phase() != null)
                record(deliveries, attempt, item.phase()).put("atMs", item.updated_ms());
        }
        boolean knowledge = installed.contains("knowledge");
        boolean citations = permissions.contains("knowledge.citation");
        var sources = section(groups, "knowledge", !knowledge || citations);
        if (knowledge && citations) {
            for (KnowledgeStore.KbChatSourcesView citation :
                    db.knowledge.list(
                            new KnowledgeStore.KbChatSources(tenant, json(List.of(job))))) {
                String id = citation.citation_id();
                var use =
                        db.knowledge.read(
                                new KnowledgeStore.KbCite(
                                        tenant, id, actor.actor(), actor.space()));
                if (use == null) {
                    record(sources, id, "unknown");
                    continue;
                }
                record(sources, id, use.state())
                        .put("version", use.revision())
                        .put("related", Secrets.hash(tenant, use.use_id()))
                        .put("atMs", use.created_ms());
                origins.add(use.use_id());
            }
        }
        boolean enterprise = installed.contains("enterprise");
        boolean receipts = permissions.contains("enterprise.receipt");
        var calls = section(groups, "mcp", !enterprise || receipts);
        if (enterprise && receipts) {
            for (var step : db.governance.list(new GovernanceStore.TraceSteps(tenant, job))) {
                String call = step.call_id();
                if (call == null) continue;
                var source = db.enterprise.read(new EnterpriseStore.EnterpriseCall(tenant, call));
                if (source == null || !job.equals(source.job_id())) {
                    record(calls, call, "unknown");
                    continue;
                }
                var line = record(calls, call, step.state()).put("kind", step.step_id());
                if (step.operation_id() != null) line.put("related", step.operation_id());
                var sent = db.enterprise.read(new EnterpriseStore.EnterpriseConsumed(tenant, call));
                if (sent != null) {
                    line.put("atMs", sent.consumed_ms());
                    origins.add("enterprise/" + sent.outbox_id());
                }
            }
        }
        boolean collab = installed.contains("collaboration");
        boolean readChildren = permissions.contains("agents.collab.read");
        var children = section(groups, "collaboration", !collab || readChildren);
        if (collab && readChildren) {
            for (var child :
                    db.collaboration.list(new CollaborationStore.CollabItems(tenant, job))) {
                String id = child.delegation_id();
                record(children, id, child.state())
                        .put("kind", child.step_id())
                        .put("version", child.version())
                        .put("atMs", child.created_ms());
                origins.add("delegate-" + id);
                if (child.child_run() != null) origins.add(child.child_run());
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
            BudgetStore.BudgetCallView cost =
                    db.budget.read(new BudgetStore.BudgetCall(tenant, origin));
            if (cost == null) continue;
            var line =
                    record(charges, reference, cost.state())
                            .put("kind", cost.purpose())
                            .put("maximumE8", cost.max_e8())
                            .put("atMs", cost.reserved_ms());
            if (cost.amount_e8() != null) line.put("actualE8", cost.amount_e8());
        }
        if (permissions.contains("budget.alerts") && !references.isEmpty()) {
            for (var alert :
                    db.governance.list(new GovernanceStore.TraceAlerts(tenant, json(references))))
                traces.add(
                        Secrets.hash(
                                "incident",
                                tenant,
                                "budget." + alert.kind(),
                                alert.alert_id(),
                                alert.origin_ref()));
        }
        boolean inspect = permissions.contains("governance.inspect");
        boolean list = inspect && permissions.contains("notices.list");
        var incidents = section(groups, "incident", inspect);
        var notices = section(groups, "notice", list);
        var links = new Db03GovernanceOrigins(db, access, tenant);
        if (inspect)
            for (var incident :
                    db.governance.list(
                            new GovernanceStore.TraceIncidents(
                                    tenant, actor.actor(), json(traces)))) {
                String category = incident.category();
                if ((category.startsWith("budget.") || "meter.pending".equals(category))
                        && !job.equals(incidentJob(actor, incident.trace_id(), permissions, links)))
                    continue;
                String id = incident.incident_id();
                record(incidents, id, incident.state())
                        .put("related", incident.trace_id())
                        .put("kind", incident.category())
                        .put("atMs", incident.occurred_ms());
            if (!list) continue;
                for (var notice :
                        db.governance.list(
                                new GovernanceStore.TraceNotices(tenant, id, actor.actor()))) {
                    String noticeId = notice.notice_id();
                    String state = notice.seen_ms() == null ? "unread" : "read";
                    record(notices, noticeId, state)
                            .put("kind", "inbox")
                            .put("related", id)
                            .put("atMs", notice.created_ms());
                if (permissions.contains("notices.receipt")) {
                        if (notice.inbox_state() != null)
                            record(notices, noticeId, notice.inbox_state())
                                    .put("kind", "reminder")
                                    .put("related", id);
                        if (notice.external_state() != null)
                            record(notices, noticeId, notice.external_state())
                                    .put("kind", "enterprise")
                                    .put("related", id);
                }
            }
        }
        for (JsonNode group : groups) if (!group.path("items").isEmpty()) ((ObjectNode) group).put("status", "included");
        return result;
    }
}
