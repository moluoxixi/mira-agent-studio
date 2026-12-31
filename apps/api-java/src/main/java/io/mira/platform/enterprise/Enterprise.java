package io.mira.platform.enterprise;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.Headers;

import io.mira.platform.access.Access;
import io.mira.platform.agents.ToolBinding;
import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;

/** The gateway owns business orders. This domain stores only the local authorization and receipts. */
public final class Enterprise {
    private final OrderSources sources;
    private final EnterpriseStore enterpriseStore;
    public static final Map<String, Set<String>> ROUTES =
            Map.of(
                    "enterprise",
                    Set.of(
                            "status",
                            "catalog",
                            "policy",
                            "prepare",
                            "confirm",
                            "dispatch",
                            "continue",
                            "receipt",
                            "todo"));

    private record Installation(
            EnterpriseGateway gateway,
            EnterpriseOrders orders,
            EnterprisePurchase purchase,
            EnterpriseShipment shipment) {}

    private final Database db;
    private final Access access;
    private final Map<String, Installation> installations = new TreeMap<>();
    private record ToolSnapshot(long until, ObjectNode status) {}
    private final Map<Actor, ToolSnapshot> publication = new ConcurrentHashMap<>();

    public Enterprise(Database db, Access access, Budget budget, OrderSources sources) {
        this.sources = sources;
        this.db = db;
        this.enterpriseStore = new EnterpriseStore(this.db);
        this.access = access;
        EnterpriseGateway.load(access.config())
                .forEach(
                        (tenant, gateway) -> {
                            var orders = new EnterpriseOrders(db, access, budget, gateway, sources);
                            var purchase = new EnterprisePurchase(db, access, gateway, orders);
                            var shipment =
                                    new EnterpriseShipment(
                                            db, access, budget, gateway, orders, purchase);
                            installations.put(
                                    tenant, new Installation(gateway, orders, purchase, shipment));
                        });
    }

    public void attach(EnterpriseJobs jobs) {
        installations.values().forEach(domain -> domain.orders().attach(jobs));
    }

    public void inventory(InventoryAuthorization inventory) {
        installations.values().forEach(domain -> domain.orders().inventory(inventory));
    }

    public void assigned(Actor actor, String job) {
        requireInstallation(actor.tenant()).orders().assigned(actor, job);
    }

    public void purchaseExecute(Actor actor, String jobId, String attemptId) {
        requireInstallation(actor.tenant()).shipment().execute(actor, jobId, attemptId);
    }

    // A ready job can already have a sending call. Recheck the same predicate inside the command.
    public Map<String, String> cancellableReads(Actor a, List<String> jobs) {
        var installation = installations.get(a.tenant());
        if (jobs.isEmpty()
                || installation == null
                || a.space() == null
                || a.node()
                || !access.permissions(a).contains("jobs.cancel")) return Map.of();
        var pending = new java.util.HashMap<String, Projections.JobReadyCallsView>();
        var steps =
                sources.work()
                        .readyCalls(
                                a.tenant(),
                                a.space(),
                                a.actor(),
                                new String(
                                        Json.bytes(jobs), java.nio.charset.StandardCharsets.UTF_8));
        for (var step : steps) pending.put(step.call_id(), step);
        var query =
                new EnterpriseStore.EnterpriseCancellableReads(
                        a.tenant(),
                        installation.gateway().client(),
                        a.space(),
                        a.actor(),
                        a.identityEpoch(),
                        access.member(a, a.space()),
                        new String(
                                Json.bytes(pending.keySet()),
                                java.nio.charset.StandardCharsets.UTF_8));
        var calls = new java.util.HashMap<String, String>();
        for (var row : enterpriseStore.list(query)) {
            var step = pending.get(row.call_id());
            if (step != null
                    && step.job_id().equals(row.job_id())
                    && row.tool().equals(step.tool())) calls.put(row.job_id(), row.call_id());
        }
        return calls;
    }

    public void cancelRead(Actor actor, String jobId) {
        String call = cancellableReads(actor, List.of(jobId)).get(jobId);
        if (call == null) throw DomainInput.conflict();
        installations.get(actor.tenant()).orders().cancelRead(actor, call);
    }

