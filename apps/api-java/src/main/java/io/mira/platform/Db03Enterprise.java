package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.Headers;

import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;

/** The gateway owns business orders. This domain stores only the local authorization and receipts. */
final class Db03Enterprise {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "enterprise", Set.of("status", "catalog", "policy", "prepare", "confirm", "dispatch", "continue", "receipt", "todo"));

    interface Jobs {
        void requireTool(Db03Actor actor, String jobId, String tool);
        default void requireReceipt(Db03Actor actor, String jobId, String tool) {
            requireTool(actor, jobId, tool);
        }
        default ObjectNode purchaseState(Db03Actor actor, String jobId) { throw Failure.forbidden(); }
        void toolResult(Db03Actor actor, String jobId, String id, String status, String operationId);
    }

    private final Database db;
    private final Db03Access access;
    private final Map<String, Db03EnterpriseOrders> orders = new TreeMap<>();
    private final Map<String, Db03EnterpriseGateway> endpoints;
    private record ToolSnapshot(long until, ObjectNode status) {}
    private final Map<Db03Actor, ToolSnapshot> publication = new ConcurrentHashMap<>();

    Db03Enterprise(Database db, Db03Access access, Db03Budget budget) {
        this.db = db;
        this.access = access;
        endpoints = Db03EnterpriseGateway.load(access.config());
        endpoints.forEach((tenant, gateway) -> orders.put(tenant, new Db03EnterpriseOrders(db, access, budget, gateway)));
    }

    void attach(Jobs jobs) {
        orders.values().forEach(domain -> domain.attach(jobs));
    }

    void inventory(Db03StaffInventory inventory) {
        orders.values().forEach(domain -> domain.inventory(inventory));
    }

    void assigned(Db03Actor actor, String job) {
        requireEndpoint(actor.tenant());
        orders.get(actor.tenant()).assigned(actor, job);
    }

    void purchaseExecute(Db03Actor actor, String jobId, String attemptId) {
        requireEndpoint(actor.tenant());
        orders.get(actor.tenant()).purchase.execute(actor, jobId, attemptId);
    }

    void purchaseRetry(Db03Actor actor, String jobId, String callId) {
        requireEndpoint(actor.tenant());
        orders.get(actor.tenant()).purchase.retry(actor, jobId, callId);
    }

    String receiptText(Db03Actor actor, String callId) {
        if (actor.node() || actor.space() == null) throw Failure.forbidden();
        requireEndpoint(actor.tenant());
        return orders.get(actor.tenant()).receiptText(actor, callId);
    }

    JsonNode siteInventory(Db03Actor actor, String origin, String sku, Runnable recheck) {
        if (actor.node() || actor.space() == null) throw Failure.forbidden();
        requireEndpoint(actor.tenant());
        return orders.get(actor.tenant()).siteInventory(actor, origin, sku, recheck);
    }

    void refreshTools(Db03Actor actor) {
        publication.remove(actor);
        var endpoint = endpoints.get(actor.tenant());
        if (endpoint == null) return;
        db.transaction(() -> {
            access.require(actor, "enterprise.read");
            return null;
        });
        long deadline = System.nanoTime() + 3_000_000_000L;
        var status = endpoint.post("availability", Json.bytes(endpoint.context(actor)));
        if (!"ready".equals(status.path("state").textValue())) throw Failure.unavailable();
        publication.entrySet().removeIf(entry -> entry.getValue().until() <= System.nanoTime());
        if (publication.size() >= 1024 || deadline <= System.nanoTime()) throw Failure.unavailable();
        publication.put(actor, new ToolSnapshot(deadline, status));
    }

    String requireTools(Db03Actor actor, JsonNode tools) {
        if (!tools.isArray()) throw Failure.invalid();
        if (tools.isEmpty()) return Db03Access.digest(tools);
        access.require(actor, "enterprise.read");
        var endpoint = requireEndpoint(actor.tenant());
        var snapshot = publication.get(actor);
        if (snapshot == null || snapshot.until() <= System.nanoTime()) throw Failure.unavailable();
        var status = snapshot.status();
        var selected = new TreeMap<String, JsonNode>();
        for (var input : tools) {
            String name = Fields.id(DomainInput.object().set("tool", input), "tool");
            if (selected.containsKey(name)) throw Failure.invalid();
            for (var tool : status.path("tools")) {
                if (name.equals(tool.path("tool").textValue()) && "user".equals(tool.path("mode").textValue())
                        && Fields.bool(tool, "enabled") && Fields.positive(tool, "version") == 1
                        && tool.path("fields").isArray() && !tool.path("fields").isEmpty()) selected.put(name, tool);
            }
            if (!selected.containsKey(name)) throw Failure.forbidden();
        }
        return Secrets.hash(endpoint.tenant(), endpoint.client(), Long.toString(Fields.positive(status, "policyVersion")),
                Long.toString(Fields.positive(status, "toolVersion")), Secrets.hash(Json.bytes(selected)));
    }

    private Db03EnterpriseGateway requireEndpoint(String tenant) {
        var endpoint = endpoints.get(tenant);
        if (endpoint == null) throw Failure.unavailable();
        return endpoint;
    }

    Object handle(Db03Actor actor, String operation, JsonNode input) {
        if (actor.node()) throw Failure.forbidden();
        return switch (operation) {
            case "enterprise.status", "enterprise.catalog", "enterprise.policy" -> manage(actor, operation, input);
            case "enterprise.todo" -> db.transaction(() -> {
                Fields.shape(input);
                access.require(actor, "enterprise.receipt");
                access.require(actor, "jobs.read");
                var ordersForTenant = orders.get(actor.tenant());
                if (actor.space() == null || actor.sessionId().startsWith("staff:")) throw Failure.forbidden();
                return Map.of("items", ordersForTenant == null || !access.config().capabilities().contains("jobs")
                        ? java.util.List.of() : ordersForTenant.todo(actor));
            });
            default -> {
                requireEndpoint(actor.tenant());
                yield orders.get(actor.tenant()).handle(actor, operation, input);
            }
        };
    }

    private Object manage(Db03Actor actor, String operation, JsonNode input) {
        boolean catalog = operation.equals("enterprise.catalog");
        boolean status = catalog || operation.equals("enterprise.status");
        String op = status ? "status" : Fields.id(input, "op");
        String right = switch (op) {
            case "status" -> "";
            case "approve", "reject" -> "policy.review";
            case "approveTools", "rejectTools" -> "tools.review";
            case "probe", "propose", "withdraw" -> "policy.manage";
            case "proposeTools", "withdrawTools" -> "tools.manage";
            default -> throw Failure.invalid();
        };
        if (status) Fields.shape(input);
        else if (op.equals("status")) throw Failure.invalid();
        var grants = db.transaction(() -> {
            var effective = management(access.permissions(actor));
            if (catalog || effective.isEmpty()) access.require(actor, "enterprise.read");
            if (!status && !effective.containsKey(right)) throw Failure.forbidden();
            return effective;
        });
        boolean manager = !catalog && !grants.isEmpty();
        String permission = status ? (manager ? grants.values().iterator().next() : "enterprise.read") : grants.get(right);
        if (status && !endpoints.containsKey(actor.tenant()))
            return Map.of("state", "unconfigured");
        var gateway = requireEndpoint(actor.tenant());
        var request = gateway.context(actor);
        if (manager) {
            request.put("op", op);
            if (!status) {
                switch (op) {
                    case "probe" -> Fields.shape(input, "requestId", "op");
                    case "propose" -> Fields.shape(input, "requestId", "op", "version", "rules");
                    case "proposeTools" -> Fields.shape(input, "requestId", "op", "version", "tools");
                    default -> Fields.shape(input, "requestId", "op", "version", "digest");
                }
                access.command(actor, operation, permission, input, () -> Map.of("requested", true));
                for (String key : Set.of("requestId", "version", "rules", "tools", "digest"))
                    if (input.has(key)) request.set(key, input.get(key));
            }
        }
        var answer = gateway.post(manager ? "admin/policies" : "availability", Json.bytes(request));
        return db.transaction(() -> {
            access.require(actor, permission);
            if (!manager) return answer;
            var current = management(access.permissions(actor));
            current.keySet().retainAll(grants.keySet());
            return project(answer, current, right);
        });
    }

    // Scoped grants replace the corresponding legacy grant, independently for editing and review.
    private static Map<String,String> management(Set<String> permissions) {
        var grants = new TreeMap<String,String>();
        for (String duty : java.util.List.of("manage","review")) {
            var explicit = java.util.List.of("tools." + duty, "policy." + duty);
            String fallback = "manage".equals(duty) ? "enterprise.admin" : "enterprise.review";
            boolean legacy = permissions.contains(fallback)
                    && explicit.stream().noneMatch(name -> permissions.contains("enterprise." + name));
            for (String name : explicit) {
                if (legacy) grants.put(name, fallback);
                else if (permissions.contains("enterprise." + name)) grants.put(name, "enterprise." + name);
            }
        }
        return grants;
    }

    private static ObjectNode project(ObjectNode answer, Map<String,String> grants, String requested) {
        if (answer.has("management")) {
            if (!answer.get("management").isArray()) throw Failure.unavailable();
            var remote = new java.util.HashSet<String>();
            answer.get("management").forEach(value -> remote.add(value.textValue()));
            grants.keySet().retainAll(remote);
        }
        if (grants.isEmpty() || (!requested.isEmpty() && !grants.containsKey(requested))) throw Failure.forbidden();
        var result = DomainInput.object();
        var rights = result.putArray("management");
        grants.keySet().forEach(rights::add);
        if (grants.keySet().stream().anyMatch(r -> r.startsWith("tools.")))
            for (String key : Set.of("toolVersion", "tools", "eligible", "pendingTools"))
                if (answer.has(key)) result.set(key, answer.get(key));
        if (grants.keySet().stream().anyMatch(r -> r.startsWith("policy.")))
            for (String key : Set.of("version", "rules", "upgradeRequired", "checks", "allowWriteReuse",
                    "remoteStock", "holderBound", "rotateReads", "pending", "packages", "resource", "issuer",
                    "client", "usage", "measurements", "counts"))
                if (answer.has(key)) result.set(key, answer.get(key));
        return result;
    }

    Object gateway(String path, Headers headers, JsonNode input) {
        String tenant = input.path(path.equals("/api/gateway/events") ? "tenantRef" : "tenant").textValue();
        var endpoint = tenant == null ? null : endpoints.get(tenant);
        if (endpoint == null || !endpoint.accepts(headers)) throw Db03Access.unauthorized();
        return orders.get(tenant).gateway(path, input);
    }
}
