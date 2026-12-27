package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.staff.Db03StaffSchedule;

import java.util.Objects;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.choice;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.Fields.id;

/** A receipt owns one stable occurrence, even if the rule has since been replaced. */
final class Db03StaffPlans {
    private static final String BODY = "staff.schedule";
    private final Db03Staff staff;
    private final Db03StaffCases cases;
    private final Db03Budget budget;
    private final Database db;
    private final Db03Access access;

    Db03StaffPlans(Db03Staff staff, Db03StaffCases cases, Db03Budget budget) {
        this.staff = staff;
        this.cases = cases;
        this.budget = budget;
        this.db = staff.db;
        this.access = staff.access;
    }

    private static void enabled(Row row) {
        if (!"active".equals(row.text("state"))) throw Failure.forbidden();
    }

    private static ObjectNode summary(Row plan) {
        var result = object().put("planId", plan.text("plan_id")).put("staffId", plan.text("staff_id"))
                .put("assignmentId", plan.text("assignment_id")).put("revision", plan.number("revision"))
                .put("kind", plan.text("kind")).put("enabled", plan.number("enabled") == 1)
                .put("effectiveMs", plan.number("effective_ms"));
        if (plan.fields().get("next_due") != null) result.put("nextDue", plan.number("next_due"));
        if (plan.fields().get("last_slot") != null) result.put("lastSlot", plan.number("last_slot"));
        if (plan.text("last_decision") != null) result.put("lastDecision", plan.text("last_decision"));
        return result;
    }

    ArrayNode visible(Db03Actor a, Row row, boolean supervisor) {
        var items = JsonNodeFactory.instance.arrayNode();
        for (var plan : db.all("staff.plans", a.tenant(), row.text("staff_id"))) {
            var role = staff.assignment(a, plan.text("assignment_id"));
            if ("position".equals(role.text("mode")) ? !supervisor : !a.actor().equals(plan.text("recipient"))) continue;
            var value = summary(plan);
            try {
                staff.authorize(a, row, role);
                staff.executor(role, true);
                var spec = access.content(a, BODY, plan.text("body_id"));
                var skipped = found(db.one("staff.skips", a.tenant(), row.text("staff_id"), plan.text("plan_id")));
                if (skipped.number("skippedCount") > 0) value.put("skippedCount", skipped.number("skippedCount"))
                        .put("lastSkippedMs", skipped.number("lastSkippedMs"));
                spec.remove("budgetRevision");
                spec.remove("inventoryDigest");
                spec.remove("inventoryBasis");
                value.setAll(spec);
            } catch (Failure revoked) {
                if (revoked.status >= 500) throw revoked;
                value.remove("assignmentId");
                value.remove("nextDue");
                value.put("enabled", false).put("lastDecision", "review_required");
            }
            items.add(value);
        }
        return items;
    }

    private static Db03StaffSchedule clock(String kind, JsonNode spec) {
        long weekday = spec.has("weekday") ? Fields.positive(spec, "weekday") : 0;
        if (weekday > 7) throw Failure.invalid();
        try {
            return new Db03StaffSchedule(kind, Fields.string(spec, "time"), (int) weekday);
        } catch (IllegalArgumentException invalid) {
            throw Failure.invalid();
        }
    }

    private Row lookup(Db03Actor a, String id) {
        return db.one("staff.plan", a.tenant(), a.space(), id);
    }