    public void purchaseRetry(Actor actor, String jobId, String callId) {
        requireInstallation(actor.tenant()).purchase().retry(actor, jobId, callId);
    }

    // Resume from local evidence in the same transaction as the job transition.
    public String receiptText(Actor actor, String callId) {
        if (actor.node() || actor.space() == null) throw Failure.forbidden();
        var domain = requireInstallation(actor.tenant());
        var item = domain.orders().completed(actor, callId);
        return EnterprisePurchase.TOOL.equals(item.tool())
                ? domain.purchase().summary(actor, item)
                : domain.orders().summary(actor, item);
    }

    public JsonNode siteInventory(
            Actor actor, String origin, String sku, boolean lookupOnly, Runnable recheck) {
        if (actor.node() || actor.space() == null) throw Failure.forbidden();
        return requireInstallation(actor.tenant()).orders().siteInventory(actor, origin, sku, lookupOnly, recheck);
    }

    // Keep the result scoped to this request and to the exact definitions inspected by the gateway.
    public java.util.function.Predicate<JsonNode> checkOffers(
            Actor actor, List<? extends JsonNode> offers) {
        var pending = new java.util.LinkedHashMap<String, JsonNode>();
        for (var offer : offers) {
            if (offer.has("tools")) ToolBinding.validateAll(offer.path("tools"));
            for (var item : offer.path("tools"))
                if (!ToolBinding.builtin(item)) pending.put(Secrets.digest(item), item);
        }
        var entries = List.copyOf(pending.entrySet());
        var allowed = new java.util.HashSet<String>();
        for (int i = 0; i < entries.size(); i += 32) {
            var batch = entries.subList(i, Math.min(i + 32, entries.size()));
            var endpoint = requireEndpoint(actor.tenant());
            var request =
                    endpoint.context(actor)
                            .put("identityEpoch", actor.identityEpoch())
                            .put(
                                    "membershipEpoch",
                                    db.transaction(() -> access.member(actor, actor.space())))
                            .put("op", "checkUses");
            var bindings = request.putObject("input").putArray("bindings");
            for (var entry : batch) bindings.add(entry.getValue());
            var response = endpoint.post("onboarding", Json.bytes(request));
            var decisions = response.path("decisions");
            if (!"verified".equals(response.path("state").asText())
                    || !decisions.isArray()
                    || decisions.size() != batch.size()) throw Failure.unavailable();
            for (int n = 0; n < batch.size(); n++) {
                var item = batch.get(n);
                var decision = decisions.path(n);
                if (decision.isNull()) continue;
                if (!decision.equals(item.getValue().path("definitionDigest")))
                    throw Failure.unavailable();
                allowed.add(item.getKey());
            }
        }
        return offer -> {
            for (var tool : offer.path("tools"))
                if (!ToolBinding.builtin(tool) && !allowed.contains(Secrets.digest(tool)))
                    return false;
            return true;
        };
    }

    public void checkUse(Actor actor, JsonNode binding) {
        var endpoint = requireEndpoint(actor.tenant());
        var request =
                endpoint.context(actor)
                        .put("identityEpoch", actor.identityEpoch())
                        .put(
                                "membershipEpoch",
                                db.transaction(() -> access.member(actor, actor.space())))
                        .put("op", "checkUse");
        request.set("input", binding);
        var status = endpoint.post("onboarding", Json.bytes(request));
        if (!"verified".equals(status.path("state").textValue())
                || !binding.path("definitionDigest").equals(status.path("definitionDigest")))
            throw Failure.unavailable();
    }

