package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;

/** Incidents carry a correlation id. Resolving one never changes a job, a bill or an external receipt. */
final class Db03GovernanceLog {
    private final Database db;
    private final Db03Access access;
    private final Db03Jobs jobs;

    Db03GovernanceLog(Database db, Db03Access access, Db03Jobs jobs) {
        this.db = db;
        this.access = access;
        this.jobs = jobs;
    }

    Object handle(Db03Actor actor, String operation, JsonNode input) {
        if (operation.equals("log.read") || operation.equals("governance.list") || operation.equals("governance.inspect")
                || operation.equals("notices.list") || operation.equals("notices.settings")
                || operation.equals("notices.receipt")) {
            return db.transaction(() -> {
                access.require(actor, operation);
                return read(actor, operation, input);
            });
        }
        String action = operation.equals("log.exportReceipt") ? "log.export" : operation;
        return access.command(actor, action, action, input, () -> {
            if (input.has("noticeId")) notice(actor, Fields.id(input, "noticeId"), operation.equals("notices.send"));
            if (operation.equals("governance.export")) incident(actor, input);
            if (action.equals("log.export")) systemEvents(actor, input);
        }, () -> switch (operation) {
            case "log.exportReceipt" -> {
                access.require(actor, "log.read");
                throw Failure.invisible();
            }
            case "log.export" -> Map.of("exportId", Database.id(), "items", systemEvents(actor, input));
            case "governance.scan" -> scan(actor, input);
            case "governance.assign", "governance.resolve", "governance.export" -> decide(actor, operation, input);
            case "notices.route", "notices.consent" -> configure(actor, operation, input);
            case "notices.open", "notices.send" -> deliver(actor, operation, input);
            default -> throw Failure.invisible();
        });
    }

    private List<Map<String, Object>> systemEvents(Db03Actor actor, JsonNode input) {
        access.require(actor, "log.read");
        Fields.shape(input, "requestId", "traceIds");
        var ids = DomainInput.ids(input, "traceIds", 100);
        if (ids.isEmpty()) throw Failure.invalid();
        return ids.stream().map(id -> found(db.one("log.export", actor.tenant(), id)).fields()).toList();
    }