    Object change(Db03Actor a, String op, JsonNode in, Db03StaffInventory.Grant proof) {
        boolean toggle = op.endsWith("toggle");
        if (toggle) write(in, "planId", "enabled");
        else write(in, "staffId", "planId", "assignmentId", "kind", "time", "weekday", "source",
                "text", "hours", "catchup", "useMemory", "inventoryId");
        String t = a.tenant(), plan = id(in, "planId");
        var previous = lookup(a, plan);
        if (toggle) found(previous);
        long next = revision(in, previous == null ? 0 : previous.number("revision"));
        String employee = toggle ? previous.text("staff_id") : id(in, "staffId");
        var row = staff.profile(a, employee);
        enabled(row);
        if (previous != null) {
            if (!employee.equals(previous.text("staff_id"))) throw conflict();
            staff.authorize(a, row, staff.assignment(a, previous.text("assignment_id")));
        }
        var role = staff.assignment(a, toggle ? previous.text("assignment_id") : id(in, "assignmentId"));
        staff.authorize(a, row, role);
        var assignee = staff.executor(role, true);
        String recipient = "position".equals(role.text("mode")) ? row.text("supervisor") : role.text("principal_id");
        String kind = toggle ? previous.text("kind") : choice(in, "kind", "daily", "weekdays", "weekly", "event");
        String source = "clock";
        boolean active = !toggle || Fields.bool(in, "enabled");
        if (toggle && active == (previous.number("enabled") == 1)) throw conflict();
        if (previous == null && db.all("staff.plans", t, employee).size() >= 24) throw new Failure(409, "PLAN_LIMIT");
        long now = System.currentTimeMillis();
        ObjectNode spec;
        if (toggle) spec = access.content(a, BODY, previous.text("body_id"));
        else {
            long hours = Fields.positive(in, "hours");
            if (hours > 744) throw Failure.invalid();
            spec = object().put("text", text(in, "text", 16000)).put("hours", hours)
                    .put("useMemory", in.has("useMemory") && Fields.bool(in, "useMemory"))
                    .put("catchup", in.has("catchup") && Fields.bool(in, "catchup"));
            if (in.has("weekday")) spec.put("weekday", Fields.positive(in, "weekday"));
            if (in.has("time")) spec.put("time", Fields.string(in, "time"));
            if (in.has("source")) spec.put("source", id(in, "source"));
        }
        Long due = null;
        if (kind.equals("event")) {
            if (spec.has("time") || spec.has("weekday") || spec.path("catchup").asBoolean()) throw Failure.invalid();
            source = id(spec, "source");
            staff.source(t, a.space(), source);
            if ("clock".equals(source)) throw Failure.invalid();
        } else {
            if (spec.has("source")) throw Failure.invalid();
            due = clock(kind, spec).next(now);
        }
        if (!toggle && in.has("inventoryId")) {
            if (spec.path("useMemory").asBoolean()) throw Failure.invalid();
            staff.inventory.bind(spec, role, id(in, "inventoryId"), proof);
        }
        if (active && spec.has("inventoryId")) staff.inventory.check(spec, role);
        spec.put("budgetRevision", (Long) budget.balance(assignee).get("ruleRevision"));
        if (previous != null) changed(db.update("staff.endPlan", now, t, plan, next - 1));
        changed(db.update("staff.beginPlan", t, a.space(), employee, plan, next, role.text("assignment_id"),
                a.actor(), recipient, kind, source, active ? 1 : 0, now, due, access.putContent(a, BODY, spec)));
        return summary(found(lookup(a, plan)));
    }

    private Row authorized(Db03Actor a, JsonNode in, boolean event) {
        var plan = found(lookup(a, id(in, "planId")));
        if (event != "event".equals(plan.text("kind")) || plan.number("enabled") == 0) throw Failure.forbidden();
        var employee = staff.profile(a, plan.text("staff_id"));
        enabled(employee);
        if (event) {
            if (!plan.text("source").equals(id(in, "source"))
                    || !a.actor().equals(staff.source(a.tenant(), a.space(), plan.text("source")))) throw Failure.forbidden();
        } else staff.authorize(a, employee, staff.assignment(a, plan.text("assignment_id")));
        return plan;
    }

    Object trigger(Db03Actor a, JsonNode in) {
        boolean event = in.has("eventId");
        if (event) Fields.shape(in, "requestId", "planId", "eventId", "businessId", "source");
        else Fields.shape(in, "requestId", "planId");
        return access.command(a, "staff.plans.triggerOnce", event ? "staff.event" : "staff.trigger", in,
                () -> authorized(a, in, event), () -> {
            var plan = authorized(a, in, event);
            var employee = staff.profile(a, plan.text("staff_id"));
            if (event) {
                String key = id(in, "eventId"), business = id(in, "businessId");
                String digest = Secrets.hash(a.tenant(), plan.text("source"), key, business);
                return accept(plan, employee, key, digest, digest, System.currentTimeMillis(), a.actor());
            }
            return due(plan, employee, System.currentTimeMillis());
        });
    }

    private static ObjectNode receipt(Row old, boolean duplicate) {
        return object().put("caseId", old.text("case_id")).put("jobId", old.text("job_id"))
                .put("operationKey", old.text("operation_key")).put("duplicate", duplicate)
                .put("planId", old.text("plan_id")).put("planRevision", old.number("plan_revision"));
    }

    private Row original(Row plan, String key) {
        return db.one("staff.receipt", plan.text("tenant_id"), plan.text("staff_id"), plan.text("plan_id"),
                plan.text("source"), key);
    }

