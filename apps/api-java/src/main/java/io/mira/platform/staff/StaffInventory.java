package io.mira.platform.staff;

import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.Fields.id;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.enterprise.InventoryAuthorization;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.Collections;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/** A registration names a duty at the issuer. Each read still requires a fresh, narrow ticket. */
final class StaffInventory implements InventoryAuthorization {
    private final StaffStore staffStore;

    record Grant(String digest, String basis, long until) {}
    private final Database db;
    private final Access access;
    private final StaffAssignments staff;
    private final Map<String, Map<String, JsonNode>> registrations = new TreeMap<>();

    StaffInventory(Database db, Access access, StaffAssignments staff) {
        this.db = db;
        this.staffStore = new StaffStore(this.db);
        this.access = access;
        this.staff = staff;
        for (var entry : access.config().tenants()) {
            String tenant = id(entry, "tenant");
            var items = entry.path("staffInventory");
            if (entry.has("staffInventory") && !items.isArray()) throw Failure.invalid();
            if (!items.isEmpty() && !entry.has("oidc")) throw Failure.invalid();
            for (var item : items) {
                Fields.shape(item, "id", "mode", "spaceId", "staffId", "actor", "sku");
                id(item, "spaceId");
                id(item, "staffId");
                id(item, "actor");
                Fields.choice(item, "mode", "position", "delegated");
                if (!Fields.string(item, "sku").matches("[A-Z0-9][A-Z0-9_-]{1,31}")
                        || registrations.computeIfAbsent(tenant, k -> new TreeMap<>())
                                .putIfAbsent(id(item, "id"), item) != null) throw Failure.invalid();
            }
        }
    }

    Set<String> tenants() {
        return Collections.unmodifiableSet(registrations.keySet());
    }

    // Resolve the actual position from the original dispatch, never from request fields.
    @Override
    public Buyer buyer(Actor a, String job, boolean write) {
        var link = staffStore.read(new StaffStore.StaffSelected(a.tenant(), job, a.space()));
        if (link == null) return null;
        var role = staff.assignment(a, link.assignment_id());
        String supervisor = role.supervisor();
        if (link.trial() != 0
                || !"position".equals(role.mode())
                || !"purchase_fulfillment".equals(
                        access.content(a, "staff.selection", link.memory_selection()).path("tool").asText()))
            throw Failure.forbidden();
        var executor = staff.executor(role, write);
        if (!executor.equals(a)) {
            staff.requireSupervisor(a, staff.profile(a, link.staff_id()));
            access.require(a, "staff.read");
            access.require(a, "jobs.read");
            if (!write) access.require(a, "enterprise.receipt");
        }
        if (write
                && (!staff.canPurchase(role)
                        || !"working".equals(link.state())
                        || link.due_ms() <= System.currentTimeMillis()
                        || !access.eligible(a.tenant(), supervisor, "jobs.read")
                        || !access.eligible(a.tenant(), supervisor, "enterprise.confirm")
                        || !access.eligible(a.tenant(), supervisor, "enterprise.write")))
            throw Failure.forbidden();
        return new Buyer(executor, link.staff_id(), supervisor);
    }

    private boolean eligible(JsonNode choice, StaffStore.StaffAssignmentView role) {
        return choice != null
                && role.space_id().equals(id(choice, "spaceId"))
                && role.staff_id().equals(id(choice, "staffId"))
                && role.mode().equals(id(choice, "mode"))
                && role.principal_id().equals(id(choice, "actor"));
    }

    void choices(ObjectNode target, StaffStore.StaffAssignmentView role) {
        var items = target.putArray("inventory");
        if (!registrations.containsKey(role.tenant_id())) return;
        try {
            staff.requireTool(role, "stock_lookup");
            for (var entry : registrations.get(role.tenant_id()).values())
                if (eligible(entry, role))
                    items.addObject()
                            .put("id", id(entry, "id"))
                            .put("sku", Fields.string(entry, "sku"));
        } catch (Failure hidden) {
            if (hidden.isServerError()) throw hidden;
        }
    }

