package io.mira.platform.governance;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.jobs.Jobs;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Incidents carry a correlation id. Resolving one never changes a job, a bill or an external receipt. */
final class GovernanceLog {
    private final TraceSources audit;
    private final GovernanceStore governanceStore;
    private static final String LOG_READ = "log.read";
    private static final String GOVERNANCE_INSPECT = "governance.inspect";
    private static final String GOVERNANCE_EXPORT = "governance.export";
    private final Database db;
    private final Access access;
    private final Jobs jobs;

    GovernanceLog(Database db, Access access, Jobs jobs, TraceSources audit) {
        this.audit = audit;
        this.db = db;
        this.governanceStore = new GovernanceStore(this.db);
        this.access = access;
        this.jobs = jobs;
    }

    Object handle(Actor actor, String operation, JsonNode input) {
        if (LOG_READ.equals(operation) || "governance.list".equals(operation) || GOVERNANCE_INSPECT.equals(operation)
                || "notices.list".equals(operation) || "notices.settings".equals(operation)
                || "notices.receipt".equals(operation)) {
            return db.transaction(() -> {
                access.require(actor, operation);
                return read(actor, operation, input);
            });
        }
        String action = "log.exportReceipt".equals(operation) ? "log.export" : operation;
        return access.command(actor, action, action, input, () -> {
            if (input.has("noticeId")) notice(actor, Fields.id(input, "noticeId"), "notices.send".equals(operation));
            if (GOVERNANCE_EXPORT.equals(operation)) incident(actor, input);
            if ("log.export".equals(action)) systemEvents(actor, input);
        }, () -> switch (operation) {
            case "log.exportReceipt" -> {
                access.require(actor, LOG_READ);
                throw Failure.invisible();
            }
            case "log.export" -> Map.of("exportId", Database.id(), "items", systemEvents(actor, input));
            case "governance.scan" -> scan(actor, input);
            case "governance.assign", "governance.resolve", GOVERNANCE_EXPORT -> decide(actor, operation, input);
            case "notices.route", "notices.consent" -> configure(actor, operation, input);
            case "notices.open", "notices.send" -> deliver(actor, operation, input);
            default -> throw Failure.invisible();
        });
    }

    private List<GovernanceStore.LogReadView> systemEvents(Actor actor, JsonNode input) {
        access.require(actor, LOG_READ);
        Fields.shape(input, "requestId", "traceIds");
        var ids = DomainInput.ids(input, "traceIds", 100);
        if (ids.isEmpty()) throw Failure.invalid();
        return ids.stream()
                .map(
                        id ->
                                found(
                                        governanceStore.read(
                                                new GovernanceStore.LogExport(actor.tenant(), id))))
                .toList();
    }

