package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.id;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** The human supervisor, the approved position and a delegated person are distinct principals. */
final class Db03Staff {
    private static final String STAFF_PLANS_SAVE = "staff.plans.save";
    static final Map<String, Set<String>> ROUTES = Map.of(
            "staff", Set.of("list", "todo", "options", "create", "hire", "pause", "resume", "retire", "handoverPreview", "handover"),
            "staff/assignments", Set.of("bind", "revoke"),
            "staff/costs", Set.of("record", "history", "report"),
            "staff/cases", Set.of("open", "read", "supply", "continue", "verify", "close", "retry", "receipt"),
            "staff/memories", Set.of("save", "list", "delete"),
            "staff/plans", Set.of("save", "toggle", "triggerOnce"));

    private final Database db;
    private final Db03Access access;
    private final Db03Deployments deployments;
    private final Db03StaffAssignments roles;
    private final Db03StaffInventory inventory;
    private final Db03StaffCases cases;
    private final Db03StaffPlans plans;
    private final Db03StaffCosts costs;

    Db03Staff(Database db, Db03Access access, Db03Budget budget, Db03Deployments deployments, Db03Jobs jobs,
            Db03Enterprise enterprise) {
        this.db = db;
        this.access = access;
        this.deployments = deployments;
        roles = new Db03StaffAssignments(db, access, deployments);
        inventory = new Db03StaffInventory(db, access, roles);
        if (enterprise != null) enterprise.inventory(inventory);
        else if (!inventory.tenants().isEmpty()) throw Failure.invalid();
        cases = new Db03StaffCases(db, access, roles, inventory, jobs, enterprise);
        plans = new Db03StaffPlans(db, access, roles, inventory, cases, budget);
        costs = new Db03StaffCosts(db, access, roles);
        jobs.staffEvidence((actor, job) -> cases.requireSelection(actor, job, true));
        access.registerStaffValidator(roles::validateGrant);
    }

    void tick() {
        plans.tick();
        for (var tenant : inventory.tenants()) {
            var pending =
                    db.transaction(() -> db.staff.list(new StaffStore.StaffInventoryDue(tenant)));
            for (var row : pending) cases.deliver(tenant, row.job_id());
        }
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        if (a.node() || a.sessionId().startsWith("staff:")) throw Failure.forbidden();
        space(a);
        return switch (op) {
            case "staff.costs.record", "staff.costs.history", "staff.costs.report" ->
                costs.handle(a, op, in);
            case "staff.list", "staff.todo", "staff.options", "staff.cases.read", "staff.memories.list", "staff.handoverPreview" ->
                db.transaction(() -> {
                    access.require(a, "staff.read");
                    return switch (op) {
                        case "staff.list", "staff.todo" -> list(a, in, "staff.todo".equals(op));
                        case "staff.options" -> roles.options(a, in);
                        case "staff.cases.read" -> cases.read(a, in);
                        case "staff.memories.list" -> cases.memories(a, in);
                        default -> preview(a, in);
                    };
                });
            case "staff.plans.triggerOnce" -> {
                var receipt = plans.trigger(a, in);
                if (receipt instanceof JsonNode row && row.has("jobId") && !row.path("duplicate").asBoolean())
                    cases.deliver(a.tenant(), id(row, "jobId"));
                yield receipt;
            }
            default -> {
                String permission = switch (op) {
                    case "staff.create", "staff.hire", "staff.pause", "staff.resume", "staff.retire",
                            "staff.handover" -> "staff.admin";
                    case "staff.assignments.bind", "staff.assignments.revoke" -> "staff.assign";
                    case STAFF_PLANS_SAVE, "staff.plans.toggle" -> "staff.plan";
                    case "staff.memories.save", "staff.memories.delete" -> "staff.memory";
                    case "staff.cases.retry", "staff.cases.receipt", "staff.cases.open", "staff.cases.supply", "staff.cases.continue",
                            "staff.cases.verify", "staff.cases.close" -> "staff.read";
                    default -> throw Failure.invisible();
                };
                var proof = STAFF_PLANS_SAVE.equals(op) ? inventory.authorizePlan(a, in) : null;
                yield access.command(a, op, permission, in, () -> recheck(a, op, in), () -> switch (op) {
                    case "staff.create" -> create(a, in);
                    case "staff.handover" -> transfer(a, in);
                    case "staff.assignments.bind" -> bind(a, in);
                    case "staff.assignments.revoke" -> revoke(a, in);
                    case STAFF_PLANS_SAVE, "staff.plans.toggle" -> plans.change(a, op, in, proof);
                    case "staff.memories.save", "staff.memories.delete" -> cases.edit(a, op, in);
                    case "staff.cases.open" -> cases.open(a, in);
                    case "staff.cases.retry", "staff.cases.receipt" -> cases.purchase(a, op, in, false);
                    case "staff.cases.supply", "staff.cases.continue", "staff.cases.verify",
                            "staff.cases.close" -> cases.advance(a, op, in);
                    default -> lifecycle(a, op, in);
                });
            }
        };
    }

