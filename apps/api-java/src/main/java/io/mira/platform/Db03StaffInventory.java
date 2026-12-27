package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;

import java.util.Map;
import java.util.TreeMap;

import static io.mira.platform.DomainInput.found;
import static io.mira.platform.Fields.id;

/** A registration names a duty at the issuer. Each read still requires a fresh, narrow ticket. */
final class Db03StaffInventory {
    record Duty(String id, String mode, String position, String sku, String digest, String basis) {}
    record Grant(String digest, String basis, long until) {}
    private final Map<String, Db03Issuer> issuers = new TreeMap<>();
    private record Work(Db03Actor actor, String state) {}
    private final Db03Staff staff;
    private final Database db;
    private final Db03Enterprise enterprise;
    private final Db03Jobs jobs;
    private final Map<String, Map<String, JsonNode>> registrations = new TreeMap<>();

    Db03StaffInventory(Db03Staff staff, Db03Enterprise enterprise, Db03Jobs jobs) {
        this.staff = staff;
        this.db = staff.db;
        this.enterprise = enterprise;
        this.jobs = jobs;
        if (enterprise != null) enterprise.inventory(this);
        for (var entry : staff.access.config().tenants()) {
            String tenant = id(entry, "tenant");
            if (entry.has("staffInventory") && !entry.path("staffInventory").isArray()) throw Failure.invalid();
            if (!entry.path("staffInventory").isEmpty()) {
                if (enterprise == null || !entry.has("oidc")) throw Failure.invalid();
                issuers.put(tenant, new Db03Issuer(staff.access.config(), entry));
            }
            for (var item : entry.path("staffInventory")) {
                Fields.shape(item, "id", "mode", "spaceId", "staffId", "actor", "sku");
                id(item, "spaceId");
                id(item, "staffId");
                id(item, "actor");
                DomainInput.choice(item, "mode", "position", "delegated");
                if (enterprise == null || !Fields.string(item, "sku").matches("[A-Z0-9][A-Z0-9_-]{1,31}")
                        || registrations.computeIfAbsent(tenant, k -> new TreeMap<>())
                                .putIfAbsent(id(item, "id"), item) != null) throw Failure.invalid();
            }
        }
    }

    record Buyer(Db03Actor actor, String staffId, String approver) {}

    // Resolve the actual position from the original dispatch, never from request fields.
    Buyer buyer(Db03Actor a, String job, boolean write) {
        var link = db.one("staff.selected", a.tenant(), job, a.space());
        if (link == null) return null;
        var role = staff.assignment(a, link.text("assignment_id"));
        String supervisor = role.text("supervisor");
        if (link.number("trial") != 0 || !"position".equals(role.text("mode"))
                || !"purchase_fulfillment".equals(staff.access.content(a, "staff.selection",
                        link.text("memory_selection")).path("tool").asText())) throw Failure.forbidden();
        var executor = staff.executor(role, write);
        if (!executor.equals(a)) {
            staff.requireSupervisor(a, staff.profile(a, link.text("staff_id")));
            staff.access.require(a, "staff.read");
            staff.access.require(a, "jobs.read");
            if (!write) staff.access.require(a, "enterprise.receipt");
        }
        if (write && (!staff.canPurchase(role) || !"working".equals(link.text("state"))
                || link.number("due_ms") <= System.currentTimeMillis()
                || !staff.access.eligible(a.tenant(), supervisor, "jobs.read")
                || !staff.access.eligible(a.tenant(), supervisor, "enterprise.confirm")
                || !staff.access.eligible(a.tenant(), supervisor, "enterprise.write")))
            throw Failure.forbidden();
        return new Buyer(executor, link.text("staff_id"), supervisor);
    }

    private boolean eligible(JsonNode choice, Row role) {
        return choice != null && role.text("space_id").equals(id(choice, "spaceId"))
                && role.text("staff_id").equals(id(choice, "staffId"))
                && role.text("mode").equals(id(choice, "mode"))
                && role.text("principal_id").equals(id(choice, "actor"));
    }

    void choices(ObjectNode target, Row role) {
        var items = target.putArray("inventory");
        if (!registrations.containsKey(role.text("tenant_id"))) return;
        try {
            staff.requireInventory(role);
            for (var entry : registrations.get(role.text("tenant_id")).values())
                if (eligible(entry, role))
                    items.addObject().put("id", id(entry, "id")).put("sku", Fields.string(entry, "sku"));
        } catch (Failure hidden) {
            if (hidden.status >= 500) throw hidden;
        }
    }