    private ObjectNode accept(Row plan, Row employee, String key, String digest, String operation,
            long slot, String initiator) {
        String t = plan.text("tenant_id"), s = plan.text("space_id");
        var old = original(plan, key);
        if (old != null) {
            if (!digest.equals(old.text("input_digest"))) throw new Failure(409, "SUBMISSION_CONFLICT");
            return receipt(old, true);
        }
        var role = found(db.one("staff.assignment", t, plan.text("assignment_id"), s));
        var executor = staff.executor(role, true);
        if (!plan.text("recipient").equals("position".equals(role.text("mode"))
                ? employee.text("supervisor") : role.text("principal_id"))) throw Failure.forbidden();
        var spec = access.load(t, BODY, plan.text("body_id"));
        var balance = budget.balance(executor);
        if (!Objects.equals(balance.get("ruleRevision"), spec.path("budgetRevision").asLong())
                || (Long) balance.get("limitE8") - (Long) balance.get("spentE8") <= (Long) balance.get("heldE8"))
            throw new Failure(409, "BUDGET_REVIEW");
        long deadline = slot + spec.path("hours").asLong() * 3_600_000L;
        if (slot < role.number("valid_from") || slot >= role.number("expires_ms")
                || slot < plan.number("effective_ms")) throw Failure.forbidden();
        var task = cases.create(employee, role, executor, initiator, Fields.string(spec, "text"),
                spec.path("useMemory").asBoolean(), deadline, spec);
        changed(db.update("staff.accept", t, plan.text("staff_id"), plan.text("plan_id"), plan.number("revision"),
                plan.text("source"), key, operation, digest, id(task, "caseId"), id(task, "jobId"), slot,
                System.currentTimeMillis()));
        return receipt(found(original(plan, key)), false);
    }

    private ObjectNode due(Row plan, Row employee, long now) {
        enabled(employee);
        String tenant = plan.text("tenant_id"), id = plan.text("plan_id");
        var spec = access.load(tenant, BODY, plan.text("body_id"));
        var schedule = clock(plan.text("kind"), spec);
        long slot = schedule.latest(now);
        var previous = original(plan, String.valueOf(slot));
        if (previous != null) return receipt(previous, true);
        if (slot < plan.number("next_due")) {
            if (db.one("staff.priorSkip", tenant, plan.text("staff_id"), id, slot) != null
                    || db.one("staff.skipped", tenant, plan.text("staff_id"), id, slot) != null)
                return object().put("state", "skipped").put("planId", id).put("slot", slot);
            throw new Failure(409, "NOT_DUE");
        }
        boolean late = now - slot >= 60_000;
        boolean eligible = !late || spec.path("catchup").asBoolean()
                && now - slot < spec.path("hours").asLong() * 3_600_000L;
        String decision = !eligible ? "skipped" : late ? "caught_up" : "accepted";
        for (long earlier : schedule.earlier(plan.number("next_due"), slot))
            db.update("staff.skipSlot", tenant, plan.text("staff_id"), id, plan.number("revision"), earlier,
                    now, "earlier_slot");
        if (!eligible) db.update("staff.skipSlot", tenant, plan.text("staff_id"), id, plan.number("revision"),
                slot, now, spec.path("catchup").asBoolean() ? "deadline_elapsed" : "catchup_disabled");
        changed(db.update("staff.cursor", slot, schedule.next(now), decision, tenant, id, plan.number("revision")));
        if (!eligible) return object().put("state", decision).put("planId", id).put("slot", slot);
        String key = Secrets.hash(tenant, id, Long.toString(slot));
        return accept(plan, employee, Long.toString(slot), key, key, slot, plan.text("recipient"));
    }

    void tick() {
        for (var tenant : access.config().tenants()) {
            String t = id(tenant, "tenant");
            long now = System.currentTimeMillis();
            var ready = db.transaction(() -> {
                db.update("staff.expirePlans", t, now);
                db.update("staff.expireCases", now, t, now);
                db.update("staff.overdueCases", now, t, now);
                return db.all("staff.due", t, now);
            });
            for (var row : ready) {
                String plan = row.text("plan_id");
                try {
                    db.transaction(() -> {
                        var current = db.one("staff.plan", t, row.text("space_id"), plan);
                        if (current == null || current.number("enabled") == 0
                                || current.number("revision") != row.number("revision")
                                || current.number("next_due") > now) return null;
                        var employee = found(db.one("staff.get", t, row.text("space_id"), current.text("staff_id")));
                        return due(current, employee, now);
                    });
                } catch (Failure revoked) {
                    if (revoked.status >= 500) continue;
                    db.transaction(() -> db.update("staff.suspendPlan", "review_required", t, plan, row.number("revision")));
                }
            }
        }
    }
}