    // A command receipt may identify a private matter or its job. A matching
    // request number alone cannot outlive a handover or revoked assignment.
    private void recheck(Db03Actor a, String op, JsonNode in) {
        if ("staff.cases.open".equals(op) || STAFF_PLANS_SAVE.equals(op)) {
            var role = roles.assignment(a, id(in, "assignmentId"));
            roles.authorize(a, roles.profile(a, id(in, "staffId")), role);
            roles.executor(role, false);
            if (in.has("tool")) access.require(a, "enterprise.write");
        } else if ("staff.cases.retry".equals(op) || "staff.cases.receipt".equals(op)) {
            cases.purchase(a, op, in, true);
        } else if (op.startsWith("staff.cases.")) {
            cases.authorize(a, id(in, "caseId"));
        } else if (op.startsWith("staff.memories.")) {
            var employee = roles.profile(a, id(in, "staffId"));
            var note =
                    found(
                            db.staff.read(
                                    new StaffStore.StaffMemory(
                                            a.tenant(), employee.staff_id(), id(in, "memoryId"))));
            cases.requireOwner(a, employee, note);
        } else if ("staff.plans.toggle".equals(op)) {
            var plan =
                    found(
                            db.staff.read(
                                    new StaffStore.StaffPlan(
                                            a.tenant(), a.space(), id(in, "planId"))));
            var role = roles.assignment(a, plan.assignment_id());
            roles.authorize(a, roles.profile(a, plan.staff_id()), role);
            roles.executor(role, false);
        } else if ("staff.assignments.bind".equals(op)) {
            var employee = roles.profile(a, id(in, "staffId"));
            if ("position".equals(id(in, "mode"))) roles.requireSupervisor(a, employee);
            else roles.personalGrant(a, employee);
        }
    }

    private static ObjectNode summary(StaffStore.StaffGetView staff) {
        return object().put("staffId", staff.staff_id())
                .put("title", staff.title())
                .put("state", staff.state())
                .put("revision", staff.revision())
                .put("supervisor", staff.supervisor());
    }