    private Duty lookup(StaffStore.StaffAssignmentView role, String identifier) {
        String tenant = role.tenant_id();
        var entry = registrations.getOrDefault(tenant, Map.of()).get(identifier);
        if (!eligible(entry, role)) throw Failure.forbidden();
        var employee =
                found(
                        staffStore.read(
                                new StaffStore.StaffGet(tenant, role.space_id(), role.staff_id())));
        if (!"active".equals(employee.state())) throw Failure.forbidden();
        staff.requireTool(role, "stock_lookup");
        var issuer = access.provider(tenant);
        return new Duty(
                identifier,
                role.mode(),
                employee.principal_id(),
                Fields.string(entry, "sku"),
                Secrets.hash(
                        issuer.binding,
                        Secrets.digest(entry),
                        role.assignment_id(),
                        role.contract_hash()),
                null);
    }

    private Grant resolve(Actor actor, Duty duty) {
        if (Thread.holdsLock(db) || !registrations.containsKey(actor.tenant())) throw Failure.forbidden();
        var issuer = access.provider(actor.tenant());
        var decision = issuer.assignment(actor.space(), duty.id());
        if (!"authorized".equals(decision.path("state").asText())) throw Failure.forbidden();
        Fields.shape(decision, "state", "tenant", "team", "actor", "client", "issuer", "assignment",
                "mode", "position", "sku", "basis", "issuedAt", "expiresAt");
        long now = System.currentTimeMillis() / 1000;
        long issued = Fields.positive(decision, "issuedAt");
        long until = Fields.positive(decision, "expiresAt");
        String basis = id(decision, "basis");
        if (issued > now + 1 || until <= now || until <= issued || until - issued > 5 || basis.length() != 43
                || !actor.tenant().equals(id(decision, "tenant")) || !actor.space().equals(id(decision, "team"))
                || !actor.actor().equals(id(decision, "actor")) || !issuer.client.equals(id(decision, "client"))
                || !issuer.issuer.equals(Fields.string(decision, "issuer"))
                || !duty.id().equals(id(decision, "assignment")) || !duty.mode().equals(id(decision, "mode"))
                || !duty.position().equals(id(decision, "position")) || !duty.sku().equals(id(decision, "sku"))
                || duty.basis() != null && !basis.equals(duty.basis())) throw Failure.forbidden();
        return new Grant(duty.digest(), basis, until * 1000);
    }

    Grant authorizePlan(Actor requester, JsonNode input) {
        if (!input.has("inventoryId")) return null;
        record Target(Actor assignee, Duty duty) {}
        var target = db.transaction(() -> {
            access.require(requester, "staff.plan");
            var role = staff.assignment(requester, id(input, "assignmentId"));
            staff.authorize(requester, staff.profile(requester, id(input, "staffId")), role);
            return new Target(staff.executor(role, true), lookup(role, id(input, "inventoryId")));
        });
        return resolve(target.assignee(), target.duty());
    }

    void bind(
            ObjectNode spec, StaffStore.StaffAssignmentView role, String identifier, Grant grant) {
        var duty = lookup(role, identifier);
        if (grant == null || !duty.digest().equals(grant.digest()) || grant.until() <= System.currentTimeMillis())
            throw Failure.forbidden();
        spec.put("inventoryId", duty.id()).put("inventoryDigest", duty.digest()).put("inventoryBasis", grant.basis());
    }

    Duty check(JsonNode spec, StaffStore.StaffAssignmentView role) {
        var duty = lookup(role, id(spec, "inventoryId"));
        if (!duty.digest().equals(Fields.string(spec, "inventoryDigest"))) throw Failure.forbidden();
        return new Duty(duty.id(), duty.mode(), duty.position(), duty.sku(), duty.digest(), id(spec, "inventoryBasis"));
    }

    @Override
    public void refresh(Actor actor, String job) {
        resolve(actor, db.transaction(() -> require(actor, job)));
    }

    // The gateway calls back twice. Both checks reacquire the current staff subject,
    // not the session of the scheduler, plan creator or most recent reader.
    @Override
    public Duty require(Actor actor, String job) {
        var link =
                found(
                        staffStore.read(
                                new StaffStore.StaffSelected(actor.tenant(), job, actor.space())));
        var role = staff.assignment(actor, link.assignment_id());
        if (!actor.equals(staff.executor(role, true))
                || !"working".equals(link.state())
                || link.due_ms() <= System.currentTimeMillis()) throw Failure.forbidden();
        var spec = access.content(actor, "staff.selection", link.memory_selection());
        return check(spec, role);
    }
}