    private Object read(Actor actor, String operation, JsonNode in) {
        String tenant = actor.tenant();
        return switch (operation) {
            case LOG_READ ->
                    Map.of(
                            "items",
                            access.history(
                                    in,
                                    before ->
                                            governanceStore.list(
                                                    new GovernanceStore.LogRead(tenant, before)),
                                    before ->
                                            governanceStore.list(
                                                    new GovernanceStore.LogReadAt(tenant, before)),
                                    GovernanceStore.LogReadView::traceId));
            case "governance.list" -> {
                Fields.only(in, "after");
                String after = in.has("after") ? Fields.id(in, "after") : "";
                yield Map.of(
                        "items",
                        governanceStore.list(
                                new GovernanceStore.GovernanceList(tenant, actor.actor(), after)));
            }
            case GOVERNANCE_INSPECT -> {
                Fields.shape(in, "incidentId");
                var row = incident(actor, in);
                var result = summary(row);
                var history =
                        governanceStore.list(
                                new GovernanceStore.GovernanceFacts(tenant, row.incident_id()));
                var facts = result.putArray("facts");
                for (var fact : history)
                    facts.addObject()
                            .put("revision", fact.revision())
                            .put("decision", fact.decision())
                            .put("occurredMs", fact.occurredMs());
                var source = access.content(actor, "incident.source", row.source_ref());
                var permissions = access.permissions(actor);
                var review = review(actor, history);
                result.put("independentReviewRequired", review.independent());
                var decisions = result.putArray("allowedDecisions");
                if (!"resolved".equals(row.state()) && permissions.contains("governance.resolve"))
                    review.allowed().forEach(decisions::add);
                String category = row.category();
                new GovernanceOrigins(db, access, tenant, audit).link(category, source);
                if (!GovernanceOrigins.allowed(permissions, category, source)) yield result;
                boolean ledger = permissions.contains("budget.ledger");
                if (row.category().startsWith("budget.") && permissions.contains("budget.alerts")) {
                    result.put("alertId", source.get("source").textValue())
                            .put("reference", source.get("origin").textValue());
                }
                boolean metered = source.has("meterOrigin");
                if (ledger && metered)
                    charge(result, tenant, source.path("meterOrigin").textValue());
                if (source.has("jobId")) {
                    Projections.JobGetView job;
                    try {
                        job = jobs.requireJob(actor, source.get("jobId").textValue());
                    } catch (Failure denied) {
                        if (denied.isServerError()) throw denied;
                        yield result;
                    }
                    result.put("jobId", job.job_id())
                            .put("version", job.version())
                            .put("jobState", job.state());
                    var submission =
                            governanceStore.read(
                                    new GovernanceStore.TraceBasis(tenant, job.job_id()));
                    if (submission != null) result.put("submissionId", submission.submission_id());
                    if (metered
                            && permissions.contains("enterprise.receipt")
                            && access.config().capabilities().contains("enterprise"))
                        business(result, tenant, source, false);
                    // Older job alerts recorded the attempt as origin. A log gap's origin is only
                    // the job.
                    String attempt = source.path("attemptId").textValue();
                    if (attempt == null && row.category().startsWith("job."))
                        attempt = source.path("origin").textValue();
                    if (attempt == null
                            || !audit.jobs().hasExecution(tenant, job.job_id(), attempt))
                        yield result;
                    result.put("attemptId", attempt);
                    if (ledger && !metered) charge(result, tenant, "job-" + attempt);
                    if (!metered
                            && permissions.contains("enterprise.receipt")
                            && access.config().capabilities().contains("enterprise"))
                        business(result, tenant, source, ledger);
                }
                yield result;
            }
            case "notices.list" -> {
                access.require(actor, GOVERNANCE_INSPECT);
                Fields.only(in, "before", "after");
                if (in.has("before") != in.has("after")) throw Failure.invalid();
                Long before = in.has("before") ? Fields.positive(in, "before") : null;
                String after = in.has("after") ? Fields.id(in, "after") : "";
                yield Map.of(
                        "items",
                        governanceStore.list(
                                new GovernanceStore.NoticesList(
                                        before,
                                        after,
                                        tenant,
                                        actor.actor(),
                                        System.currentTimeMillis())));
            }
            case "notices.settings" -> {
                Fields.shape(in);
                var settings =
                        governanceStore.read(
                                new GovernanceStore.NoticesSettings(actor.actor(), tenant));
                yield settings == null
                        ? Map.of("enabled", 0, "revision", 0, "consent", 0, "consentRevision", 0)
                        : settings;
            }
            case "notices.receipt" -> {
                Fields.shape(in, "noticeId");
                String id = Fields.id(in, "noticeId");
                notice(actor, id, false);
                yield found(governanceStore.read(new GovernanceStore.NoticesReceipt(tenant, id)));
            }
            default -> throw Failure.invisible();
        };
    }