    private Object list(Db03Actor a, JsonNode in, boolean pending) {
        Fields.shape(in);
        var result = new ArrayList<ObjectNode>();
        var permissions = access.permissions(a);
        boolean manager = permissions.contains("staff.admin");
        boolean canConfirm = permissions.containsAll(Set.of("enterprise.write", "enterprise.confirm", "enterprise.receipt"));
        for (var row : db.staff.list(new StaffStore.StaffList(a.tenant(), a.space()))) {
            boolean supervisor = roles.supervises(a, row);
            if (!supervisor && !manager && !"active".equals(row.state())) continue;
            var item = summary(row);
            var assignments = item.putArray("assignments");
            if (!pending)
                for (var entry :
                        db.staff.list(
                                new StaffStore.StaffAssignments(
                                        a.tenant(), row.staff_id(), System.currentTimeMillis()))) {
                    boolean position = "position".equals(entry.mode());
                    if (position ? supervisor || manager : a.actor().equals(entry.principal_id())) {
                        var grant =
                                assignments
                                        .addObject()
                                        .put("assignmentId", entry.assignment_id())
                                        .put("agentId", entry.agent_id())
                                        .put("version", entry.version())
                                        .put("mode", entry.mode())
                                        .put("expiresMs", entry.expires_ms());
                        if ((!position || supervisor) && "active".equals(row.state()))
                            inventory.choices(grant, entry);
                        if (position
                                && supervisor
                                && "active".equals(row.state())
                                && canConfirm
                                && roles.canPurchase(entry)) grant.put("purchase", true);
                }
            }
            var items = item.putArray("cases");
            for (var c :
                    db.staff.list(
                            new StaffStore.StaffCases(a.tenant(), row.staff_id(), a.actor()))) {
                if (manager
                        && "trial".equals(row.state())
                        && c.trial() == 1
                        && "closed".equals(c.state())
                        && c.verified_digest() != null
                        && row.supervisor().equals(c.verified_by())
                        && !item.has("verifiedCaseId")) item.put("verifiedCaseId", c.case_id());
                if (c.private_owner() == null && !supervisor) continue;
                if (pending && Set.of("closed", "cancelled").contains(c.state())) continue;
                String projected;
                try {
                    if (c.private_owner() != null)
                        roles.executor(roles.assignment(a, c.assignment_id()), false);
                    projected = cases.projected(a, c);
                } catch (Failure revoked) {
                    if (revoked.isServerError()) throw revoked;
                    continue;
                }
                if (pending) {
                    if ("working".equals(projected)) continue;
                    if (!"human".equals(projected) && !permissions.contains("jobs.read")) continue;
                    if (Set.of("waiting", "confirm", "ready", "interaction_required").contains(projected)
                            && !canConfirm) continue;
                    if ("receipt".equals(projected) && !permissions.contains("jobs.resume")) continue;
                    var brief =
                            object().put("staffId", row.staff_id())
                                    .put("caseId", c.case_id())
                                    .put("state", projected);
                    if (!"human".equals(projected)) brief.put("dueMs", c.due_ms());
                    result.add(brief);
                    continue;
                }
                items.addObject()
                        .put("caseId", c.case_id())
                        .put("state", projected)
                        .put("trial", c.trial() == 1)
                        .put("revision", c.revision());
            }
            if (pending) continue;
            item.set("plans", plans.visible(a, row, supervisor));
            result.add(item);
        }
        return Map.of("items", result);
    }

    private Object create(Db03Actor a, JsonNode in) {
        write(in, "staffId", "supervisor", "title");
        revision(in, 0);
        String t = a.tenant();
        String s = a.space();
        String staff = id(in, "staffId");
        String boss = id(in, "supervisor");
        String principal = roles.principal(t, s, staff);
        if (principal == null || principal.equals(boss)) throw Failure.forbidden();
        var person = roles.supervisor(t, s, boss);
        if (db.staff.read(new StaffStore.StaffGet(t, s, staff)) != null) throw conflict();
        changed(db.access.write(new AccessStore.AccessMemberInit(t, principal, "staff", staff, 0)));
        changed(db.access.write(new AccessStore.AccessPrincipalInit(t, principal, principal)));
        changed(db.access.write(new AccessStore.AccessSeedMembership(t, s, principal, "member")));
        long now = System.currentTimeMillis();
        changed(
                db.staff.write(
                        new StaffStore.StaffCreate(
                                t,
                                s,
                                staff,
                                principal,
                                text(in, "title", 100),
                                boss,
                                person.epoch(),
                                person.membership(),
                                now,
                                now)));
        return summary(roles.profile(a, staff));
    }

