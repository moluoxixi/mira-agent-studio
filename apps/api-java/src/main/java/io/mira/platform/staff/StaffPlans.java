package io.mira.platform.staff;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.revision;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.DomainInput.write;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.id;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.Objects;

/** A receipt owns one stable occurrence, even if the rule has since been replaced. */
final class StaffPlans {
    private final StaffStore staffStore;
    private static final String BODY = "staff.schedule";
    private final Database db;
    private final Access access;
    private final StaffAssignments staff;
    private final StaffInventory inventory;
    private final StaffCases cases;
    private final Budget budget;

    StaffPlans(Database db, Access access, StaffAssignments staff,
            StaffInventory inventory, StaffCases cases, Budget budget) {
        this.db = db;
        this.staffStore = new StaffStore(this.db);
        this.access = access;
        this.staff = staff;
        this.inventory = inventory;
        this.cases = cases;
        this.budget = budget;
    }

    private static void enabled(StaffStore.StaffGetView row) {
        if (!"active".equals(row.state())) throw Failure.forbidden();
    }

    private static ObjectNode summary(StaffStore.StaffPlanView plan) {
        var result =
                object().put("planId", plan.plan_id())
                        .put("staffId", plan.staff_id())
                        .put("assignmentId", plan.assignment_id())
                        .put("revision", plan.revision())
                        .put("kind", plan.kind())
                        .put("enabled", plan.enabled() == 1)
                        .put("effectiveMs", plan.effective_ms());
        if (plan.next_due() != null) result.put("nextDue", plan.next_due());
        if (plan.last_slot() != null) result.put("lastSlot", plan.last_slot());
        if (plan.last_decision() != null) result.put("lastDecision", plan.last_decision());
        return result;
    }

    ArrayNode visible(Actor a, StaffStore.StaffGetView row, boolean supervisor) {
        var items = JsonNodeFactory.instance.arrayNode();
        for (var plan : staffStore.list(new StaffStore.StaffPlans(a.tenant(), row.staff_id()))) {
            var role = staff.assignment(a, plan.assignment_id());
            if ("position".equals(role.mode()) ? !supervisor : !a.actor().equals(plan.recipient()))
                continue;
            var value = summary(plan);
            try {
                staff.authorize(a, row, role);
                staff.executor(role, true);
                var spec = access.content(a, BODY, plan.body_id());
                var skipped =
                        found(
                                staffStore.read(
                                        new StaffStore.StaffSkips(
                                                a.tenant(), row.staff_id(), plan.plan_id())));
                if (skipped.skippedCount() > 0)
                    value.put("skippedCount", skipped.skippedCount())
                            .put("lastSkippedMs", skipped.lastSkippedMs());
                spec.remove("budgetRevision");
                spec.remove("inventoryDigest");
                spec.remove("inventoryBasis");
                value.setAll(spec);
            } catch (Failure revoked) {
                if (revoked.isServerError()) throw revoked;
                value.remove("assignmentId");
                value.remove("nextDue");
                value.put("enabled", false).put("lastDecision", "review_required");
            }
            items.add(value);
        }
        return items;
    }

    private static StaffSchedule clock(String kind, JsonNode spec) {
        long weekday = spec.has("weekday") ? Fields.positive(spec, "weekday") : 0;
        if (weekday > 7) throw Failure.invalid();
        try {
            return new StaffSchedule(kind, Fields.string(spec, "time"), (int) weekday);
        } catch (IllegalArgumentException invalid) {
            throw Failure.invalid();
        }
    }

    private StaffStore.StaffPlanView lookup(Actor a, String id) {
        return staffStore.read(new StaffStore.StaffPlan(a.tenant(), a.space(), id));
    }