    private Duty lookup(Row role, String identifier) {
        String tenant = role.text("tenant_id");
        var entry = registrations.getOrDefault(tenant, Map.of()).get(identifier);
        if (!eligible(entry, role)) throw Failure.forbidden();
        var employee = found(db.one("staff.get", tenant, role.text("space_id"), role.text("staff_id")));
        if (!"active".equals(employee.text("state"))) throw Failure.forbidden();
        staff.requireInventory(role);
        var issuer = issuers.get(tenant);
        return new Duty(identifier, role.text("mode"), employee.text("principal_id"),
                Fields.string(entry, "sku"), Secrets.hash(issuer.binding, Db03Access.digest(entry),
                        role.text("assignment_id"), role.text("contract_hash")), null);
    }

    private Grant resolve(Db03Actor actor, Duty duty) {
        var issuer = issuers.get(actor.tenant());
        if (issuer == null || Thread.holdsLock(db)) throw Failure.forbidden();
        var decision = issuer.assignment(actor.space(), duty.id());
        if (!"authorized".equals(decision.path("state").asText())) throw Failure.forbidden();
        Fields.shape(decision, "state", "tenant", "team", "actor", "client", "issuer", "assignment",
                "mode", "position", "sku", "basis", "issuedAt", "expiresAt");
        long now = System.currentTimeMillis() / 1000;
        long issued = Fields.positive(decision, "issuedAt"), until = Fields.positive(decision, "expiresAt");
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

    Grant authorizePlan(Db03Actor requester, JsonNode input) {
        if (!input.has("inventoryId")) return null;
        record Target(Db03Actor assignee, Duty duty) {}
        var target = db.transaction(() -> {
            staff.access.require(requester, "staff.plan");
            var role = staff.assignment(requester, id(input, "assignmentId"));
            staff.authorize(requester, staff.profile(requester, id(input, "staffId")), role);
            return new Target(staff.executor(role, true), lookup(role, id(input, "inventoryId")));
        });
        return resolve(target.assignee(), target.duty());
    }

    void bind(ObjectNode spec, Row role, String identifier, Grant grant) {
        var duty = lookup(role, identifier);
        if (grant == null || !duty.digest().equals(grant.digest()) || grant.until() <= System.currentTimeMillis())
            throw Failure.forbidden();
        spec.put("inventoryId", duty.id()).put("inventoryDigest", duty.digest()).put("inventoryBasis", grant.basis());
    }

    Duty check(JsonNode spec, Row role) {
        var duty = lookup(role, id(spec, "inventoryId"));
        if (!duty.digest().equals(Fields.string(spec, "inventoryDigest"))) throw Failure.forbidden();
        return new Duty(duty.id(), duty.mode(), duty.position(), duty.sku(), duty.digest(), id(spec, "inventoryBasis"));
    }

    void refresh(Db03Actor actor, String job) {
        resolve(actor, db.transaction(() -> require(actor, job)));
    }

    // The gateway calls back twice. Both checks reacquire the current staff subject,
    // not the session of the scheduler, plan creator or most recent reader.
    Duty require(Db03Actor actor, String job) {
        var link = found(db.one("staff.selected", actor.tenant(), job, actor.space()));
        var role = staff.assignment(actor, link.text("assignment_id"));
        if (!actor.equals(staff.executor(role, true)) || !"working".equals(link.text("state"))
                || link.number("due_ms") <= System.currentTimeMillis()) throw Failure.forbidden();
        var spec = staff.access.content(actor, "staff.selection", link.text("memory_selection"));
        return check(spec, role);
    }

    void deliver(String tenant, String job) {
        if (enterprise == null) return;
        try {
            var work = db.transaction(() -> {
                var row = db.one("staff.inventoryJob", tenant, job);
                if (row == null) return null;
                var role = found(db.one("staff.assignment", tenant, row.text("assignment_id"), row.text("space_id")));
                var actor = staff.executor(role, true);
                require(actor, job);
                return new Work(actor, row.text("state"));
            });
            if (work == null) return;
            if (!"receipt".equals(work.state())) {
                refresh(work.actor(), job);
                enterprise.assigned(work.actor(), job);
            }
            db.transaction(() -> {
                require(work.actor(), job);
                var current = db.one("staff.inventoryJob", tenant, job);
                if (current != null && "receipt".equals(current.text("state")))
                    jobs.staffReceipt(work.actor(), job);
                return null;
            });
        } catch (Failure failure) {
            // The trigger receipt stays authoritative. A state change before dispatch
            // must never cause a new job, replacement identity or second read.
            if (failure.status < 500 && failure.status != 409)
                db.transaction(() -> {
                    db.update("staff.inventorySuspend", tenant, job);
                    return db.update("staff.inventoryReview", System.currentTimeMillis(), tenant, job);
                });
        }
    }

    void tick() {
        if (enterprise == null) return;
        for (var tenant : registrations.keySet()) {
            var pending = db.transaction(() -> db.all("staff.inventoryDue", tenant));
            for (var row : pending) deliver(tenant, row.text("job_id"));
        }
    }
}