    private void state(StaffStore.StaffGetView row, String next, String verified) {
        changed(
                db.staff.write(
                        new StaffStore.StaffState(
                                next,
                                verified,
                                System.currentTimeMillis(),
                                row.tenant_id(),
                                row.staff_id(),
                                row.revision())));
    }

    private Object bind(Db03Actor a, JsonNode in) {
        write(in, "staffId", "mode", "agentId", "version", "basisId", "expiresMs");
        String t = a.tenant();
        String staff = id(in, "staffId");
        String mode = choice(in, "mode", "position", "delegated");
        var row = roles.profile(a, staff);
        revision(in, row.revision());
        roles.activeSupervisor(row);
        boolean personal = "delegated".equals(mode);
        if (personal
                ? !"active".equals(row.state())
                : !Set.of("trial", "active").contains(row.state())) throw Failure.forbidden();
        if (!personal) roles.requireSupervisor(a, row);
        String actor = personal ? a.actor() : row.principal_id();
        var person = roles.member(t, a.space(), actor);
        var selection = deployments.current(a, id(in, "basisId"), "staff", false);
        var basis = selection.basis();
        if ("trial".equals(row.state()) && !selection.config().path("collaborators").isEmpty())
            throw Failure.forbidden();
        if (Db03Actor.targetsMember(basis) || !selection.agent().equals(id(in, "agentId"))
                || selection.version() != Fields.positive(in, "version")) throw Failure.forbidden();
        long expires = Fields.positive(in, "expiresMs");
        long now = System.currentTimeMillis();
        if (expires <= now || expires > basis.expires_ms()) throw Failure.invalid();
        db.staff.write(new StaffStore.StaffReplace(t, staff, mode, actor, selection.agent()));
        String assignment = Database.id();
        changed(
                db.staff.write(
                        new StaffStore.StaffAssign(
                                t,
                                assignment,
                                staff,
                                a.space(),
                                mode,
                                actor,
                                person.epoch(),
                                person.membership(),
                                row.supervisor(),
                                selection.id(),
                                selection.agent(),
                                selection.version(),
                                basis.grant_rev(),
                                Db03StaffAssignments.contract(basis),
                                a.actor(),
                                now,
                                expires)));
        roles.executor(roles.assignment(a, assignment), true);
        state(row, row.state(), null);
        return summary(roles.profile(a, staff)).put("assignmentId", assignment).put("mode", mode)
                .put("version", selection.version()).put("basisId", selection.id()).put("expiresMs", expires);
    }

    private Object revoke(Db03Actor a, JsonNode in) {
        write(in, "assignmentId");
        var role = roles.assignment(a, id(in, "assignmentId"));
        var row = roles.profile(a, role.staff_id());
        revision(in, row.revision());
        roles.authorize(a, row, role);
        changed(db.staff.write(new StaffStore.StaffRevoke(a.tenant(), role.assignment_id())));
        db.staff.write(new StaffStore.StaffStopPlan(a.tenant(), role.assignment_id()));
        long now = System.currentTimeMillis();
        db.staff.write(new StaffStore.StaffExpireCases(now, a.tenant(), now));
        state(row, row.state(), null);
        return summary(roles.profile(a, role.staff_id()));
    }

    private void stop(StaffStore.StaffGetView row) {
        String t = row.tenant_id();
        String staff = row.staff_id();
        db.staff.write(new StaffStore.StaffStop(t, staff));
        db.staff.write(new StaffStore.StaffPause(t, staff));
        db.staff.write(new StaffStore.StaffClosePrivate(System.currentTimeMillis(), t, staff));
        db.staff.write(new StaffStore.StaffTakeover(System.currentTimeMillis(), t, staff));
    }