    Object change(Actor a, String op, JsonNode in, StaffInventory.Grant proof) {
        boolean toggle = op.endsWith("toggle");
        if (toggle) write(in, "planId", "enabled");
        else write(in, "staffId", "planId", "assignmentId", "kind", "time", "weekday", "source",
                "text", "hours", "catchup", "useMemory", "inventoryId");
        String t = a.tenant();
        String plan = id(in, "planId");
        var previous = lookup(a, plan);
        if (toggle) found(previous);
        long next = revision(in, previous == null ? 0 : previous.revision());
        String employee = toggle ? previous.staff_id() : id(in, "staffId");
        var row = staff.profile(a, employee);
        enabled(row);
        if (previous != null) {
            if (!employee.equals(previous.staff_id())) throw conflict();
            staff.authorize(a, row, staff.assignment(a, previous.assignment_id()));
        }
        var role = staff.assignment(a, toggle ? previous.assignment_id() : id(in, "assignmentId"));
        staff.authorize(a, row, role);
        var assignee = staff.executor(role, true);
        String recipient = "position".equals(role.mode()) ? row.supervisor() : role.principal_id();
        String kind =
                toggle
                        ? previous.kind()
                        : choice(in, "kind", "daily", "weekdays", "weekly", "event");
        String source = "clock";
        boolean active = !toggle || Fields.bool(in, "enabled");
        if (toggle && active == (previous.enabled() == 1)) throw conflict();
        if (previous == null
                && staffStore.list(new StaffStore.StaffPlans(t, employee)).size() >= 24)
            throw new Failure(409, "PLAN_LIMIT");
        long now = System.currentTimeMillis();
        ObjectNode spec;
        if (toggle) spec = access.content(a, BODY, previous.body_id());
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
        if ("event".equals(kind)) {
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
            inventory.bind(spec, role, id(in, "inventoryId"), proof);
        }
        if (active && spec.has("inventoryId")) inventory.check(spec, role);
        spec.put("budgetRevision", (Long) budget.balance(assignee).get("ruleRevision"));
        if (previous != null)
            changed(staffStore.write(new StaffStore.StaffEndPlan(now, t, plan, next - 1)));
        changed(
                staffStore.write(
                        new StaffStore.StaffBeginPlan(
                                t,
                                a.space(),
                                employee,
                                plan,
                                next,
                                role.assignment_id(),
                                a.actor(),
                                recipient,
                                kind,
                                source,
                                active ? 1 : 0,
                                now,
                                due,
                                access.putContent(a, BODY, spec))));
        return summary(found(lookup(a, plan)));
    }

    private StaffStore.StaffPlanView authorized(Actor a, JsonNode in, boolean event) {
        var plan = found(lookup(a, id(in, "planId")));
        if (event != "event".equals(plan.kind()) || plan.enabled() == 0) throw Failure.forbidden();
        var employee = staff.profile(a, plan.staff_id());
        enabled(employee);
        if (event) {
            if (!plan.source().equals(id(in, "source"))
                    || !a.actor().equals(staff.source(a.tenant(), a.space(), plan.source())))
                throw Failure.forbidden();
        } else staff.authorize(a, employee, staff.assignment(a, plan.assignment_id()));
        return plan;
    }

    Object trigger(Actor a, JsonNode in) {
        boolean event = in.has("eventId");
        if (event) Fields.shape(in, "requestId", "planId", "eventId", "businessId", "source");
        else Fields.shape(in, "requestId", "planId");
        return access.command(
                a,
                "staff.plans.triggerOnce",
                event ? "staff.event" : "staff.trigger",
                in,
                () -> authorized(a, in, event),
                () -> {
                    var plan = authorized(a, in, event);
                    var employee = staff.profile(a, plan.staff_id());
                    if (event) {
                        String key = id(in, "eventId");
                        String business = id(in, "businessId");
                        String digest = Secrets.hash(a.tenant(), plan.source(), key, business);
                        return accept(
                                plan,
                                employee,
                                key,
                                digest,
                                digest,
                                System.currentTimeMillis(),
                                a.actor());
                    }
                    return due(plan, employee, System.currentTimeMillis());
                });
    }

    private static ObjectNode receipt(StaffStore.StaffReceiptView old, boolean duplicate) {
        return object().put("caseId", old.case_id())
                .put("jobId", old.job_id())
                .put("operationKey", old.operation_key())
                .put("duplicate", duplicate)
                .put("planId", old.plan_id())
                .put("planRevision", old.plan_revision());
    }

    private StaffStore.StaffReceiptView original(StaffStore.StaffPlanView plan, String key) {
        return staffStore.read(
                new StaffStore.StaffReceipt(
                        plan.tenant_id(), plan.staff_id(), plan.plan_id(), plan.source(), key));
    }