    private void pinJob(ObjectNode context, String tenant, String job, String requested) {
        context.put("jobId", job);
        var current = audit.jobs().job(tenant, job);
        if (current == null) return;
        String attempt = requested == null ? current.attempt_id() : requested;
        context.put("attemptId", attempt);
        if (!access.config().capabilities().contains("enterprise")
                || !attempt.equals(current.attempt_id())) return;
        var step = audit.jobs().toolStep(tenant, job);
        if (step == null || step.call_id() == null) return;
        String call = step.call_id();
        context.put("stepId", step.step_id()).put("callId", call);
        if (step.operation_id() != null) context.put("operationId", step.operation_id());
        var sent = audit.enterprise().delivered(tenant, call);
        if (sent != null) context.put("outboxId", sent.outbox_id());
    }

    private void business(ObjectNode result, String tenant, JsonNode context, boolean ledger) {
        String call = context.path("callId").textValue();
        if (call == null) return;
        var original = audit.enterprise().order(tenant, call);
        if (original == null || !context.path("jobId").textValue().equals(original.job_id()))
            return;
        result.put("callId", call).put("stepId", context.path("stepId").textValue());
        if (context.has("operationId")) result.put("operationId", context.get("operationId").textValue());
        if (ledger && context.has("outboxId")) {
            String outbox = context.get("outboxId").textValue();
            if (audit.enterprise().receipt(tenant, outbox, call) != null)
                charge(result, tenant, "enterprise/" + outbox);
        }
    }

    private void charge(ObjectNode result, String tenant, String origin) {
        var row = audit.budget().charge(tenant, origin);
        if (row == null) return;
        var item =
                result.withArray("charges")
                        .addObject()
                        .put("reference", Secrets.hash(tenant, origin))
                        .put("purpose", row.purpose())
                        .put("priceRevision", row.price_rev())
                        .put("state", row.state())
                        .put("maximumE8", row.max_e8());
        if (row.revision() != null) item.put("actualE8", row.amount_e8());
    }

    private GovernanceStore.GovernanceIncidentView incident(Actor actor, JsonNode in) {
        access.require(actor, GOVERNANCE_INSPECT);
        return found(
                governanceStore.read(
                        new GovernanceStore.GovernanceIncident(
                                actor.tenant(), Fields.id(in, "incidentId"), actor.actor())));
    }

    private static ObjectNode summary(GovernanceStore.GovernanceIncidentView row) {
        var body =
                object().put("incidentId", row.incident_id())
                        .put("revision", row.revision())
                        .put("state", row.state())
                        .put("traceId", row.trace_id())
                        .put("category", row.category())
                        .put("occurredMs", row.occurred_ms());
        if (row.expected_count() != null)
            body.put("expected", row.expected_count()).put("observed", row.observed_count());
        return body;
    }

    private void notifyOwner(String tenant, String id, long revision, String recipient, long now) {
        changed(
                governanceStore.write(
                        new GovernanceStore.NoticesIntent(
                                tenant,
                                Database.id(),
                                recipient,
                                id,
                                revision,
                                now,
                                now + 2_592_000_000L)));
    }

    private Object scan(Actor actor, JsonNode input) {
        Fields.shape(input, "requestId");
        access.require(actor, GOVERNANCE_INSPECT);
        String tenant = actor.tenant();
        String batch = Database.id();
        long now = System.currentTimeMillis();
        int created = 0;
        governanceStore.write(new GovernanceStore.GovernancePolicy(tenant));
        changed(
                governanceStore.write(
                        new GovernanceStore.GovernanceBatch(tenant, batch, now, actor.actor())));
        var origins = new GovernanceOrigins(db, access, tenant, audit);
        for (var signal :
                governanceStore.list(new GovernanceStore.GovernanceScan(tenant, now - 60_000L))) {
            String category = signal.category();
            String source = signal.source();
            String trace = Secrets.hash("incident", tenant, category, source, signal.origin());
            if (governanceStore.write(
                            new GovernanceStore.GovernanceEvent(
                                    tenant, batch, trace, category, signal.occurred()))
                    == 0) continue;
            String id = Database.id();
            String impact = Database.id();
            var context =
                    object().put("source", source)
                            .put("origin", signal.origin())
                            .put("occurredMs", signal.occurred());
            origins.link(category, context);
            if (category.startsWith("job.") || "log.gap".equals(category))
                pinJob(
                        context,
                        tenant,
                        source,
                        "log.gap".equals(category) ? null : signal.origin());
            if ("log.gap".equals(category))
                changed(
                        governanceStore.write(
                                new GovernanceStore.GovernanceGap(
                                        tenant, trace, signal.expected(), signal.observed())));
            String ref = access.putContent(actor, "incident.source", context);
            changed(
                    governanceStore.write(
                            new GovernanceStore.GovernanceImpact(tenant, impact, trace, ref)));
            changed(
                    governanceStore.write(
                            new GovernanceStore.GovernanceOpen(
                                    tenant, id, impact, actor.actor(), now)));
            changed(
                    governanceStore.write(
                            new GovernanceStore.GovernanceFact(
                                    tenant, id, 1, actor.actor(), "detected", now)));
            notifyOwner(tenant, id, 1, actor.actor(), now);
            created++;
        }
        changed(governanceStore.write(new GovernanceStore.GovernanceCursor(tenant, now, batch)));
        return Map.of("created", created, "batchId", batch, "scannedAt", now);
    }