    private Object read(Db03Actor actor, String operation, JsonNode in) {
        String tenant = actor.tenant();
        return switch (operation) {
            case "log.read" -> Map.of("items", access.history(operation, tenant, in, row -> row.text("traceId"))
                    .stream().map(Database.Row::fields).toList());
            case "governance.list" -> {
                DomainInput.only(in, "after");
                String after = in.has("after") ? Fields.id(in, "after") : "";
                yield Map.of("items", db.all("governance.list", tenant, actor.actor(), after).stream()
                        .map(Database.Row::fields).toList());
            }
            case "governance.inspect" -> {
                Fields.shape(in, "incidentId");
                var row = incident(actor, in);
                var result = summary(row);
                var history = db.all("governance.facts", tenant, row.text("incident_id"));
                var facts = result.putArray("facts");
                for (var fact : history)
                    facts.addObject().put("revision", fact.number("revision")).put("decision", fact.text("decision"))
                            .put("occurredMs", fact.number("occurredMs"));
                var source = access.content(actor, "incident.source", row.text("source_ref"));
                var permissions = access.permissions(actor);
                var review = review(actor, history);
                result.put("independentReviewRequired", review.independent());
                var decisions = result.putArray("allowedDecisions");
                if (!row.text("state").equals("resolved") && permissions.contains("governance.resolve"))
                    review.allowed().forEach(decisions::add);
                String category = row.text("category");
                new Db03GovernanceOrigins(db, access, tenant).link(category, source);
                if (!Db03GovernanceOrigins.allowed(permissions, category, source)) yield result;
                boolean ledger = permissions.contains("budget.ledger");
                if (row.text("category").startsWith("budget.") && permissions.contains("budget.alerts")) {
                    result.put("alertId", source.get("source").textValue())
                            .put("reference", source.get("origin").textValue());
                }
                boolean metered = source.has("meterOrigin");
                if (ledger && metered) charge(result, tenant, source.path("meterOrigin").textValue());
                if (source.has("jobId")) {
                    Database.Row job;
                    try {
                        job = jobs.requireJob(actor, source.get("jobId").textValue());
                    } catch (Failure denied) {
                        if (denied.status >= 500) throw denied;
                        yield result;
                    }
                    result.put("jobId", job.text("job_id")).put("version", job.number("version"))
                            .put("jobState", job.text("state"));
                    var submission = db.one("trace.basis", tenant, job.text("job_id"));
                    if (submission != null) result.put("submissionId", submission.text("submission_id"));
                    if (metered && permissions.contains("enterprise.receipt")
                            && access.config().capabilities().contains("enterprise")) business(result, tenant, source, false);
                    // Older job alerts recorded the attempt as origin. A log gap's origin is only the job.
                    String attempt = source.path("attemptId").textValue();
                    if (attempt == null && row.text("category").startsWith("job."))
                        attempt = source.path("origin").textValue();
                    if (attempt == null || db.one("job.execution", tenant, job.text("job_id"), attempt) == null)
                        yield result;
                    result.put("attemptId", attempt);
                    if (ledger && !metered) charge(result, tenant, "job-" + attempt);
                    if (!metered && permissions.contains("enterprise.receipt") && access.config().capabilities().contains("enterprise"))
                        business(result, tenant, source, ledger);
                }
                yield result;
            }
            case "notices.list" -> {
                access.require(actor, "governance.inspect");
                DomainInput.only(in, "before", "after");
                if (in.has("before") != in.has("after")) throw Failure.invalid();
                Long before = in.has("before") ? Fields.positive(in, "before") : null;
                String after = in.has("after") ? Fields.id(in, "after") : "";
                yield Map.of("items", db.all("notices.list", before, after, tenant, actor.actor(), System.currentTimeMillis())
                        .stream().map(Database.Row::fields).toList());
            }
            case "notices.settings" -> {
                Fields.shape(in);
                var settings = db.one("notices.settings", actor.actor(), tenant);
                yield settings == null ? Map.of("enabled", 0, "revision", 0,
                        "consent", 0, "consentRevision", 0) : settings.fields();
            }
            case "notices.receipt" -> {
                Fields.shape(in, "noticeId");
                String id = Fields.id(in, "noticeId");
                notice(actor, id, false);
                yield found(db.one("notices.receipt", tenant, id)).fields();
            }
            default -> throw Failure.invisible();
        };
    }

    private void pinJob(ObjectNode context, String tenant, String job, String attempt) {
        context.put("jobId", job);
        var current = db.one("job.get", tenant, job);
        if (current == null) return;
        if (attempt == null) attempt = current.text("attempt_id");
        context.put("attemptId", attempt);
        if (!access.config().capabilities().contains("enterprise") || !attempt.equals(current.text("attempt_id")))
            return;
        var step = db.one("job.purchase", tenant, job);
        if (step == null) step = db.one("job.stepInfo", tenant, job, "tool");
        if (step == null || step.text("call_id") == null) return;
        String call = step.text("call_id");
        context.put("stepId", step.text("step_id")).put("callId", call);
        if (step.text("operation_id") != null) context.put("operationId", step.text("operation_id"));
        var sent = db.one("enterprise.consumed", tenant, call);
        if (sent != null) context.put("outboxId", sent.text("outbox_id"));
    }

    private void business(ObjectNode result, String tenant, JsonNode context, boolean ledger) {
        String call = context.path("callId").textValue();
        if (call == null) return;
        var original = db.one("enterprise.call", tenant, call);
        if (original == null || !context.path("jobId").textValue().equals(original.text("job_id"))) return;
        result.put("callId", call).put("stepId", context.path("stepId").textValue());
        if (context.has("operationId")) result.put("operationId", context.get("operationId").textValue());
        if (ledger && context.has("outboxId")) {
            String outbox = context.get("outboxId").textValue();
            if (db.one("enterprise.lookup", tenant, outbox, call) != null)
                charge(result, tenant, "enterprise/" + outbox);
        }
    }

    private void charge(ObjectNode result, String tenant, String origin) {
        var row = db.one("budget.call", tenant, origin);
        if (row == null) return;
        var item = result.withArray("charges").addObject().put("reference", Secrets.hash(tenant, origin))
                .put("purpose", row.text("purpose")).put("priceRevision", row.number("price_rev"))
                .put("state", row.text("state")).put("maximumE8", row.number("max_e8"));
        if (row.fields().get("revision") != null) item.put("actualE8", row.number("amount_e8"));
    }