    public void refreshTools(Actor actor, String author, JsonNode bindings) {
        publication.remove(actor);
        var installation = installations.get(actor.tenant());
        if (installation == null) return;
        var endpoint = installation.gateway();
        db.transaction(() -> {
            access.require(actor, EnterpriseOrders.READ);
            return null;
        });
        long deadline = System.nanoTime() + 3_000_000_000L;
        var input = DomainInput.object().put("author", author);
        input.set("bindings", bindings);
        var request =
                endpoint.context(actor)
                        .put("identityEpoch", actor.identityEpoch())
                        .put(
                                "membershipEpoch",
                                db.transaction(() -> access.member(actor, actor.space())))
                        .put("op", "checkBindings");
        request.set("input", input);
        var status = endpoint.post("onboarding", Json.bytes(request));
        if (!"verified".equals(status.path("state").textValue())) throw Failure.unavailable();
        var proofs = Fields.list(status, "proofs", 32);
        if (proofs.size() != bindings.size()) throw Failure.mismatch();
        db.transaction(
                () -> {
                    access.require(actor, EnterpriseOrders.READ);
                    if (access.member(actor, actor.space())
                            != Fields.positive(request, "membershipEpoch"))
                        throw Failure.forbidden();
                    for (int i = 0; i < proofs.size(); i++)
                        remember(actor, endpoint.client(), bindings.path(i), proofs.get(i));
                    return null;
                });
        status.remove("proofs");
        status.put("bound", Secrets.digest(bindings));
        publication.entrySet().removeIf(entry -> entry.getValue().until() <= System.nanoTime());
        if (publication.size() >= 1024 || deadline <= System.nanoTime()) throw Failure.unavailable();
        publication.put(actor, new ToolSnapshot(deadline, status));
    }

    private void remember(
            Actor actor, String installation, JsonNode binding, JsonNode business) {
        var key =
                new EnterpriseStore.EnterpriseSupply(
                        actor.tenant(), actor.space(), Secrets.digest(binding));
        var prior = enterpriseStore.read(key);
        if (business.isNull()) {
            if (prior != null) throw Failure.mismatch();
            return;
        }
        var tool =
                DomainInput.object()
                        .put("installation", Fields.id(binding, "installation"))
                        .put("action", Fields.string(binding.path("policy"), "action"))
                        .put("effect", Fields.string(binding.path("policy"), "effect"));
        var fields = tool.putArray("fields");
        for (var field : binding.path("fields")) fields.addObject().set("name", field);
        tool.set("parameters", binding.path("parameters"));
        tool.set("business", business);
        var proof =
                MatchingEvidence.read(
                        actor.space(), installation, Fields.id(binding, "serviceId"), tool);
        if (proof == null) return;
        String proofDigest = Secrets.digest(tool);
        if (prior != null) {
            if (!prior.proof_digest().equals(proofDigest)) throw Failure.mismatch();
        } else {
            String content = access.putContent(actor, "tool.business", tool);
            DomainInput.changed(
                    enterpriseStore.write(
                            new EnterpriseStore.EnterpriseProve(
                                    key.tenantId(),
                                    key.spaceId(),
                                    key.bindingDigest(),
                                    proofDigest,
                                    content)));
        }
    }

    // This records immutable business meaning only. Every use must still pass the gateway's current
    // check.
    public List<SkillRequirements.Evidence> supplies(Actor a, String source, JsonNode tools) {
        var facts = new ArrayList<SkillRequirements.Evidence>();
        for (var binding : tools) {
            var key =
                    new EnterpriseStore.EnterpriseSupply(
                            a.tenant(), source, Secrets.digest(binding));
            var stored = enterpriseStore.read(key);
            if (stored == null) continue;
            var value = access.content(a, "tool.business", stored.content_id());
            if (!stored.proof_digest().equals(Secrets.digest(value))) throw Failure.mismatch();
            var proof =
                    MatchingEvidence.read(
                            source,
                            Fields.id(binding, "installation"),
                            Fields.id(binding, "serviceId"),
                            value);
            if (proof != null) facts.add(proof);
        }
        return facts;
    }

    public String requireTools(Actor actor, JsonNode tools) {
        if (!tools.isArray()) throw Failure.invalid();
        if (tools.isEmpty()) return Secrets.digest(tools);
        access.require(actor, EnterpriseOrders.READ);
        var endpoint = requireEndpoint(actor.tenant());
        var snapshot = publication.get(actor);
        if (snapshot == null || snapshot.until() <= System.nanoTime()) throw Failure.unavailable();
        var status = snapshot.status();
        if (!Secrets.digest(tools).equals(status.path("bound").textValue()))
            throw Failure.forbidden();
        return Secrets.hash(endpoint.tenant(), endpoint.client(), Fields.id(status, "digest"));
    }