    private ObjectNode accept(
            StaffStore.StaffPlanView plan,
            StaffStore.StaffGetView employee,
            String key,
            String digest,
            String operation,
            long slot,
            String initiator) {
        String t = plan.tenant_id();
        String s = plan.space_id();
        var old = original(plan, key);
        if (old != null) {
            if (!digest.equals(old.input_digest())) throw new Failure(409, "SUBMISSION_CONFLICT");
            return receipt(old, true);
        }
        var role =
                found(staffStore.read(new StaffStore.StaffAssignment(t, plan.assignment_id(), s)));
        var executor = staff.executor(role, true);
        if (!plan.recipient()
                .equals(
                        "position".equals(role.mode())
                                ? employee.supervisor()
                                : role.principal_id())) throw Failure.forbidden();
        var spec = access.load(t, BODY, plan.body_id());
        var balance = budget.balance(executor);
        if (!Objects.equals(balance.get("ruleRevision"), spec.path("budgetRevision").asLong())
                || (Long) balance.get("limitE8") - (Long) balance.get("spentE8") <= (Long) balance.get("heldE8"))
            throw new Failure(409, "BUDGET_REVIEW");
        long deadline = slot + spec.path("hours").asLong() * 3_600_000L;
        if (slot < role.valid_from() || slot >= role.expires_ms() || slot < plan.effective_ms())
            throw Failure.forbidden();
        var task = cases.create(employee, role, executor, initiator, Fields.string(spec, "text"),
                spec.path("useMemory").asBoolean(), deadline, spec);
        changed(
                staffStore.write(
                        new StaffStore.StaffAccept(
                                t,
                                plan.staff_id(),
                                plan.plan_id(),
                                plan.revision(),
                                plan.source(),
                                key,
                                operation,
                                digest,
                                id(task, "caseId"),
                                id(task, "jobId"),
                                slot,
                                System.currentTimeMillis())));
        return receipt(found(original(plan, key)), false);
    }

    private ObjectNode due(
            StaffStore.StaffPlanView plan, StaffStore.StaffGetView employee, long now) {
        enabled(employee);
        String tenant = plan.tenant_id();
        String id = plan.plan_id();
        var spec = access.load(tenant, BODY, plan.body_id());
        var schedule = clock(plan.kind(), spec);
        long slot = schedule.latest(now);
        var previous = original(plan, String.valueOf(slot));
        if (previous != null) return receipt(previous, true);
        if (slot < plan.next_due()) {
            if (staffStore.read(new StaffStore.StaffPriorSkip(tenant, plan.staff_id(), id, slot))
                            != null
                    || staffStore.read(
                                    new StaffStore.StaffSkipped(tenant, plan.staff_id(), id, slot))
                            != null)
                return object().put("state", "skipped").put("planId", id).put("slot", slot);
            throw new Failure(409, "NOT_DUE");
        }
        boolean late = now - slot >= 60_000;
        boolean eligible = !late || spec.path("catchup").asBoolean()
                && now - slot < spec.path("hours").asLong() * 3_600_000L;
        String decision = !eligible ? "skipped" : late ? "caught_up" : "accepted";
        for (long earlier : schedule.earlier(plan.next_due(), slot))
            staffStore.write(
                    new StaffStore.StaffSkipSlot(
                            tenant,
                            plan.staff_id(),
                            id,
                            plan.revision(),
                            earlier,
                            now,
                            "earlier_slot"));
        if (!eligible)
            staffStore.write(
                    new StaffStore.StaffSkipSlot(
                            tenant,
                            plan.staff_id(),
                            id,
                            plan.revision(),
                            slot,
                            now,
                            spec.path("catchup").asBoolean()
                                    ? "deadline_elapsed"
                                    : "catchup_disabled"));
        changed(
                staffStore.write(
                        new StaffStore.StaffCursor(
                                slot, schedule.next(now), decision, tenant, id, plan.revision())));
        if (!eligible) return object().put("state", decision).put("planId", id).put("slot", slot);
        String key = Secrets.hash(tenant, id, Long.toString(slot));
        return accept(plan, employee, Long.toString(slot), key, key, slot, plan.recipient());
    }

    void tick() {
        for (var tenant : access.config().tenants()) {
            String t = id(tenant, "tenant");
            long now = System.currentTimeMillis();
            var ready =
                    db.transaction(
                            () -> {
                                staffStore.write(new StaffStore.StaffExpirePlans(t, now));
                                staffStore.write(new StaffStore.StaffExpireCases(now, t, now));
                                staffStore.write(new StaffStore.StaffOverdueCases(now, t, now));
                                return staffStore.list(new StaffStore.StaffDue(t, now));
                            });
            for (var row : ready) {
                String plan = row.plan_id();
                try {
                    db.transaction(
                            () -> {
                                var current =
                                        staffStore.read(
                                                new StaffStore.StaffPlan(t, row.space_id(), plan));
                                if (current == null
                                        || current.enabled() == 0
                                        || current.revision() != row.revision()
                                        || current.next_due() > now) return null;
                                var employee =
                                        found(
                                                staffStore.read(
                                                        new StaffStore.StaffGet(
                                                                t,
                                                                row.space_id(),
                                                                current.staff_id())));
                                return due(current, employee, now);
                            });
                } catch (Failure revoked) {
                    if (revoked.isServerError()) continue;
                    db.transaction(
                            () ->
                                    staffStore.write(
                                            new StaffStore.StaffSuspendPlan(
                                                    "review_required", t, plan, row.revision())));
                }
            }
        }
    }
}