    private Object lifecycle(Db03Actor a, String op, JsonNode in) {
        String staff = id(in, "staffId");
        var row = roles.profile(a, staff);
        revision(in, row.revision());
        String state = row.state();
        if ("staff.hire".equals(op)) {
            write(in, "staffId", "caseId");
            var trial =
                    found(
                            db.staff.read(
                                    new StaffStore.StaffCase(
                                            a.tenant(), a.space(), id(in, "caseId"))));
            if (!"trial".equals(state)
                    || !staff.equals(trial.staff_id())
                    || trial.trial() != 1
                    || !"closed".equals(trial.state())
                    || trial.verified_digest() == null
                    || !row.supervisor().equals(trial.verified_by())) throw conflict();
            var assignee = roles.executor(roles.assignment(a, trial.assignment_id()), true);
            cases.verifyDelivery(a, assignee, trial);
            state(row, "active", trial.case_id());
        } else {
            write(in, "staffId");
            switch (op) {
                case "staff.pause" -> {
                    if (!Set.of("trial", "active").contains(state)) throw conflict();
                    stop(row);
                    state(row, "paused", null);
                }
                case "staff.resume" -> {
                    if (!"paused".equals(state)) throw conflict();
                    roles.activeSupervisor(row);
                    state(row, row.hired_case() == null ? "trial" : "active", null);
                }
                case "staff.retire" -> {
                    if (!"paused".equals(state)
                            || db.staff.read(new StaffStore.StaffOpenWork(a.tenant(), staff))
                                    != null) throw conflict();
                    state(row, "retired", null);
                }
                default -> throw Failure.invisible();
            }
        }
        return summary(roles.profile(a, staff));
    }

    private ObjectNode preview(Db03Actor a, JsonNode in) {
        Fields.shape(in, "staffId", "supervisor");
        access.require(a, "staff.admin");
        return scope(a, roles.profile(a, id(in, "staffId")), id(in, "supervisor"));
    }

    private ObjectNode scope(Db03Actor a, StaffStore.StaffGetView row, String to) {
        String t = a.tenant();
        String staff = row.staff_id();
        var who = roles.supervisor(t, a.space(), to);
        if (to.equals(row.supervisor()) || "retired".equals(row.state())) throw Failure.forbidden();
        var activities =
                db.staff.list(new StaffStore.StaffCases(t, staff, null)).stream()
                        .filter(x -> !Set.of("closed", "cancelled").contains(x.state()))
                        .map(x -> List.of(x.case_id(), x.revision(), x.state()))
                        .toList();
        var notes =
                db.staff.list(new StaffStore.StaffMemories(t, staff, null)).stream()
                        .map(x -> List.of(x.memory_id(), x.revision()))
                        .toList();
        var schedules =
                db.staff.list(new StaffStore.StaffTransferPlans(t, staff)).stream()
                        .map(x -> List.of(x.plan_id(), x.revision(), x.enabled()))
                        .toList();
        String digest =
                Secrets.hash(
                        Json.bytes(
                                List.of(
                                        t,
                                        a.space(),
                                        staff,
                                        row.revision(),
                                        to,
                                        who.epoch(),
                                        who.membership(),
                                        activities,
                                        notes,
                                        schedules)));
        return object().put("staffId", staff).put("cases", activities.size()).put("memories", notes.size())
                .put("plans", schedules.size()).put("digest", digest);
    }

    private Object transfer(Db03Actor a, JsonNode in) {
        write(in, "staffId", "supervisor", "digest");
        String staff = id(in, "staffId");
        String to = id(in, "supervisor");
        var row = roles.profile(a, staff);
        long next = revision(in, row.revision());
        if (!scope(a, row, to).path("digest").asText().equals(Fields.string(in, "digest"))) throw conflict();
        var who = roles.supervisor(a.tenant(), a.space(), to);
        String handover =
                access.handover(a, "staff", staff, row.supervisor(), to, next, id(in, "requestId"));
        stop(row);
        changed(
                db.staff.write(
                        new StaffStore.StaffTransfer(
                                to,
                                who.epoch(),
                                who.membership(),
                                System.currentTimeMillis(),
                                a.tenant(),
                                staff,
                                row.revision())));
        return summary(roles.profile(a, staff)).put("handoverId", handover);
    }
}