    private Installation requireInstallation(String tenant) {
        var installation = installations.get(tenant);
        if (installation == null) throw Failure.unavailable();
        return installation;
    }

    public EnterpriseGateway requireEndpoint(String tenant) {
        return requireInstallation(tenant).gateway();
    }

    public Object handle(Actor actor, String operation, JsonNode input) {
        if (actor.node()) throw Failure.forbidden();
        return switch (operation) {
            case "enterprise.status", "enterprise.catalog", "enterprise.policy" -> manage(actor, operation, input);
            case "enterprise.todo" -> db.transaction(() -> {
                Fields.shape(input);
                access.require(actor, "enterprise.receipt");
                access.require(actor, "jobs.read");
                var domain = installations.get(actor.tenant());
                if (actor.space() == null || actor.sessionId().startsWith("staff:")) throw Failure.forbidden();
                return Map.of("items", domain == null || !access.config().capabilities().contains("jobs")
                        ? List.of() : domain.orders().todo(actor));
            });
            default -> order(actor, operation, input);
        };
    }

    private Object order(Actor actor, String operation, JsonNode input) {
        var domain = requireInstallation(actor.tenant());
        if (domain.orders().jobs == null) throw Failure.unavailable();
        if (actor.space() == null) throw Failure.forbidden();
        String call = null;
        boolean purchase;
        if (input.has("id")) {
            var item = db.transaction(() -> domain.orders().row(actor.tenant(), Fields.id(input, "id")));
            if (item.site_request_id() != null) throw Failure.invisible();
            call = item.call_id();
            purchase = EnterprisePurchase.TOOL.equals(item.tool());
        } else if (input.has("operationId")) {
            call = db.transaction(() -> domain.purchase().operation(actor, input));
            purchase = call != null;
        } else {
            purchase = EnterprisePurchase.TOOL.equals(input.path("tool").textValue());
        }
        if (!purchase) return domain.orders().handle(actor, operation, input);
        return switch (operation) {
            case "enterprise.prepare" -> domain.purchase().prepare(actor, input);
            case "enterprise.confirm" -> domain.purchase().confirm(actor, input);
            case "enterprise.receipt" -> {
                Fields.shape(input, input.has("id") ? "id" : "operationId");
                yield domain.shipment().receipt(actor, call);
            }
            default -> throw Failure.forbidden(); // Only a claimed execution may dispatch.
        };
    }

    private Object manage(Actor actor, String operation, JsonNode input) {
        boolean catalog = "enterprise.catalog".equals(operation);
        boolean status = catalog || "enterprise.status".equals(operation);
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
        else if ("status".equals(op)) throw Failure.invalid();
        var grants = db.transaction(() -> {
            var effective = management(access.permissions(actor));
            if (catalog || effective.isEmpty()) access.require(actor, EnterpriseOrders.READ);
            if (!status && !effective.containsKey(right)) throw Failure.forbidden();
            return effective;
        });
        boolean manager = !catalog && !grants.isEmpty();
        String permission = status ? (manager ? grants.values().iterator().next() : EnterpriseOrders.READ) : grants.get(right);
        if (status && !installations.containsKey(actor.tenant()))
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
    public static Map<String, String> management(Set<String> permissions) {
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

    public Object gateway(String path, Headers headers, JsonNode input) {
        boolean event = "/api/gateway/events".equals(path);
        String tenant = input.path(event ? "tenantRef" : "tenant").textValue();
        var domain = tenant == null ? null : installations.get(tenant);
        if (domain == null || !domain.gateway().accepts(headers)) throw Access.unauthorized();
        if (event) return db.transaction(() -> domain.orders().receive(input));
        boolean consume = switch (path) {
            case "/api/gateway/dispatch-authorizations/check" -> false;
            case "/api/gateway/dispatch-authorizations/consume" -> true;
            default -> throw Failure.invisible();
        };
        return input.path("action").asText().startsWith("procurement.")
                ? domain.shipment().verify(input, consume)
                : domain.orders().verify(input, consume);
    }

    public Projections.EnterpriseOriginalView callForReview(String tenantId, String callId) {
        return enterpriseStore.read(new EnterpriseStore.EnterpriseCall(tenantId, callId));
    }
}