    private record Review(List<String> allowed, boolean independent) {}

    // Handovers only change ownership. A pending repair still needs an independent review.
    private Review review(Actor actor, List<GovernanceStore.GovernanceFactsView> history) {
        String stage = "detected";
        boolean repaired = false;
        String pendingRepair = null;
        for (var fact : history) {
            String decision = fact.decision();
            if ("assigned".equals(decision)) continue;
            stage = decision;
            if ("reviewed".equals(decision)) pendingRepair = null;
            if ("remediated".equals(decision)) {
                repaired = true;
                pendingRepair = fact.actor();
            }
        }
        boolean ownRepair = pendingRepair != null && (actor.actor().equals(pendingRepair)
                || (access.knownHuman(actor.tenant(), pendingRepair)
                && access.person(actor.tenant(), pendingRepair).equals(access.person(actor.tenant(), actor.actor()))));
        var allowed = new ArrayList<String>();
        boolean reviewed = "reviewed".equals(stage) || "restored".equals(stage);
        if (!reviewed && !ownRepair) allowed.add("reviewed");
        if (!"follow_up".equals(stage)) allowed.add("follow_up");
        if (pendingRepair == null) allowed.add("remediated");
        if ("reviewed".equals(stage)) allowed.add("restored");
        if (reviewed) allowed.add("closed");
        if (!repaired && !"restored".equals(stage)) allowed.add("false_positive");
        return new Review(allowed, ownRepair);
    }

    private Object decide(Actor actor, String op, JsonNode input) {
        String tenant = actor.tenant();
        var row = incident(actor, input);
        String id = row.incident_id();
        long now = System.currentTimeMillis();
        if (GOVERNANCE_EXPORT.equals(op)) {
            Fields.shape(input, "requestId", "incidentId");
            String export = Database.id();
            var body = summary(row);
            String content = access.putContent(actor, GOVERNANCE_EXPORT, body);
            changed(
                    governanceStore.write(
                            new GovernanceStore.GovernanceExport(
                                    tenant,
                                    export,
                                    actor.actor(),
                                    id,
                                    content,
                                    now,
                                    now + 900_000)));
            return Map.of("exportId", export, "summary", body);
        }
        long revision = Fields.positive(input, "expectedRevision");
        if (revision != row.revision() || "resolved".equals(row.state())) throw conflict();
        String recipient = actor.actor();
        String state;
        String decision;
        if ("governance.assign".equals(op)) {
            Fields.shape(input, "requestId", "incidentId", "expectedRevision", "toMember");
            recipient = Fields.id(input, "toMember");
            if (!access.eligible(tenant, recipient, GOVERNANCE_INSPECT)
                    || !access.eligible(tenant, recipient, "governance.resolve")) throw Failure.forbidden();
            access.handover(actor, "incident", id, actor.actor(), recipient, revision + 1, Fields.id(input, "requestId"));
            state = "assigned";
            decision = "assigned";
        } else {
            Fields.shape(input, "requestId", "incidentId", "expectedRevision", "decision");
            decision = Fields.choice(input, "decision", "reviewed", "false_positive",
                    "remediated", "follow_up", "restored", "closed");
            var review =
                    review(
                            actor,
                            governanceStore.list(new GovernanceStore.GovernanceFacts(tenant, id)));
            if (review.independent() && "reviewed".equals(decision)) throw Failure.forbidden();
            if (!review.allowed().contains(decision)) throw conflict();
            state = "closed".equals(decision) || "false_positive".equals(decision) ? "resolved" : "open";
        }
        changed(
                governanceStore.write(
                        new GovernanceStore.GovernanceAdvance(
                                recipient, state, now, tenant, id, actor.actor(), revision)));
        if (!"resolved".equals(state)) notifyOwner(tenant, id, revision + 1, recipient, now);
        changed(
                governanceStore.write(
                        new GovernanceStore.GovernanceFact(
                                tenant, id, revision + 1, actor.actor(), decision, now)));
        changed(
                governanceStore.write(
                        new GovernanceStore.GovernanceReview(
                                tenant,
                                row.impact_id(),
                                revision + 1,
                                actor.actor(),
                                decision,
                                now)));
        return Map.of("incidentId", id, "state", state, "revision", revision + 1);
    }