    private Database.Row incident(Db03Actor actor, JsonNode in) {
        access.require(actor, "governance.inspect");
        return found(db.one("governance.incident", actor.tenant(), Fields.id(in, "incidentId"), actor.actor()));
    }

    private static ObjectNode summary(Database.Row row) {
        var body = object().put("incidentId", row.text("incident_id")).put("revision", row.number("revision"))
                .put("state", row.text("state")).put("traceId", row.text("trace_id"))
                .put("category", row.text("category")).put("occurredMs", row.number("occurred_ms"));
        if (row.fields().get("expected_count") != null)
            body.put("expected", row.number("expected_count")).put("observed", row.number("observed_count"));
        return body;
    }

    private void notifyOwner(String tenant, String id, long revision, String recipient, long now) {
        changed(db.update("notices.intent", tenant, Database.id(), recipient, id, revision, now, now + 2_592_000_000L));
    }

    private Object scan(Db03Actor actor, JsonNode input) {
        Fields.shape(input, "requestId");
        access.require(actor, "governance.inspect");
        String tenant = actor.tenant();
        String batch = Database.id();
        long now = System.currentTimeMillis();
        int created = 0;
        db.update("governance.policy", tenant);
        changed(db.update("governance.batch", tenant, batch, now, actor.actor()));
        var origins = new Db03GovernanceOrigins(db, access, tenant);
        for (var signal : db.all("governance.scan", tenant, now - 60_000L)) {
            String category = signal.text("category");
            String source = signal.text("source");
            String trace = Secrets.hash("incident", tenant, category, source, signal.text("origin"));
            if (db.update("governance.event", tenant, batch, trace, category, signal.number("occurred")) == 0)
                continue;
            String id = Database.id();
            String impact = Database.id();
            var context = object().put("source", source).put("origin", signal.text("origin"))
                    .put("occurredMs", signal.number("occurred"));
            origins.link(category, context);
            if (category.startsWith("job.") || category.equals("log.gap"))
                pinJob(context, tenant, source, category.equals("log.gap") ? null : signal.text("origin"));
            if (category.equals("log.gap"))
                changed(db.update("governance.gap", tenant, trace, signal.number("expected"), signal.number("observed")));
            String ref = access.putContent(actor, "incident.source", context);
            changed(db.update("governance.impact", tenant, impact, trace, ref));
            changed(db.update("governance.open", tenant, id, impact, actor.actor(), now));
            changed(db.update("governance.fact", tenant, id, 1, actor.actor(), "detected", now));
            notifyOwner(tenant, id, 1, actor.actor(), now);
            created++;
        }
        changed(db.update("governance.cursor", tenant, now, batch));
        return Map.of("created", created, "batchId", batch, "scannedAt", now);
    }

    private record Review(List<String> allowed, boolean independent) {}

    // Handovers only change ownership. A pending repair still needs an independent review.
    private Review review(Db03Actor actor, List<Database.Row> history) {
        String stage = "detected";
        boolean repaired = false;
        String pendingRepair = null;
        for (var fact : history) {
            String decision = fact.text("decision");
            if (decision.equals("assigned")) continue;
            stage = decision;
            if (decision.equals("reviewed")) pendingRepair = null;
            if (decision.equals("remediated")) {
                repaired = true;
                pendingRepair = fact.text("actor");
            }
        }
        boolean ownRepair = pendingRepair != null && (actor.actor().equals(pendingRepair)
                || (access.knownHuman(actor.tenant(), pendingRepair)
                && access.person(actor.tenant(), pendingRepair).equals(access.person(actor.tenant(), actor.actor()))));
        var allowed = new ArrayList<String>();
        boolean reviewed = stage.equals("reviewed") || stage.equals("restored");
        if (!reviewed && !ownRepair) allowed.add("reviewed");
        if (!stage.equals("follow_up")) allowed.add("follow_up");
        if (pendingRepair == null) allowed.add("remediated");
        if (stage.equals("reviewed")) allowed.add("restored");
        if (reviewed) allowed.add("closed");
        if (!repaired && !stage.equals("restored")) allowed.add("false_positive");
        return new Review(allowed, ownRepair);
    }

