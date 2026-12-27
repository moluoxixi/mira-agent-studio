package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.choice;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.Fields.id;

/** The human supervisor, the approved position and a delegated person are distinct principals. */
final class Db03Staff {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "staff", Set.of("list", "todo", "options", "create", "hire", "pause", "resume", "retire", "handoverPreview", "handover"),
            "staff/assignments", Set.of("bind", "revoke"),
            "staff/costs", Set.of("record", "history", "report"),
            "staff/cases", Set.of("open", "read", "supply", "continue", "verify", "close", "retry", "receipt"),
            "staff/memories", Set.of("save", "list", "delete"),
            "staff/plans", Set.of("save", "toggle", "triggerOnce"));

    final Database db;
    final Db03Access access;
    private final Db03Deployments deployments;
    private final Db03StaffCases cases;
    private final Db03StaffPlans plans;
    final Db03StaffInventory inventory;
    private record Registration(String tenant, String space, String id) {}
    private record Identity(long epoch, long membership) {}
    private final Map<Registration, String> principals = new HashMap<>();
    private final Map<Registration, String> sources = new HashMap<>();

    Db03Staff(Database db, Db03Access access, Db03Budget budget, Db03Deployments deployments, Db03Jobs jobs) {
        this(db, access, budget, deployments, jobs, null);
    }

    Db03Staff(Database db, Db03Access access, Db03Budget budget, Db03Deployments deployments, Db03Jobs jobs,
            Db03Enterprise enterprise) {
        this.db = db;
        this.access = access;
        this.deployments = deployments;
        cases = new Db03StaffCases(this, jobs);
        jobs.staffEvidence((actor, job) -> cases.requireSelection(actor, job, true));
        plans = new Db03StaffPlans(this, cases, budget);
        var seen = new HashSet<List<String>>();
        for (var entry : access.config().tenants()) {
            var tenant = id(entry, "tenant");
            for (var p : entry.path("staffPrincipals")) {
                Fields.shape(p, "spaceId", "staffId", "principal");
                String principal = id(p, "principal");
                var key = new Registration(tenant, id(p, "spaceId"), id(p, "staffId"));
                if (principals.putIfAbsent(key, principal) != null || !seen.add(List.of(tenant, principal)))
                    throw Failure.invalid();
            }
            for (var e : entry.path("staffEventSources")) {
                Fields.shape(e, "spaceId", "source", "actor");
                var key = new Registration(tenant, id(e, "spaceId"), id(e, "source"));
                if (sources.putIfAbsent(key, id(e, "actor")) != null) throw Failure.invalid();
            }
        }
        inventory = new Db03StaffInventory(this, enterprise, jobs);
        access.registerStaffValidator(this::validateGrant);
    }

    void tick() {
        plans.tick();
        inventory.tick();
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        if (a.node() || a.sessionId().startsWith("staff:")) throw Failure.forbidden();
        space(a);
        return switch (op) {
            case "staff.costs.record", "staff.costs.history", "staff.costs.report" ->
                new Db03StaffCosts(this).handle(a, op, in);
            case "staff.list", "staff.todo", "staff.options", "staff.cases.read", "staff.memories.list", "staff.handoverPreview" ->
                db.transaction(() -> {
                    access.require(a, "staff.read");
                    return switch (op) {
                        case "staff.list", "staff.todo" -> list(a, in, "staff.todo".equals(op));
                        case "staff.options" -> options(a, in);
                        case "staff.cases.read" -> cases.read(a, in);
                        case "staff.memories.list" -> cases.memories(a, in);
                        default -> preview(a, in);
                    };
                });
            case "staff.plans.triggerOnce" -> {
                var receipt = plans.trigger(a, in);
                if (receipt instanceof JsonNode row && row.has("jobId") && !row.path("duplicate").asBoolean())
                    inventory.deliver(a.tenant(), id(row, "jobId"));
                yield receipt;
            }
            default -> {
                String permission = switch (op) {
                    case "staff.create", "staff.hire", "staff.pause", "staff.resume", "staff.retire",
                            "staff.handover" -> "staff.admin";
                    case "staff.assignments.bind", "staff.assignments.revoke" -> "staff.assign";
                    case "staff.plans.save", "staff.plans.toggle" -> "staff.plan";
                    case "staff.memories.save", "staff.memories.delete" -> "staff.memory";
                    case "staff.cases.retry", "staff.cases.receipt", "staff.cases.open", "staff.cases.supply", "staff.cases.continue",
                            "staff.cases.verify", "staff.cases.close" -> "staff.read";
                    default -> throw Failure.invisible();
                };
                var proof = op.equals("staff.plans.save") ? inventory.authorizePlan(a, in) : null;
                yield access.command(a, op, permission, in, () -> recheck(a, op, in), () -> switch (op) {
                    case "staff.create" -> create(a, in);
                    case "staff.handover" -> transfer(a, in);
                    case "staff.assignments.bind" -> bind(a, in);
                    case "staff.assignments.revoke" -> revoke(a, in);
                    case "staff.plans.save", "staff.plans.toggle" -> plans.change(a, op, in, proof);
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
        if (op.equals("staff.cases.open") || op.equals("staff.plans.save")) {
            var role = assignment(a, id(in, "assignmentId"));
            authorize(a, profile(a, id(in, "staffId")), role);
            executor(role, false);
            if (in.has("tool")) access.require(a, "enterprise.write");
        } else if (op.equals("staff.cases.retry") || op.equals("staff.cases.receipt")) {
            cases.purchase(a, op, in, true);
        } else if (op.startsWith("staff.cases.")) {
            cases.authorize(a, id(in, "caseId"));
        } else if (op.startsWith("staff.memories.")) {
            var employee = profile(a, id(in, "staffId"));
            var note = found(db.one("staff.memory", a.tenant(), employee.text("staff_id"), id(in, "memoryId")));
            cases.requireOwner(a, employee, note);
        } else if (op.equals("staff.plans.toggle")) {
            var plan = found(db.one("staff.plan", a.tenant(), a.space(), id(in, "planId")));
            var role = assignment(a, plan.text("assignment_id"));
            authorize(a, profile(a, plan.text("staff_id")), role);
            executor(role, false);
        } else if (op.equals("staff.assignments.bind")) {
            var employee = profile(a, id(in, "staffId"));
            if ("position".equals(id(in, "mode"))) requireSupervisor(a, employee);
            else personalGrant(a, employee);
        }
    }

    Row profile(Db03Actor actor, String staff) {
        return found(db.one("staff.get", actor.tenant(), space(actor), staff));
    }

    Row assignment(Db03Actor a, String id) {
        return found(db.one("staff.assignment", a.tenant(), id, a.space()));
    }

    private Identity member(String tenant, String space, String member) {
        var person = db.one("access.current", tenant, member);
        var scope = db.one("access.space", tenant, space, member, System.currentTimeMillis());
        if (person == null || person.number("node") != 0 || scope == null) throw Failure.forbidden();
        return new Identity(person.number("identity_epoch"), scope.number("membership_epoch"));
    }

    private Identity supervisor(String tenant, String space, String member) {
        if (!access.eligible(tenant, member, "staff.supervise")) throw Failure.forbidden();
        return member(tenant, space, member);
    }

    private void activeSupervisor(Row staff) {
        var identity = supervisor(staff.text("tenant_id"), staff.text("space_id"), staff.text("supervisor"));
        if (identity.epoch() != staff.number("supervisor_epoch")
                || identity.membership() != staff.number("supervisor_membership")) throw Failure.forbidden();
    }

    void requireSupervisor(Db03Actor a, Row staff) {
        access.require(a, "staff.supervise");
        if (!a.actor().equals(staff.text("supervisor"))) throw Failure.forbidden();
        activeSupervisor(staff);
    }

    private boolean supervises(Db03Actor actor, Row row) {
        if (!actor.actor().equals(row.text("supervisor"))) return false;
        try {
            requireSupervisor(actor, row);
            return true;
        } catch (Failure denied) {
            if (denied.status >= 500) throw denied;
            return false;
        }
    }

    String source(String tenant, String space, String code) {
        String actor = sources.get(new Registration(tenant, space, code));
        if (actor == null || !access.eligible(tenant, actor, "staff.event")) throw Failure.forbidden();
        member(tenant, space, actor);
        return actor;
    }

    private static ObjectNode summary(Row staff) {
        return object().put("staffId", staff.text("staff_id")).put("title", staff.text("title"))
                .put("state", staff.text("state")).put("revision", staff.number("revision"))
                .put("supervisor", staff.text("supervisor"));
    }

    private Object options(Db03Actor a, JsonNode in) {
        Fields.shape(in);
        var allowed = access.permissions(a);
        var ids = new java.util.TreeSet<String>();
        var people = new java.util.TreeSet<String>();
        var events = new java.util.TreeSet<String>();
        var releases = new ArrayList<ObjectNode>();
        if (allowed.contains("staff.admin")) {
            for (var registered : principals.keySet()) {
                if (a.tenant().equals(registered.tenant()) && a.space().equals(registered.space())
                        && db.one("staff.get", a.tenant(), a.space(), registered.id()) == null)
                    ids.add(registered.id());
            }
            for (var tenant : access.config().tenants()) {
                if (!a.tenant().equals(id(tenant, "tenant"))) continue;
                for (var member : tenant.path("members")) {
                    String actor = id(member, "actor");
                    if (access.eligible(a.tenant(), actor, "staff.supervise")
                            && db.one("access.space", a.tenant(), a.space(), actor, System.currentTimeMillis()) != null)
                        people.add(actor);
                }
            }
        }
        if (allowed.contains("staff.assign")) {
            for (var item : deployments.visible(a, null, "staff")) {
                if (!Db03Bindings.direct(item.basis())) releases.add(item.summary());
            }
        }
        if (allowed.contains("staff.plan"))
            for (var entry : sources.entrySet()) {
                var registered = entry.getKey();
                if (a.tenant().equals(registered.tenant()) && a.space().equals(registered.space())
                        && access.eligible(a.tenant(), entry.getValue(), "staff.event")) events.add(registered.id());
            }
        return Map.of("staffIds", ids, "supervisors", people, "releases", releases, "sources", events);
    }

    private Object list(Db03Actor a, JsonNode in, boolean pending) {
        Fields.shape(in);
        var result = new ArrayList<ObjectNode>();
        var permissions = access.permissions(a);
        boolean manager = permissions.contains("staff.admin");
        boolean canConfirm = permissions.containsAll(Set.of("enterprise.write", "enterprise.confirm", "enterprise.receipt"));
        for (var row : db.all("staff.list", a.tenant(), a.space())) {
            boolean supervisor = supervises(a, row);
            if (!supervisor && !manager && !"active".equals(row.text("state"))) continue;
            var item = summary(row);
            var assignments = item.putArray("assignments");
            if (!pending) for (var entry : db.all("staff.assignments", a.tenant(), row.text("staff_id"), System.currentTimeMillis())) {
                boolean position = "position".equals(entry.text("mode"));
                if (position ? supervisor || manager : a.actor().equals(entry.text("principal_id"))) {
                    var grant = assignments.addObject().put("assignmentId", entry.text("assignment_id"))
                            .put("agentId", entry.text("agent_id")).put("version", entry.number("version"))
                            .put("mode", entry.text("mode")).put("expiresMs", entry.number("expires_ms"));
                    if ((!position || supervisor) && "active".equals(row.text("state")))
                        inventory.choices(grant, entry);
                    if (position && supervisor && "active".equals(row.text("state"))
                            && canConfirm && canPurchase(entry))
                        grant.put("purchase", true);
                }
            }
            var items = item.putArray("cases");
            for (var c : db.all("staff.cases", a.tenant(), row.text("staff_id"), a.actor())) {
                if (manager && row.text("state").equals("trial") && c.number("trial") == 1
                        && "closed".equals(c.text("state")) && c.text("verified_digest") != null
                        && row.text("supervisor").equals(c.text("verified_by")) && !item.has("verifiedCaseId"))
                    item.put("verifiedCaseId", c.text("case_id"));
                if (c.text("private_owner") == null && !supervisor) continue;
                if (pending && Set.of("closed", "cancelled").contains(c.text("state"))) continue;
                String projected;
                try {
                    if (c.text("private_owner") != null) executor(assignment(a, c.text("assignment_id")), false);
                    projected = cases.projected(a, c);
                } catch (Failure revoked) {
                    if (revoked.status >= 500) throw revoked;
                    continue;
                }
                if (pending) {
                    if ("working".equals(projected)) continue;
                    if (!"human".equals(projected) && !permissions.contains("jobs.read")) continue;
                    if (Set.of("waiting", "confirm", "ready", "interaction_required").contains(projected)
                            && !canConfirm) continue;
                    if ("receipt".equals(projected) && !permissions.contains("jobs.resume")) continue;
                    var brief = object().put("staffId", row.text("staff_id")).put("caseId", c.text("case_id"))
                            .put("state", projected);
                    if (!"human".equals(projected)) brief.put("dueMs", c.number("due_ms"));
                    result.add(brief);
                    continue;
                }
                items.addObject().put("caseId", c.text("case_id")).put("state", projected)
                        .put("trial", c.number("trial") == 1).put("revision", c.number("revision"));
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
        String t = a.tenant(), s = a.space(), staff = id(in, "staffId"), boss = id(in, "supervisor");
        String principal = principals.get(new Registration(t, s, staff));
        if (principal == null || principal.equals(boss)) throw Failure.forbidden();
        var person = supervisor(t, s, boss);
        if (db.one("staff.get", t, s, staff) != null) throw conflict();
        changed(db.update("access.memberInit", t, principal, "staff", staff, 0));
        changed(db.update("access.principalInit", t, principal, principal));
        changed(db.update("access.seedMembership", t, s, principal, "member"));
        long now = System.currentTimeMillis();
        changed(db.update("staff.create", t, s, staff, principal, text(in, "title", 100), boss,
                person.epoch(), person.membership(), now, now));
        return summary(profile(a, staff));
    }

    private void state(Row row, String next, String verified) {
        changed(db.update("staff.state", next, verified, System.currentTimeMillis(),
                row.text("tenant_id"), row.text("staff_id"), row.number("revision")));
    }

    private static String contract(Row basis) {
        return Secrets.hash(basis.text("basis_id"), basis.text("agent_id"), Long.toString(basis.number("version")),
                basis.text("target_id"), basis.text("accepted_fields"), basis.text("payer"),
                Long.toString(basis.number("grant_rev")));
    }

    private Object bind(Db03Actor a, JsonNode in) {
        write(in, "staffId", "mode", "agentId", "version", "basisId", "expiresMs");
        String t = a.tenant(), staff = id(in, "staffId"), mode = choice(in, "mode", "position", "delegated");
        var row = profile(a, staff);
        revision(in, row.number("revision"));
        activeSupervisor(row);
        boolean personal = "delegated".equals(mode);
        if (personal ? !"active".equals(row.text("state")) : !Set.of("trial", "active").contains(row.text("state")))
            throw Failure.forbidden();
        if (!personal) requireSupervisor(a, row);
        String actor = personal ? a.actor() : row.text("principal_id");
        var person = member(t, a.space(), actor);
        var selection = deployments.current(a, id(in, "basisId"), "staff", false);
        var basis = selection.basis();
        if ("trial".equals(row.text("state")) && !selection.config().path("collaborators").isEmpty())
            throw Failure.forbidden();
        if (Db03Bindings.direct(basis) || !selection.agent().equals(id(in, "agentId"))
                || selection.version() != Fields.positive(in, "version")) throw Failure.forbidden();
        long expires = Fields.positive(in, "expiresMs"), now = System.currentTimeMillis();
        if (expires <= now || expires > basis.number("expires_ms")) throw Failure.invalid();
        db.update("staff.replace", t, staff, mode, actor, selection.agent());
        String assignment = Database.id();
        changed(db.update("staff.assign", t, assignment, staff, a.space(), mode, actor, person.epoch(),
                person.membership(), row.text("supervisor"), selection.id(), selection.agent(), selection.version(),
                basis.number("grant_rev"), contract(basis), a.actor(), now, expires));
        executor(assignment(a, assignment), true);
        state(row, row.text("state"), null);
        return summary(profile(a, staff)).put("assignmentId", assignment).put("mode", mode)
                .put("version", selection.version()).put("basisId", selection.id()).put("expiresMs", expires);
    }

    private Object revoke(Db03Actor a, JsonNode in) {
        write(in, "assignmentId");
        var role = assignment(a, id(in, "assignmentId"));
        var row = profile(a, role.text("staff_id"));
        revision(in, row.number("revision"));
        authorize(a, row, role);
        changed(db.update("staff.revoke", a.tenant(), role.text("assignment_id")));
        db.update("staff.stopPlan", a.tenant(), role.text("assignment_id"));
        long now = System.currentTimeMillis();
        db.update("staff.expireCases", now, a.tenant(), now);
        state(row, row.text("state"), null);
        return summary(profile(a, role.text("staff_id")));
    }

    void authorize(Db03Actor a, Row row, Row role) {
        if (!row.text("staff_id").equals(role.text("staff_id"))) throw Failure.forbidden();
        if ("position".equals(role.text("mode"))) requireSupervisor(a, row);
        else if (!a.actor().equals(role.text("principal_id"))) throw Failure.forbidden();
    }

    void personalGrant(Db03Actor a, Row row) {
        for (var role : db.all("staff.assignments", a.tenant(), row.text("staff_id"), System.currentTimeMillis())) {
            if ("delegated".equals(role.text("mode")) && a.actor().equals(role.text("principal_id"))) {
                executor(role, true);
                return;
            }
        }
        throw Failure.forbidden();
    }

    // Access invokes this for every recovered execution as well as at initial
    // dispatch. Never consult a creator's session or a default deployment.
    private long validateGrant(String tenant, String space, String actor, String id) {
        var role = found(db.one("staff.assignment", tenant, id, space));
        var row = found(db.one("staff.get", tenant, space, role.text("staff_id")));
        activeSupervisor(row);
        long now = System.currentTimeMillis();
        var identity = member(tenant, space, actor);
        var registration = new Registration(tenant, space, row.text("staff_id"));
        var basis = found(db.one("grant.get", tenant, role.text("basis_id")));
        boolean position = "position".equals(role.text("mode"));
        if (!Objects.equals(principals.get(registration), row.text("principal_id"))
                || !actor.equals(role.text("principal_id")) || !role.text("supervisor").equals(row.text("supervisor"))
                || position != actor.equals(row.text("principal_id")) || !position && !access.eligible(tenant, actor, "staff.assign")
                || identity.epoch() != role.number("identity_epoch") || identity.membership() != role.number("membership_epoch")
                || now < role.number("valid_from") || now >= role.number("expires_ms") || "revoked".equals(role.text("state"))
                || !(row.text("state").equals("active") || position && row.text("state").equals("trial"))
                || !contract(basis).equals(role.text("contract_hash"))) throw Failure.forbidden();
        return role.number("revision");
    }

    boolean canPurchase(Row role) {
        if (!"position".equals(role.text("mode"))) return false;
        try {
            requireTool(role, "purchase_fulfillment");
            return true;
        } catch (Failure hidden) {
            if (hidden.status >= 500) throw hidden;
            return false;
        }
    }

    void requireInventory(Row role) { requireTool(role, "stock_lookup"); }

    private void requireTool(Row role, String name) {
        var who = executor(role, true);
        var route = deployments.current(who, role.text("basis_id"), "staff", false);
        access.require(who, "enterprise.write");
        access.require(who, "enterprise.receipt");
        if (!Db03Bindings.fields(route.basis()).contains("tools")
                || !route.config().path("tools").valueStream().anyMatch(t -> name.equals(t.asText())))
            throw Failure.forbidden();
    }

    Db03Actor executor(Row role, boolean fresh) {
        if (fresh && !"current".equals(role.text("state"))) throw Failure.forbidden();
        var actor = access.staff(role.text("tenant_id"), role.text("space_id"), role.text("principal_id"),
                role.text("assignment_id"));
        var selection = deployments.current(actor, role.text("basis_id"), "staff", !fresh);
        if (selection.version() != role.number("version") || !selection.agent().equals(role.text("agent_id")))
            throw Failure.forbidden();
        return actor;
    }

    private void stop(Row row) {
        String t = row.text("tenant_id"), staff = row.text("staff_id");
        db.update("staff.stop", t, staff);
        db.update("staff.pause", t, staff);
        db.update("staff.closePrivate", System.currentTimeMillis(), t, staff);
        db.update("staff.takeover", System.currentTimeMillis(), t, staff);
    }

    private Object lifecycle(Db03Actor a, String op, JsonNode in) {
        String staff = id(in, "staffId");
        var row = profile(a, staff);
        revision(in, row.number("revision"));
        String state = row.text("state");
        if ("staff.hire".equals(op)) {
            write(in, "staffId", "caseId");
            var trial = found(db.one("staff.case", a.tenant(), a.space(), id(in, "caseId")));
            if (!"trial".equals(state) || !staff.equals(trial.text("staff_id")) || trial.number("trial") != 1
                    || !"closed".equals(trial.text("state")) || trial.text("verified_digest") == null
                    || !row.text("supervisor").equals(trial.text("verified_by"))) throw conflict();
            var assignee = executor(assignment(a, trial.text("assignment_id")), true);
            cases.verifyDelivery(a, assignee, trial);
            state(row, "active", trial.text("case_id"));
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
                    activeSupervisor(row);
                    state(row, row.text("hired_case") == null ? "trial" : "active", null);
                }
                case "staff.retire" -> {
                    if (!"paused".equals(state) || db.one("staff.openWork", a.tenant(), staff) != null) throw conflict();
                    state(row, "retired", null);
                }
                default -> throw Failure.invisible();
            }
        }
        return summary(profile(a, staff));
    }

    private ObjectNode preview(Db03Actor a, JsonNode in) {
        Fields.shape(in, "staffId", "supervisor");
        access.require(a, "staff.admin");
        return scope(a, profile(a, id(in, "staffId")), id(in, "supervisor"));
    }

    private ObjectNode scope(Db03Actor a, Row row, String to) {
        String t = a.tenant(), staff = row.text("staff_id");
        var who = supervisor(t, a.space(), to);
        if (to.equals(row.text("supervisor")) || "retired".equals(row.text("state"))) throw Failure.forbidden();
        var activities = db.all("staff.cases", t, staff, (Object) null).stream()
                .filter(x -> !Set.of("closed", "cancelled").contains(x.text("state")))
                .map(x -> List.of(x.text("case_id"), x.number("revision"), x.text("state"))).toList();
        var notes = db.all("staff.memories", t, staff, (Object) null).stream()
                .map(x -> List.of(x.text("memory_id"), x.number("revision"))).toList();
        var schedules = db.all("staff.transferPlans", t, staff).stream()
                .map(x -> List.of(x.text("plan_id"), x.number("revision"), x.number("enabled"))).toList();
        String digest = Secrets.hash(Json.bytes(List.of(t, a.space(), staff, row.number("revision"), to,
                who.epoch(), who.membership(), activities, notes, schedules)));
        return object().put("staffId", staff).put("cases", activities.size()).put("memories", notes.size())
                .put("plans", schedules.size()).put("digest", digest);
    }

    private Object transfer(Db03Actor a, JsonNode in) {
        write(in, "staffId", "supervisor", "digest");
        String staff = id(in, "staffId"), to = id(in, "supervisor");
        var row = profile(a, staff);
        long next = revision(in, row.number("revision"));
        if (!scope(a, row, to).path("digest").asText().equals(Fields.string(in, "digest"))) throw conflict();
        var who = supervisor(a.tenant(), a.space(), to);
        String handover = access.handover(a, "staff", staff, row.text("supervisor"), to, next, id(in, "requestId"));
        stop(row);
        changed(db.update("staff.transfer", to, who.epoch(), who.membership(), System.currentTimeMillis(),
                a.tenant(), staff, row.number("revision")));
        return summary(profile(a, staff)).put("handoverId", handover);
    }
}