    private Object configure(Actor actor, String op, JsonNode in) {
        Fields.shape(in, "requestId", "expectedRevision", "enabled");
        long expected = Fields.expected(in);
        int enabled = Fields.bool(in, "enabled") ? 1 : 0;
        boolean route = "notices.route".equals(op);
        String tenant = actor.tenant();
        var installed = governanceStore.read(new GovernanceStore.NoticesRouteGet(tenant));
        if (!route && installed == null) throw conflict();
        var current =
                route
                        ? installed
                        : governanceStore.read(
                                new GovernanceStore.NoticesConsentGet(tenant, actor.actor()));
        if ((current == null ? 0 : current.revision()) != expected) throw conflict();
        if (route)
            changed(
                    governanceStore.write(
                            new GovernanceStore.NoticesRoute(tenant, enabled, expected)));
        else
            changed(
                    governanceStore.write(
                            new GovernanceStore.NoticesConsent(
                                    tenant, actor.actor(), enabled, expected)));
        return Map.of("channel", "inbox", "enabled", enabled == 1, "revision", expected + 1);
    }

    private GovernanceStore.NoticesCurrentView notice(Actor actor, String id, boolean sending) {
        access.require(actor, GOVERNANCE_INSPECT);
        var current =
                found(
                        governanceStore.read(
                                new GovernanceStore.NoticesCurrent(
                                        actor.tenant(),
                                        id,
                                        actor.actor(),
                                        System.currentTimeMillis())));
        if (sending
                && governanceStore.read(
                                new GovernanceStore.NoticesAllowed(actor.tenant(), actor.actor()))
                        == null) throw Failure.forbidden();
        return current;
    }

    private Object deliver(Actor actor, String op, JsonNode input) {
        Fields.shape(input, "requestId", "noticeId");
        String id = Fields.id(input, "noticeId");
        boolean send = "notices.send".equals(op);
        var current = notice(actor, id, send);
        long now = System.currentTimeMillis();
        if (!send) {
            governanceStore.write(
                    new GovernanceStore.NoticesSeen(actor.tenant(), id, actor.actor(), now));
            return Map.of("incidentId", current.incident_id(), "revision", current.incident_rev());
        }
        var prior = governanceStore.read(new GovernanceStore.NoticesReceipt(actor.tenant(), id));
        if (prior != null) return prior;
        changed(
                governanceStore.write(
                        new GovernanceStore.NoticesDelivery(
                                actor.tenant(), id, Database.id(), now)));
        return found(governanceStore.read(new GovernanceStore.NoticesReceipt(actor.tenant(), id)));
    }
}