    private Object decide(Db03Actor actor, String op, JsonNode input) {
        String tenant = actor.tenant();
        var row = incident(actor, input);
        String id = row.text("incident_id");
        long now = System.currentTimeMillis();
        if (op.equals("governance.export")) {
            Fields.shape(input, "requestId", "incidentId");
            String export = Database.id();
            var body = summary(row);
            String content = access.putContent(actor, "governance.export", body);
            changed(db.update("governance.export", tenant, export, actor.actor(), id, content, now, now + 900_000));
            return Map.of("exportId", export, "summary", body);
        }
        long revision = Fields.positive(input, "expectedRevision");
        if (revision != row.number("revision") || row.text("state").equals("resolved")) throw conflict();
        String recipient = actor.actor();
        String state;
        String decision;
        if (op.equals("governance.assign")) {
            Fields.shape(input, "requestId", "incidentId", "expectedRevision", "toMember");
            recipient = Fields.id(input, "toMember");
            if (!access.eligible(tenant, recipient, "governance.inspect")
                    || !access.eligible(tenant, recipient, "governance.resolve")) throw Failure.forbidden();
            access.handover(actor, "incident", id, actor.actor(), recipient, revision + 1, Fields.id(input, "requestId"));
            state = "assigned";
            decision = "assigned";
        } else {
            Fields.shape(input, "requestId", "incidentId", "expectedRevision", "decision");
            decision = DomainInput.choice(input, "decision", "reviewed", "false_positive",
                    "remediated", "follow_up", "restored", "closed");
            var review = review(actor, db.all("governance.facts", tenant, id));
            if (review.independent() && decision.equals("reviewed")) throw Failure.forbidden();
            if (!review.allowed().contains(decision)) throw conflict();
            state = decision.equals("closed") || decision.equals("false_positive") ? "resolved" : "open";
        }
        changed(db.update("governance.advance", recipient, state, now, tenant, id, actor.actor(), revision));
        if (!state.equals("resolved")) notifyOwner(tenant, id, revision + 1, recipient, now);
        changed(db.update("governance.fact", tenant, id, revision + 1, actor.actor(), decision, now));
        changed(db.update("governance.review", tenant, row.text("impact_id"), revision + 1,
                actor.actor(), decision, now));
        return Map.of("incidentId", id, "state", state, "revision", revision + 1);
    }

    private Object configure(Db03Actor actor, String op, JsonNode in) {
        Fields.shape(in, "requestId", "expectedRevision", "enabled");
        long expected = DomainInput.expected(in);
        int enabled = Fields.bool(in, "enabled") ? 1 : 0;
        boolean route = op.equals("notices.route");
        String tenant = actor.tenant();
        var installed = db.one("notices.routeGet", tenant);
        if (!route && installed == null) throw conflict();
        var current = route ? installed : db.one("notices.consentGet", tenant, actor.actor());
        if ((current == null ? 0 : current.number("revision")) != expected) throw conflict();
        if (route) changed(db.update("notices.route", tenant, enabled, expected));
        else changed(db.update("notices.consent", tenant, actor.actor(), enabled, expected));
        return Map.of("channel", "inbox", "enabled", enabled == 1, "revision", expected + 1);
    }

    private Database.Row notice(Db03Actor actor, String id, boolean sending) {
        access.require(actor, "governance.inspect");
        var current = found(db.one("notices.current", actor.tenant(), id, actor.actor(), System.currentTimeMillis()));
        if (sending && db.one("notices.allowed", actor.tenant(), actor.actor()) == null) throw Failure.forbidden();
        return current;
    }

    private Object deliver(Db03Actor actor, String op, JsonNode input) {
        Fields.shape(input, "requestId", "noticeId");
        String id = Fields.id(input, "noticeId");
        boolean send = op.equals("notices.send");
        var current = notice(actor, id, send);
        long now = System.currentTimeMillis();
        if (!send) {
            db.update("notices.seen", actor.tenant(), id, actor.actor(), now);
            return Map.of("incidentId", current.text("incident_id"), "revision", current.number("incident_rev"));
        }
        var prior = db.one("notices.receipt", actor.tenant(), id);
        if (prior != null) return prior.fields();
        changed(db.update("notices.delivery", actor.tenant(), id, Database.id(), now));
        return found(db.one("notices.receipt", actor.tenant(), id)).fields();
    }
}
