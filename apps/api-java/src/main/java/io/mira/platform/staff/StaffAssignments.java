package io.mira.platform.staff;

import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.Fields.id;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.agents.ToolBinding;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.release.Bindings;
import io.mira.platform.release.Deployments;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.TreeSet;

/** Resolves the supervisor, position or delegated person and rechecks their current authority. */
final class StaffAssignments {
    private final StaffStore staffStore;
    private final Database db;
    private final Access access;
    private final Deployments deployments;
    private record Registration(String tenant, String space, String id) {}
    record Identity(long epoch, long membership) {}
    private final Map<Registration, String> principals = new HashMap<>();
    private final Map<Registration, String> sources = new HashMap<>();

    StaffAssignments(Database db, Access access, Deployments deployments) {
        this.db = db;
        this.staffStore = new StaffStore(this.db);
        this.access = access;
        this.deployments = deployments;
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
    }

    String principal(String tenant, String space, String staff) {
        return principals.get(new Registration(tenant, space, staff));
    }

    StaffStore.StaffGetView profile(Actor actor, String staff) {
        return found(staffStore.read(new StaffStore.StaffGet(actor.tenant(), space(actor), staff)));
    }

    StaffStore.StaffAssignmentView assignment(Actor a, String id) {
        return found(staffStore.read(new StaffStore.StaffAssignment(a.tenant(), id, a.space())));
    }

    Identity member(String tenant, String space, String member) {
        var person = access.currentMember(tenant, member);
        var scope = access.membershipAt(tenant, space, member, System.currentTimeMillis());
        if (person == null || person.node() != 0 || scope == null) throw Failure.forbidden();
        return new Identity(person.identity_epoch(), scope.membership_epoch());
    }

    Identity supervisor(String tenant, String space, String member) {
        if (!access.eligible(tenant, member, "staff.supervise")) throw Failure.forbidden();
        return member(tenant, space, member);
    }

    void activeSupervisor(StaffStore.StaffGetView staff) {
        var identity = supervisor(staff.tenant_id(), staff.space_id(), staff.supervisor());
        if (identity.epoch() != staff.supervisor_epoch()
                || identity.membership() != staff.supervisor_membership())
            throw Failure.forbidden();
    }

    void requireSupervisor(Actor a, StaffStore.StaffGetView staff) {
        access.require(a, "staff.supervise");
        if (!a.actor().equals(staff.supervisor())) throw Failure.forbidden();
        activeSupervisor(staff);
    }

    boolean supervises(Actor actor, StaffStore.StaffGetView row) {
        if (!actor.actor().equals(row.supervisor())) return false;
        try {
            requireSupervisor(actor, row);
            return true;
        } catch (Failure denied) {
            if (denied.isServerError()) throw denied;
            return false;
        }
    }

    String source(String tenant, String space, String code) {
        String actor = sources.get(new Registration(tenant, space, code));
        if (actor == null || !access.eligible(tenant, actor, "staff.event")) throw Failure.forbidden();
        member(tenant, space, actor);
        return actor;
    }

    Object options(Actor a, JsonNode in) {
        Fields.shape(in);
        var allowed = access.permissions(a);
        var ids = new TreeSet<String>();
        var people = new TreeSet<String>();
        var events = new TreeSet<String>();
        var releases = new ArrayList<ObjectNode>();
        if (allowed.contains("staff.admin")) {
            for (var registered : principals.keySet()) {
                if (a.tenant().equals(registered.tenant())
                        && a.space().equals(registered.space())
                        && staffStore.read(
                                        new StaffStore.StaffGet(
                                                a.tenant(), a.space(), registered.id()))
                                == null) ids.add(registered.id());
            }
            for (var tenant : access.config().tenants()) {
                if (!a.tenant().equals(id(tenant, "tenant"))) continue;
                for (var member : tenant.path("members")) {
                    String actor = id(member, "actor");
                    if (access.eligible(a.tenant(), actor, "staff.supervise")
                            && access.membershipAt(
                                            a.tenant(),
                                            a.space(),
                                            actor,
                                            System.currentTimeMillis())
                                    != null) people.add(actor);
                }
            }
        }
        if (allowed.contains("staff.assign")) {
            for (var item : deployments.visible(a, null, "staff")) {
                if (!Actor.targetsMember(item.basis())) releases.add(item.summary());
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

    static String contract(Projections.GrantGetView basis) {
        return Secrets.hash(
                basis.basis_id(),
                basis.agent_id(),
                Long.toString(basis.version()),
                basis.target_id(),
                basis.accepted_fields(),
                basis.payer(),
                Long.toString(basis.grant_rev()));
    }

    void authorize(Actor a, StaffStore.StaffGetView row, StaffStore.StaffAssignmentView role) {
        if (!row.staff_id().equals(role.staff_id())) throw Failure.forbidden();
        if ("position".equals(role.mode())) requireSupervisor(a, row);
        else if (!a.actor().equals(role.principal_id())) throw Failure.forbidden();
    }

    void personalGrant(Actor a, StaffStore.StaffGetView row) {
        for (var role :
                staffStore.list(
                        new StaffStore.StaffAssignments(
                                a.tenant(), row.staff_id(), System.currentTimeMillis()))) {
            if ("delegated".equals(role.mode()) && a.actor().equals(role.principal_id())) {
                executor(role, true);
                return;
            }
        }
        throw Failure.forbidden();
    }

    // Access invokes this for every recovered execution as well as at initial
    // dispatch. Never consult a creator's session or a default deployment.
    long validateGrant(String tenant, String space, String actor, String id) {
        var role = found(staffStore.read(new StaffStore.StaffAssignment(tenant, id, space)));
        var row = found(staffStore.read(new StaffStore.StaffGet(tenant, space, role.staff_id())));
        activeSupervisor(row);
        long now = System.currentTimeMillis();
        var identity = member(tenant, space, actor);
        var basis = found(deployments.grant(tenant, role.basis_id()));
        boolean position = "position".equals(role.mode());
        if (!Objects.equals(principal(tenant, space, row.staff_id()), row.principal_id())
                || !actor.equals(role.principal_id())
                || !role.supervisor().equals(row.supervisor())
                || position != actor.equals(row.principal_id())
                || !position && !access.eligible(tenant, actor, "staff.assign")
                || identity.epoch() != role.identity_epoch()
                || identity.membership() != role.membership_epoch()
                || now < role.valid_from()
                || now >= role.expires_ms()
                || "revoked".equals(role.state())
                || !("active".equals(row.state()) || position && "trial".equals(row.state()))
                || !contract(basis).equals(role.contract_hash())) throw Failure.forbidden();
        return role.revision();
    }

    boolean canPurchase(StaffStore.StaffAssignmentView role) {
        if (!"position".equals(role.mode())) return false;
        try {
            requireTool(role, "purchase_fulfillment");
            return true;
        } catch (Failure hidden) {
            if (hidden.isServerError()) throw hidden;
            return false;
        }
    }

    JsonNode requireTool(StaffStore.StaffAssignmentView role, String name) {
        var who = executor(role, true);
        var route = deployments.current(who, role.basis_id(), "staff", false);
        access.require(who, "enterprise.write");
        access.require(who, "enterprise.receipt");
        var tool = ToolBinding.find(route.config(), name);
        if (!Bindings.fields(route.basis()).contains("tools") || tool == null) throw Failure.forbidden();
        return tool;
    }

    Actor executor(StaffStore.StaffAssignmentView role, boolean fresh) {
        if (fresh && !"current".equals(role.state())) throw Failure.forbidden();
        var actor =
                access.staff(
                        role.tenant_id(),
                        role.space_id(),
                        role.principal_id(),
                        role.assignment_id());
        var selection = deployments.current(actor, role.basis_id(), "staff", !fresh);
        if (selection.version() != role.version() || !selection.agent().equals(role.agent_id()))
            throw Failure.forbidden();
        return actor;
    }
}
