package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;
import static io.mira.platform.protocol.Fields.string;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.agents.ToolBinding;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;
import io.mira.platform.tools.Db03ToolPolicy;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/** Claims one original tool call and one short-lived dispatch permit per attempt. */
final class Db03EnterpriseOrders {
    private static final String ENTERPRISE_CONFIRM = "enterprise.confirm";
    private static final String STOCK_SUBMIT = "stock.submit";
    private static final String STOCK_READ = "stock.read";
    private static final String STOCK_CANCEL = "stock.cancel";
    private static final String STOCK_RECEIPT = "stock.receipt";
    static final String READ = "enterprise.read";
    private static final String WRITE = "enterprise.write";
    private static final String RECEIPT_ACTION = "enterprise.receipt";
    static final String INPUT = "enterprise-arguments";
    static final String SESSION = "enterprise-caller";
    static final String DELIVERY_ENVELOPE = "enterprise-delivery";
    static final String OUTPUT = "enterprise-outcome";
    private static final Set<String> CLOSED = Set.of("succeeded", "rejected", "cancelled", "failed");
    private static final Set<String> STATUSES = Set.of("pending", "approved", "done", "rejected", "cancelled", "denied");
    private final Database db;
    private final Db03Access access;
    private final Db03Budget budget;
    private final Db03EnterpriseGateway endpoint;
    private final Map<String, Runnable> siteChecks = new ConcurrentHashMap<>();
    EnterpriseJobs jobs;
    InventoryAuthorization inventory;

    void inventory(InventoryAuthorization validator) {
        if (inventory != null) throw new IllegalStateException("Inventory already attached");
        this.inventory = Objects.requireNonNull(validator);
    }

    Db03EnterpriseOrders(Database db, Db03Access access, Db03Budget budget, Db03EnterpriseGateway endpoint) {
        this.db = db;
        this.access = access;
        this.budget = budget;
        this.endpoint = endpoint;
    }

    void attach(EnterpriseJobs jobs) {
        if (this.jobs != null) throw new IllegalStateException("Jobs already attached");
        this.jobs = Objects.requireNonNull(jobs);
    }

    Object handle(Db03Actor actor, String operation, JsonNode input) {
        return switch (operation) {
            case "enterprise.prepare" -> prepare(actor, input);
            case ENTERPRISE_CONFIRM -> confirm(actor, input);
            case "enterprise.dispatch", "enterprise.continue" -> dispatch(actor, operation, input);
            case "enterprise.receipt" -> receipt(actor, input);
            default -> throw Failure.invisible();
        };
    }

    private static void expect(boolean valid) {
        if (!valid) throw new Failure(409, "REVISION_CONFLICT");
    }

    // One local item per pending job, including a step that has not yet been prepared.
    // Never reconcile, send, bill, or read input text while rendering the inbox.
    List<ObjectNode> todo(Db03Actor actor) {
        var result = new java.util.ArrayList<ObjectNode>();
        var permissions = access.permissions(actor);
        for (var row :
                db.jobs.list(
                        new JobsStore.EnterpriseTodo(
                                actor.tenant(),
                                actor.space(),
                                actor.actor(),
                                System.currentTimeMillis()))) {
            String job = row.job_id();
            String tool = row.tool();
            String state = row.state();
            try {
                var binding = jobs.binding(actor, job, tool);
                if (Set.of("waiting", "confirm", "ready", "interaction_required", "failed").contains(state)) {
                    if (!permissions.contains(WRITE) || ("cancel_outbound".equals(tool)
                            && !permissions.contains("enterprise.cancel"))) continue;
                    if (binding.path("policy").path("intent").asBoolean()
                            && !permissions.contains(ENTERPRISE_CONFIRM)) continue;
                }
                if ("receipt".equals(state) && !permissions.contains("jobs.resume")) continue;
                if ("failed".equals(state) && (!permissions.contains("jobs.retry")
                        || !jobs.purchaseState(actor, job).path("retryable").asBoolean())) continue;
                result.add(DomainInput.object().put("jobId", job).put("tool", tool).put("state", state));
            } catch (Failure revoked) {
                if (revoked.isServerError()) throw revoked;
            }
        }
        return result;
    }

    private static String action(String tool, JsonNode args) {
        String action = Db03ToolPolicy.warehouse(tool).action();
        switch (action) {
            case STOCK_SUBMIT -> {
                shape(args, "sku", "quantity");
                if (positive(args, "quantity") > 20) throw Failure.invalid();
            }
            case STOCK_READ -> shape(args, "sku");
            case STOCK_CANCEL -> {
                shape(args, "original");
                id(args, "original");
                return STOCK_CANCEL;
            }
            case STOCK_RECEIPT -> {
                shape(args, "operationId");
                id(args, "operationId");
                return STOCK_RECEIPT;
            }
            default -> throw Failure.invalid();
        }
        if (!string(args, "sku").matches("[A-Z0-9][A-Z0-9_-]{1,31}")) throw Failure.invalid();
        return action;
    }

    EnterpriseStore.EnterpriseOriginalView row(String tenant, String call) {
        var found = db.enterprise.read(new EnterpriseStore.EnterpriseCall(tenant, call));
        if (found == null || !endpoint.client().equals(found.installation_ref()))
            throw Failure.invisible();
        return found;
    }

    EnterpriseStore.EnterpriseOriginalView owned(Db03Actor actor, String call) {
        var item = row(actor.tenant(), call);
        if (!actor.actor().equals(item.member_id()) || !actor.space().equals(item.space_id()))
            throw Failure.invisible();
        if (actor.identityEpoch() != item.identity_epoch()
                || access.member(actor, actor.space()) != item.membership_epoch())
            throw Failure.forbidden();
        return item;
    }

    void assigned(Db03Actor actor, String job) {
        if (inventory == null || !actor.sessionId().startsWith("staff:")) throw Failure.forbidden();
        var duty = db.transaction(() -> inventory.require(actor, job));
        var input = JsonNodeFactory.instance.objectNode().put("requestId", job).put("jobId", job)
                .put("tool", "stock_lookup").put("step", duty.position()).put("ordinal", 1);
        input.putObject("args").put("sku", duty.sku());
        var prepared = (JsonNode) prepare(actor, input);
        var command = JsonNodeFactory.instance.objectNode().put("requestId", job).put("id", id(prepared, "id"))
                .put("expectedRevision", positive(prepared, "revision"));
        dispatch(actor, "enterprise.dispatch", command);
    }

    private InventoryAuthorization.Duty duty(
            Db03Actor actor, EnterpriseStore.EnterpriseOriginalView item) {
        if (inventory == null || !"stock_lookup".equals(item.tool())) throw Failure.forbidden();
        var duty = inventory.require(actor, item.job_id());
        if (!duty.position().equals(item.step_id())
                || !duty.sku()
                        .equals(string(access.content(actor, INPUT, item.input_ref()), "sku")))
            throw Failure.forbidden();
        return duty;
    }

    private void original(Db03Actor actor, JsonNode args, boolean consumed) {
        access.require(actor, "enterprise.cancel");
        access.require(actor, RECEIPT_ACTION);
        var source =
                db.enterprise.read(
                        new EnterpriseStore.EnterpriseByOperation(
                                actor.tenant(),
                                endpoint.client(),
                                actor.space(),
                                actor.actor(),
                                id(args, "original")));
        if (source == null) throw Failure.invisible();
        var order = owned(actor, source.call_id());
        if (!STOCK_SUBMIT.equals(order.action())) throw Failure.invisible();
        jobs.requireReceipt(actor, order.job_id(), order.tool());
        expect(
                consumed
                        || "enterprise_pending".equals(order.state())
                                && "pending".equals(order.operation_status()));
    }

    private void enabled(Db03Actor actor, EnterpriseStore.EnterpriseOriginalView item) {
        if (item.site_request_id() != null) {
            access.require(actor, READ);
            Runnable check = siteChecks.get(item.call_id());
            if (check == null) throw Failure.forbidden();
            check.run();
            return;
        }
        access.require(actor, WRITE);
        jobs.requireTool(actor, item.job_id(), item.tool());
        if (actor.sessionId().startsWith("staff:")) duty(actor, item);
        if (STOCK_RECEIPT.equals(item.action())) access.require(actor, RECEIPT_ACTION);
        if (STOCK_CANCEL.equals(item.action())) {
            var prior =
                    db.enterprise.read(
                            new EnterpriseStore.EnterpriseConsumed(actor.tenant(), item.call_id()));
            original(actor, access.content(actor, INPUT, item.input_ref()), prior != null);
        }
    }

    ObjectNode view(EnterpriseStore.EnterpriseOriginalView item) {
        var result =
                JsonNodeFactory.instance
                        .objectNode()
                        .put("id", item.call_id())
                        .put("jobId", item.job_id())
                        .put("tool", item.tool())
                        .put("status", item.state())
                        .put("revision", item.revision());
        if (item.operation_id() != null) result.put("operationId", item.operation_id());
        if (item.operation_status() != null) result.put("businessStatus", item.operation_status());
        if ("interaction_required".equals(item.state()))
            result.put(
                    "url",
                    endpoint.origin()
                            + "/gateway/v1/interactions/"
                            + item.interaction_id()
                            + "/start");
        return result;
    }

    void cancelRead(Db03Actor actor, String call) {
        var item = owned(actor, call);
        outcome(item, "cancelled", null, 0, null, null, 0, 0, null, 0);
        notifyJob(actor, call);
    }

    EnterpriseStore.EnterpriseOriginalView notifyJob(Db03Actor actor, String call) {
        var item = row(actor.tenant(), call);
        jobs.toolResult(actor, item.job_id(), call, item.state(), item.operation_id());
        return item;
    }

    // A site never acquires its author's authority. A callback from a previous
    // process has no registered verifier and therefore cannot consume a permit.
    JsonNode siteInventory(Db03Actor actor, String origin, String sku, boolean lookupOnly, Runnable recheck) {
        var args = JsonNodeFactory.instance.objectNode().put("sku", sku);
        var input = args.deepCopy().put("requestId", origin);
        if (lookupOnly) input.put("lookupOnly", true);
        action("stock_availability", args);
        String digest = Secrets.hash("stock_availability", Secrets.digest(args));
        access.resourceCommand(
                actor,
                "enterprise.site",
                READ,
                input,
                ignored -> recheck.run(),
                () -> {
                    recheck.run();
                    String call = Database.id();
                    changed(
                            db.enterprise.write(
                                    new EnterpriseStore.EnterprisePrepareSite(
                                            actor.tenant(),
                                            call,
                                            endpoint.client(),
                                            actor.space(),
                                            actor.actor(),
                                            actor.identityEpoch(),
                                            access.member(actor, actor.space()),
                                            origin,
                                            digest,
                                            access.putContent(actor, INPUT, args),
                                            System.currentTimeMillis())));
                    reserve(actor, row(actor.tenant(), call), false, "enterprise.site", origin);
                    return Map.of("id", call);
                });
        final String call =
                db.transaction(
                        () -> {
                            var stored =
                                    db.enterprise.read(
                                            new EnterpriseStore.EnterpriseSite(
                                                    actor.tenant(),
                                                    endpoint.client(),
                                                    actor.space(),
                                                    actor.actor(),
                                                    origin));
                            if (stored == null || !digest.equals(stored.input_digest()))
                                throw Failure.invisible();
                            return stored.call_id();
                        });
        if (!lookupOnly) dispatchSite(actor, call, recheck);
        return db.transaction(
                () -> {
                    var item = owned(actor, call);
                    access.require(actor, READ);
                    recheck.run();
                    if ("failed".equals(item.state())) throw new Failure(409, "SITE_QUERY_FAILED");
                    if (!"succeeded".equals(item.state()) || item.receipt_ref() == null) {
                        if (lookupOnly) throw new Failure(409, "DELIVERY_UNKNOWN");
                        throw Failure.unavailable();
                    }
                    return access.content(actor, OUTPUT, item.receipt_ref());
                });
    }

    private void dispatchSite(Db03Actor actor, String call, Runnable recheck) {
        if (siteChecks.putIfAbsent(call, recheck) != null) throw new Failure(409, "REQUEST_PENDING");
        try {
            var plan =
                    db.transaction(
                            () -> {
                                var item = owned(actor, call);
                                enabled(actor, item);
                                if (!"sending".equals(item.state())) return null;
                                var ticket =
                                        db.enterprise.read(
                                                new EnterpriseStore.EnterpriseLatest(
                                                        actor.tenant(), call));
                                if (ticket.expires_ms() <= System.currentTimeMillis()) {
                                    changed(
                                            db.enterprise.write(
                                                    new EnterpriseStore.EnterpriseDelivered(
                                                            "closed",
                                                            actor.tenant(),
                                                            ticket.outbox_id())));
                                    if (ticket.consumed_ms() == null) settle(actor, ticket, false);
                                    outcome(item, "failed", null, 0, null, null, 0, 0, null, 0);
                                    return null;
                                }
                                return envelope(actor, item, ticket);
                            });
            if (plan != null) execute(actor, plan, READ);
        } finally {
            siteChecks.remove(call, recheck);
        }
    }

    private static String registeredAction(JsonNode binding, JsonNode args) {
        String action = binding.path("policy").path("action").asText();
        if (STOCK_SUBMIT.equals(action)) action("submit_outbound", args);
        if (!args.isObject() || args.size() != binding.path("parameters").size())
            throw Failure.invalid();
        for (var p : binding.path("parameters")) {
            String field = id(p, "name");
            String selected = "quantity".equals(field) && STOCK_SUBMIT.equals(action)
                    ? Long.toString(positive(args, field))
                    : string(args, field);
            if (p.path("choices")
                    .valueStream()
                    .noneMatch(v -> selected.equals(v.textValue())))
                throw Failure.forbidden();
        }
        return action;
    }

    private Object prepare(Db03Actor actor, JsonNode input) {
        shape(input, "requestId", "jobId", "step", "ordinal", "tool", "args");
        var args = input.path("args");
        String job = id(input, "jobId");
        String step = id(input, "step");
        String tool = id(input, "tool");
        long ordinal = positive(input, "ordinal");
        var bound = db.transaction(() -> jobs.binding(actor, job, tool));
        String action =
                ToolBinding.builtin(bound) ? action(tool, args) : registeredAction(bound, args);
        String digest = Secrets.hash(tool, Secrets.digest(args));
        return access.command(
                actor,
                "enterprise.prepare",
                WRITE,
                input,
                () -> {
                    jobs.requireReceipt(actor, job, tool);
                    if (STOCK_RECEIPT.equals(action)) access.require(actor, RECEIPT_ACTION);
                    if (STOCK_CANCEL.equals(action)) original(actor, args, true);
                },
                () -> {
                    jobs.requireTool(actor, job, tool);
                    if (STOCK_RECEIPT.equals(action)) access.require(actor, RECEIPT_ACTION);
                    if (STOCK_CANCEL.equals(action)) original(actor, args, false);
                    var prior =
                            db.enterprise.read(
                                    new EnterpriseStore.EnterpriseOriginal(
                                            actor.tenant(), endpoint.client(), job, step, ordinal));
                    if (prior != null) {
                        var original = owned(actor, prior.call_id());
                        if (!digest.equals(original.input_digest()))
                            throw new Failure(409, "SUBMISSION_CONFLICT");
                        return view(original);
                    }
                    String call = Database.id();
                    changed(
                            db.enterprise.write(
                                    new EnterpriseStore.EnterprisePrepare(
                                            actor.tenant(),
                                            call,
                                            endpoint.client(),
                                            actor.space(),
                                            actor.actor(),
                                            actor.identityEpoch(),
                                            access.member(actor, actor.space()),
                                            job,
                                            step,
                                            ordinal,
                                            tool,
                                            action,
                                            digest,
                                            access.putContent(actor, INPUT, args),
                                            writing(action) ? "confirmation" : "ready",
                                            System.currentTimeMillis())));
                    return view(notifyJob(actor, call));
                });
    }

    long recordIntent(
            Db03Actor actor,
            EnterpriseStore.EnterpriseOriginalView item,
            String decision,
            String intent) {
        long now = System.currentTimeMillis();
        long expires = now + 300_000;
        changed(
                db.enterprise.write(
                        new EnterpriseStore.EnterpriseIntent(
                                actor.tenant(),
                                item.call_id(),
                                item.revision(),
                                intent,
                                actor.actor(),
                                item.input_digest(),
                                decision,
                                now,
                                expires)));
        changed(
                db.enterprise.write(
                        new EnterpriseStore.EnterpriseConfirm(
                                "confirm".equals(decision) ? "ready" : "cancelled",
                                intent,
                                expires,
                                now,
                                actor.tenant(),
                                item.call_id(),
                                item.revision())));
        return expires;
    }

    private Object confirm(Db03Actor actor, JsonNode input) {
        shape(input, "requestId", "id", "expectedRevision", "decision");
        String call = id(input, "id");
        String decision = id(input, "decision");
        if (!Set.of("confirm", "reject").contains(decision)) throw Failure.invalid();
        return access.command(
                actor,
                ENTERPRISE_CONFIRM,
                ENTERPRISE_CONFIRM,
                input,
                () -> {
                    var item = owned(actor, call);
                    jobs.requireReceipt(actor, item.job_id(), item.tool());
                    if (STOCK_CANCEL.equals(item.action()))
                        access.require(actor, "enterprise.cancel");
                },
                () -> {
                    var item = owned(actor, call);
                    enabled(actor, item);
                    long revision = positive(input, "expectedRevision");
                    expect(revision == item.revision() && "confirmation".equals(item.state()));
                    String intent = Database.id();
                    long expires = recordIntent(actor, item, decision, intent);
                    if ("confirm".equals(decision)) {
                        var binding = jobs.binding(actor, item.job_id(), item.tool());
                        if (!ToolBinding.builtin(binding)) {
                            var order =
                                    DomainInput.object()
                                            .put("actor", actor.actor())
                                            .put("callId", call)
                                            .put("execution", item.job_id())
                                            .put("step", item.step_id())
                                            .put("occurrence", item.ordinal())
                                            .put("intentRef", intent)
                                            .put("intentRevision", item.intent_revision())
                                            .put("intentExpires", expires / 1000);
                            order.set("registration", binding);
                            order.set("args", access.content(actor, INPUT, item.input_ref()));
                            String ref = access.putContent(actor, "onboarding-order", order);
                            changed(
                                    db.onboarding.write(
                                            new OnboardingStore.OnboardingCapture(
                                                    actor.tenant(),
                                                    actor.space(),
                                                    call,
                                                    intent,
                                                    ref,
                                                    expires)));
                        }
                    }
                    return view(notifyJob(actor, call));
                });
    }

    record Plan(String call, String permit, long revision, boolean probe, byte[] payload) {}

    private static boolean writing(String action) {
        return Db03ToolPolicy.forAction(action).intent();
    }

    private static boolean writing(EnterpriseStore.EnterpriseOriginalView item) {
        return writing(item.action());
    }

    private Plan reserve(
            Db03Actor actor,
            EnterpriseStore.EnterpriseOriginalView item,
            boolean probe,
            String command,
            String request) {
        String call = item.call_id();
        String permit = Database.id();
        long revision = item.revision() + 1;
        long now = System.currentTimeMillis();
        long expires = (now + 45_000) / 1000;
        String interaction = !probe ? item.interaction_id() : null;
        var args = access.content(actor, INPUT, item.input_ref());
        expect(Secrets.hash(item.tool(), Secrets.digest(args)).equals(item.input_digest()));
        boolean site = item.site_request_id() != null;
        var data =
                endpoint.context(actor)
                        .put("mode", "user")
                        .put("tool", item.tool())
                        .put("action", item.action())
                        .put("chain", site ? "site" : item.job_id())
                        .put("execution", site ? item.site_request_id() : item.job_id())
                        .put("step", item.step_id())
                        .put("attempt", 1)
                        .put("occurrence", item.ordinal())
                        .put("callId", call)
                        .put("permitId", permit)
                        .put("expiresAt", expires)
                        .put("intentRef", writing(item) ? item.intent_ref() : call)
                        .put("intentRevision", item.intent_revision())
                        .put("intentExpires", item.intent_expires_ms() / 1000);
        if (actor.sessionId().startsWith("staff:")) {
            var assignment = duty(actor, item);
            data.put("mode", assignment.mode()).put("chain", assignment.id()).put("execution", assignment.id())
                    .put("session", assignment.basis());
        }
        if (!site && !actor.sessionId().startsWith("staff:")) {
            var binding = jobs.binding(actor, item.job_id(), item.tool());
            data.set("registration", binding);
            data.put("tool", Fields.id(binding, "name"));
        }
        data.set("args", args);
        if (interaction != null) {
            data.putObject("ref")
                    .put("interactionId", interaction)
                    .put("interactionRevision", item.interaction_round())
                    .put("stateRevision", item.interaction_revision() + 1)
                    .put("command", permit);
        } else if (!probe && item.intent_revision() > 0) data.put("renew", true);
        byte[] payload = Json.bytes(data);
        var session = JsonNodeFactory.instance.objectNode().put("session", actor.sessionId());
        changed(
                db.enterprise.write(
                        new EnterpriseStore.EnterpriseSend(
                                now, actor.tenant(), call, item.revision(), item.state())));
        long amount = probe ? 0 : price(actor, item);
        changed(
                db.enterprise.write(
                        new EnterpriseStore.EnterprisePermit(
                                actor.tenant(),
                                permit,
                                call,
                                revision,
                                Db03EnterpriseGateway.digest(payload),
                                access.putContent(actor, SESSION, session),
                                interaction == null ? "" : interaction,
                                probe ? 1 : 0,
                                expires * 1000,
                                amount,
                                access.putContent(actor, DELIVERY_ENVELOPE, data),
                                request,
                                command,
                                now)));
        if (!probe) {
            var usage =
                    site || !access.config().capabilities().contains("jobs")
                            ? Db03Budget.Usage.EMPTY
                            : Db03Budget.Usage.forJob(
                                    DomainInput.found(
                                            db.jobs.read(
                                                    new JobsStore.JobGet(
                                                            actor.tenant(), item.job_id()))));
            budget.reserve(
                    actor, "enterprise/" + permit, "enterprise." + item.tool(), amount, usage);
            budget.sent(actor, "enterprise/" + permit);
        }
        return new Plan(call, permit, revision, probe, payload);
    }

    long price(Db03Actor actor, EnterpriseStore.EnterpriseOriginalView item) {
        for (var tenant : access.config().tenants()) {
            if (!actor.tenant().equals(tenant.path("tenant").asText())) continue;
            var price = tenant.path("enterprisePricesE8").path(item.tool());
            if (price.isMissingNode() && access.rehearsal()) return 1;
            if (Fields.isSafeInteger(price) && price.longValue() >= 0)
                return price.longValue();
        }
        throw new Failure(503, "PRICE_UNAVAILABLE");
    }

    private Object dispatch(Db03Actor actor, String operation, JsonNode input) {
        shape(input, "requestId", "id", "expectedRevision");
        String call = id(input, "id");
        boolean resume = "enterprise.continue".equals(operation);
        String command = id(input, "requestId");
        var check =
                db.transaction(
                        () -> {
                            var item = owned(actor, call);
                            if (!STOCK_SUBMIT.equals(item.action())
                                    || !Set.of("ready", "interaction_required")
                                            .contains(item.state())
                                    || ToolBinding.builtin(
                                            jobs.binding(actor, item.job_id(), item.tool())))
                                return null;
                            enabled(actor, item);
                            var pending =
                                    db.onboarding.read(
                                            new OnboardingStore.OnboardingPending(
                                                    actor.tenant(),
                                                    actor.space(),
                                                    call,
                                                    item.intent_ref(),
                                                    System.currentTimeMillis()));
                            if (pending == null) throw new Failure(409, "RECONFIRM_REQUIRED");
                            var request =
                                    endpoint.context(actor)
                                            .put("identityEpoch", actor.identityEpoch())
                                            .put(
                                                    "membershipEpoch",
                                                    access.member(actor, actor.space()))
                                            .put("op", "checkReviews");
                            request.set(
                                    "input",
                                    access.content(actor, "onboarding-order", pending.order_ref()));
                            return request;
                        });
        if (check != null
                && !"verified"
                        .equals(
                                endpoint.post("onboarding", Json.bytes(check))
                                        .path("state")
                                        .textValue())) throw Failure.forbidden();
        checkReadBinding(actor, call);
        if (resume) checkReady(actor, call, input);

        access.command(
                actor,
                operation,
                WRITE,
                input,
                () -> {
                    var item = owned(actor, call);
                    enabled(actor, item);
                    expect(
                            item.revision() == positive(input, "expectedRevision")
                                    && (resume ? "interaction_required" : "ready")
                                            .equals(item.state()));
                    if (writing(item) && item.intent_expires_ms() <= System.currentTimeMillis())
                        throw new Failure(409, "RECONFIRM_REQUIRED");
                    reserve(actor, item, false, operation, command);
                    return Map.of("id", call);
                });
        var plan =
                db.transaction(
                        () -> {
                            var item = owned(actor, call);
                            var ticket =
                                    db.enterprise.read(
                                            new EnterpriseStore.EnterpriseOriginalEnvelope(
                                                    actor.tenant(), call, operation, command));
                            if (ticket == null || !"prepared".equals(ticket.delivery()))
                                return null;
                            enabled(actor, item);
                            return envelope(actor, item, ticket);
                        });
        if (plan == null) return db.transaction(() -> response(actor, call, WRITE));
        return execute(actor, plan, WRITE);
    }

    private Plan envelope(
            Db03Actor actor,
            EnterpriseStore.EnterpriseOriginalView item,
            EnterpriseStore.EnterpriseOriginalEnvelopeView ticket) {
        expect(item.revision() == ticket.call_revision());
        byte[] payload = Json.bytes(access.content(actor, DELIVERY_ENVELOPE, ticket.envelope_ref()));
        if (!Db03EnterpriseGateway.digest(payload).equals(ticket.request_hash()))
            throw Failure.unavailable();
        return new Plan(item.call_id(), ticket.outbox_id(), item.revision(), false, payload);
    }

    private ObjectNode response(Db03Actor actor, String call, String permission) {
        access.require(actor, permission);
        var item = owned(actor, call);
        if (RECEIPT_ACTION.equals(permission)) jobs.requireReceipt(actor, item.job_id(), item.tool());
        else jobs.requireTool(actor, item.job_id(), item.tool());
        var result = view(item);
        // A replay of the original dispatch cannot stand in for a fresh disclosure check.
        if (item.receipt_ref() != null
                && !STOCK_RECEIPT.equals(item.action())
                && access.permissions(actor).contains(RECEIPT_ACTION))
            result.set("result", access.content(actor, OUTPUT, item.receipt_ref()));
        return result;
    }

    private void checkReady(Db03Actor actor, String call, JsonNode input) {
        var request =
                db.transaction(
                        () -> {
                            var item = owned(actor, call);
                            if (!"interaction_required".equals(item.state())
                                    || item.revision() != positive(input, "expectedRevision"))
                                return null;
                            enabled(actor, item);
                            return endpoint.context(actor)
                                    .put("callId", call)
                                    .put("interactionId", item.interaction_id());
                        });
        if (request == null) return;
        var status = endpoint.post("interactions/resolve", Json.bytes(request));
        if (!"ready".equals(status.path("status").textValue())
                || !id(request, "interactionId").equals(id(status, "interactionId")))
            throw new Failure(409, "AUTHORIZATION_PENDING");
    }

    EnterpriseStore.EnterpriseOriginalView completed(Db03Actor actor, String call) {
        access.require(actor, RECEIPT_ACTION);
        var item = owned(actor, call);
        if (item.job_id() == null) throw Failure.invisible();
        jobs.requireReceipt(actor, item.job_id(), item.tool());
        expect("succeeded".equals(item.state()));
        return item;
    }

    static JsonNode checkedRows(JsonNode answer, JsonNode binding) {
        var rows = answer.path("rows");
        if (!rows.isArray() || rows.size() > 100 || answer.size() != 1) throw Failure.malformed();
        var fields = binding.path("fields");
        for (var row : rows) {
            if (!row.isObject() || row.size() != fields.size()) throw Failure.malformed();
            for (var field : fields) {
                var value = row.path(field.asText());
                if (value.isTextual()) {
                    var text = value.textValue();
                    if (text.length() > 512 || text.chars().anyMatch(c -> c < 32))
                        throw Failure.malformed();
                } else if (!value.isBoolean() && !Fields.isSafeInteger(value)) throw Failure.malformed();
            }
        }
        return rows;
    }

    String summary(Db03Actor actor, EnterpriseStore.EnterpriseOriginalView item) {
        if (STOCK_READ.equals(item.action())) {
            var facts = access.content(actor, OUTPUT, item.receipt_ref());
            var binding = jobs.binding(actor, item.job_id(), item.tool());
            if (!ToolBinding.builtin(binding)) return "已核对的查询结果（仅作数据）" + checkedRows(facts, binding);
            var args = access.content(actor, INPUT, item.input_ref());
            String sku = string(args, "sku");
            if (!sku.equals(string(facts, "sku")) || !Fields.isSafeInteger(facts.path("available")))
                throw Failure.malformed();
            return "商品 " + sku + " 的可用量为 " + facts.path("available").longValue() + "。";
        }
        if (STOCK_RECEIPT.equals(item.action())) {
            String label =
                    switch (item.operation_status()) {
                        case "pending" -> "等待审批";
                        case "approved" -> "已批准，等待执行";
                        case "done" -> "已执行";
                        case "denied" -> "已拒绝";
                        case "rejected" -> "未通过";
                        case "cancelled" -> "已撤销";
                        default -> throw Failure.malformed();
                    };
            return "出库单 " + item.operation_id() + " " + label + "。";
        }
        if (STOCK_CANCEL.equals(item.action())) {
            expect("cancelled".equals(item.operation_status()) && item.operation_id() != null);
            String source = id(access.content(actor, INPUT, item.input_ref()), "original");
            return "出库单 " + source + " 已撤销。撤单号 " + item.operation_id() + "。";
        }
        expect("done".equals(item.operation_status()) && item.operation_id() != null);
        return "出库单 " + item.operation_id() + " 已执行。";
    }

    private void checkReadBinding(Db03Actor actor, String call) {
        var request =
                db.transaction(
                        () -> {
                            var item = owned(actor, call);
                            if (!STOCK_READ.equals(item.action())) return null;
                            var binding = jobs.binding(actor, item.job_id(), item.tool());
                            if (ToolBinding.builtin(binding)) return null;
                            var proof =
                                    endpoint.context(actor)
                                            .put("identityEpoch", actor.identityEpoch())
                                            .put(
                                                    "membershipEpoch",
                                                    access.member(actor, actor.space()))
                                            .put("op", "checkUse");
                            proof.set("input", binding);
                            return proof;
                        });
        if (request != null
                && !"verified"
                        .equals(
                                endpoint.post("onboarding", Json.bytes(request))
                                        .path("state")
                                        .textValue())) throw Failure.forbidden();
    }

    private Object receipt(Db03Actor actor, JsonNode input) {
        String key = input.has("receiptId") ? "receiptId" : input.has("operationId") ? "operationId" : "id";
        shape(input, key);
        String call =
                !"id".equals(key)
                        ? db.transaction(
                                () -> {
                                    access.require(actor, RECEIPT_ACTION);
                                    var match =
                                            ("receiptId".equals(key)
                                                    ? db.enterprise.read(
                                                            new EnterpriseStore.EnterpriseByReceipt(
                                                                    actor.tenant(),
                                                                    endpoint.client(),
                                                                    actor.space(),
                                                                    actor.actor(),
                                                                    id(input, key)))
                                                    : db.enterprise.read(
                                                            new EnterpriseStore
                                                                    .EnterpriseByOperation(
                                                                    actor.tenant(),
                                                                    endpoint.client(),
                                                                    actor.space(),
                                                                    actor.actor(),
                                                                    id(input, key))));
                                    if (match == null) throw Failure.invisible();
                                    return match.call_id();
                                })
                        : id(input, "id");
        checkReadBinding(actor, call);
        var plan =
                db.transaction(
                        () -> {
                            access.require(actor, RECEIPT_ACTION);
                            var item = owned(actor, call);
                            jobs.requireReceipt(actor, item.job_id(), item.tool());
                            long now = System.currentTimeMillis();
                            boolean stale = false;
                            if ("sending".equals(item.state())) {
                                var pending =
                                        db.enterprise.read(
                                                new EnterpriseStore.EnterpriseLatest(
                                                        actor.tenant(), call));
                                stale = pending.expires_ms() <= now;
                                if (stale) {
                                    changed(
                                            db.enterprise.write(
                                                    new EnterpriseStore.EnterpriseDelivered(
                                                            "closed",
                                                            actor.tenant(),
                                                            pending.outbox_id())));
                                    if (pending.consumed_ms() == null)
                                        settle(actor, pending, false);
                                    if (!writing(item)) {
                                        outcome(
                                                item,
                                                "unknown",
                                                item.operation_id(),
                                                item.operation_revision(),
                                                item.operation_status(),
                                                null,
                                                0,
                                                0,
                                                null,
                                                item.intent_revision());
                                        notifyJob(actor, call);
                                    }
                                }
                            }
                            if (!writing(item)) return null;
                            boolean expired =
                                    item.intent_expires_ms() <= now
                                            && Set.of("ready", "interaction_required")
                                                    .contains(item.state());
                            if (stale
                                    || expired
                                    || "unknown".equals(item.state())
                                    || "enterprise_pending".equals(item.state()))
                                return reserve(actor, item, true, "receipt", Database.id());
                            return null;
                        });
        if (plan != null) execute(actor, plan, RECEIPT_ACTION);
        var scope = disclosure(actor, call);
        return db.transaction(
                () -> {
                    access.require(actor, RECEIPT_ACTION);
                    var item = owned(actor, call);
                    jobs.requireReceipt(actor, item.job_id(), item.tool());
                    expect(
                            Objects.equals(item.operation_id(), scope.operation())
                                    && item.operation_revision() <= scope.revision());
                    if ("receiptId".equals(key) && !scope.fields().contains("receipt"))
                        throw Failure.forbidden();
                    var result = view(item);
                    var args = access.content(actor, INPUT, item.input_ref());
                    if (scope.operation() != null) args.retain(scope.fields());
                    result.set("args", args);
                    var ticket = ticket(item);
                    if (ticket != null && scope.fields().contains("receipt"))
                        result.put("receiptId", ticket.receipt_id());
                    if (item.receipt_ref() != null) {
                        var facts = access.content(actor, OUTPUT, item.receipt_ref());
                        if (scope.operation() != null) facts.retain(scope.fields());
                        result.set("result", facts);
                    }
                    if (!"id".equals(key))
                        access.audit(
                                actor.tenant(),
                                actor.actor(),
                                "enterprise.receipt." + key,
                                Database.id(),
                                Secrets.digest(input),
                                Map.of("callId", call, "revision", scope.revision()));
                    return result;
                });
    }

    private record Disclosure(String operation, long revision, Set<String> fields) {}

    // The gateway checks the current get_outbound grant against its own journal.
    // This is never a warehouse call, a dispatch lease or a model execution.
    private Disclosure disclosure(Db03Actor actor, String call) {
        var operation =
                db.transaction(
                        () -> {
                            access.require(actor, RECEIPT_ACTION);
                            var item = owned(actor, call);
                            jobs.requireReceipt(actor, item.job_id(), item.tool());
                            return item.operation_id();
                        });
        if (operation == null) return new Disclosure(null, 0, Set.of());
        var request = endpoint.context(actor).put("operationId", operation);
        try {
            var proof = endpoint.post("operations/disclosure", Json.bytes(request));
            if (!operation.equals(id(proof, "operationId")) || !proof.path("fields").isArray()) throw Failure.malformed();
            var allowed = new java.util.HashSet<String>();
            for (var field : proof.get("fields"))
                if (!field.isTextual() || !allowed.add(field.textValue())) throw Failure.malformed();
            if (!allowed.containsAll(Set.of("operationId", "status", "revision"))) throw Failure.malformed();
            return new Disclosure(operation, positive(proof, "revision"), allowed);
        } catch (Failure error) {
            if (error.status == 403 || error.status == 404) throw error;
            throw new Failure(503, "RECEIPT_AUTHORITY_UNAVAILABLE");
        }
    }

    private EnterpriseStore.EnterpriseTicketView ticket(
            EnterpriseStore.EnterpriseOriginalView item) {
        if (!STOCK_SUBMIT.equals(item.action())) return null;
        return db.enterprise.read(
                new EnterpriseStore.EnterpriseTicket(
                        item.tenant_id(), endpoint.client(), item.call_id()));
    }

    private void rememberTicket(
            EnterpriseStore.EnterpriseOriginalView item,
            String operation,
            long revision,
            String status,
            String receipt) {
        expect(STOCK_SUBMIT.equals(item.action()) && Set.of("done", "denied").contains(status));
        db.enterprise.write(
                new EnterpriseStore.EnterpriseStoreReceipt(
                        item.tenant_id(),
                        endpoint.client(),
                        item.call_id(),
                        operation,
                        receipt,
                        revision,
                        System.currentTimeMillis()));
        var saved = ticket(item);
        expect(
                saved != null
                        && receipt.equals(saved.receipt_id())
                        && operation.equals(saved.operation_id())
                        && revision == saved.operation_revision());
    }

    // A completion notice without a warehouse document is a fact to reconcile, not a delivery.
    private String verifiedState(
            EnterpriseStore.EnterpriseOriginalView item, String state, String business) {
        return STOCK_SUBMIT.equals(item.action())
                        && "done".equals(business)
                        && ticket(item) == null
                ? "unknown"
                : state;
    }

    private static String stateFor(EnterpriseStore.EnterpriseOriginalView item, String status) {
        if (STOCK_RECEIPT.equals(item.action()) && STATUSES.contains(status)) return "succeeded";
        if (STOCK_CANCEL.equals(item.action())) {
            if ("cancelled".equals(status)) return "succeeded";
            if ("done".equals(status)) throw Failure.malformed();
        }
        return switch (status) {
            case "approved", "pending" -> "enterprise_pending";
            case "done" -> "succeeded";
            case "denied" -> "failed";
            case "rejected" -> "rejected";
            case "cancelled" -> "cancelled";
            case "unknown" -> "unknown";
            case "unsent" -> "confirmation";
            default -> throw Failure.malformed();
        };
    }

    void settle(
            Db03Actor actor, EnterpriseStore.EnterpriseOriginalEnvelopeView permit, boolean sent) {
        if (permit == null || permit.probe() == 1 || permit.settled_ms() != null) return;
        String origin = "enterprise/" + permit.outbox_id();
        budget.settle(actor, origin, sent ? permit.price_e8() : 0L);
        changed(
                db.enterprise.write(
                        new EnterpriseStore.EnterpriseSettled(
                                System.currentTimeMillis(), actor.tenant(), permit.outbox_id())));
    }

    void outcome(
            EnterpriseStore.EnterpriseOriginalView item,
            String state,
            String operation,
            long revision,
            String business,
            String interaction,
            long round,
            long current,
            String receipt,
            long intent) {
        changed(
                db.enterprise.write(
                        new EnterpriseStore.EnterpriseOutcome(
                                state,
                                operation,
                                revision,
                                business,
                                interaction,
                                round,
                                current,
                                receipt,
                                intent,
                                System.currentTimeMillis(),
                                item.tenant_id(),
                                item.call_id(),
                                item.revision())));
    }

    private Object execute(Db03Actor actor, Plan plan, String permission) {
        boolean claimed =
                db.transaction(
                        () -> {
                            long now = System.currentTimeMillis();
                            var item = owned(actor, plan.call());
                            if (item.revision() != plan.revision()) return false;
                            if (plan.probe()) {
                                access.require(actor, RECEIPT_ACTION);
                                jobs.requireReceipt(actor, item.job_id(), item.tool());
                            } else enabled(actor, item);
                            return db.enterprise.write(
                                            new EnterpriseStore.EnterpriseClaim(
                                                    now, actor.tenant(), plan.permit(), now))
                                    == 1;
                        });
        if (READ.equals(permission) && !claimed) throw new Failure(409, "REQUEST_PENDING");
        if (!claimed) return db.transaction(() -> response(actor, plan.call(), permission));
        ObjectNode response;
        try {
            response = endpoint.post(plan.probe() ? "operations/resolve" : "invocations", plan.payload());
        } catch (Failure unavailable) {
            // Once the permit is consumed only the same order can prove the outcome.
            response = null;
        }
        ObjectNode answer = response;
        db.transaction(
                () -> {
                    var item = row(actor.tenant(), plan.call());
                    if (item.revision() == plan.revision() && "sending".equals(item.state()))
                        finish(actor, item, plan, answer);
                    return null;
                });
        if (READ.equals(permission)) return null;
        return db.transaction(() -> response(actor, plan.call(), permission));
    }

    private void finish(
            Db03Actor actor,
            EnterpriseStore.EnterpriseOriginalView item,
            Plan plan,
            ObjectNode answer) {
        var permit =
                db.enterprise.read(
                        new EnterpriseStore.EnterpriseLookup(
                                actor.tenant(), plan.permit(), plan.call()));
        changed(
                db.enterprise.write(
                        new EnterpriseStore.EnterpriseDelivered(
                                answer == null ? "uncertain" : "observed",
                                actor.tenant(),
                                plan.permit())));
        var consumed =
                db.enterprise.read(
                        new EnterpriseStore.EnterpriseConsumed(actor.tenant(), plan.call()));
        String operation = consumed == null ? item.operation_id() : consumed.operation_id();
        long revision = item.operation_revision();
        long intent = item.intent_revision();
        String state = "unknown";
        String business = item.operation_status();
        String interaction = null;
        String receipt = null;
        long round = 0;
        long current = 0;
        if (answer != null && answer.has("operationId")) {
            String actual = id(answer, "operationId");
            if (operation != null && !actual.equals(operation)) throw Failure.malformed();
            operation = actual;
        }
        if (answer == null) {
            if (consumed == null && !plan.probe()) {
                settle(actor, permit, false);
                state = writing(item) ? "unknown" : "failed";
            }
        } else if ("interaction_required".equals(answer.path("status").textValue())) {
            expect(!plan.probe() && consumed == null && plan.call().equals(id(answer, "callId")));
            interaction = id(answer, "interactionId");
            round = positive(answer, "interactionRevision");
            current = positive(answer, "stateRevision");
            state = "interaction_required";
            settle(actor, permit, false);
        } else if (STOCK_READ.equals(item.action())) {
            if (consumed == null) throw Failure.malformed();
            var args = access.content(actor, INPUT, item.input_ref());
            var binding =
                    item.site_request_id() == null
                            ? jobs.binding(actor, item.job_id(), item.tool())
                            : null;
            if (binding != null && !ToolBinding.builtin(binding)) {
                checkedRows(answer, binding);
            } else {
                if (!string(args, "sku").equals(string(answer, "sku"))
                        || !Fields.isSafeInteger(answer.path("available"))
                        || !answer.path("unit").isTextual()) throw Failure.malformed();
                if ("stock_availability".equals(item.tool()))
                    answer.retain("sku", "available", "unit");
                else
                    answer.retain(
                            "sku", "name", "warehouse", "bin", "available", "unit", "updated");
            }
            receipt = access.putContent(actor, OUTPUT, answer);
            state = "succeeded";
            settle(actor, permit, true);
        } else {
            String status = id(answer, "status");
            if ("unsent".equals(status)) {
                expect(plan.probe());
                var reported = answer.path("intentRevision");
                if (!reported.isMissingNode() && (!Fields.isSafeInteger(reported) || reported.longValue() < 0))
                    throw Failure.malformed();
                intent = reported.isMissingNode() ? 0 : reported.longValue();
            } else {
                if (operation == null || (writing(item) && consumed == null)) throw Failure.malformed();
                long next = positive(answer, "revision");
                if (answer.has("receiptId")) rememberTicket(item, operation, next, status, id(answer, "receiptId"));
                if (next == revision && business != null) expect(business.equals(status));
                if (next >= revision) {
                    revision = next;
                    business = status;
                } else if (business != null) status = business;
                if (!writing(item)) {
                    var args = access.content(actor, INPUT, item.input_ref());
                    if (!operation.equals(id(args, "operationId"))) throw Failure.malformed();
                    answer.retain("operationId", "status", "revision", "application", "sku", "quantity", "before",
                            "after", "receipt", "original");
                    receipt = access.putContent(actor, OUTPUT, answer);
                    settle(actor, permit, consumed != null);
                }
            }
            state = stateFor(item, status);
        }
        if (operation != null && writing(item)) {
            var progress =
                    db.enterprise.read(
                            new EnterpriseStore.EnterpriseProgress(
                                    actor.tenant(), endpoint.client(), plan.call(), operation));
            if (progress != null && progress.operation_revision() >= revision) {
                if (progress.operation_revision() == revision && business != null)
                    expect(business.equals(progress.status()));
                revision = progress.operation_revision();
                business = progress.status();
                state = stateFor(item, business);
            }
        }
        // The gateway can deliver a committed event before returning the HTTP
        // response. Settle the final evidence once after merging both sources.
        if (writing(item) && consumed != null && !"unknown".equals(state))
            settle(actor, consumed, !"confirmation".equals(state));
        state = verifiedState(item, state, business);
        outcome(item, state, operation, revision, business, interaction, round, current, receipt, intent);
        if (item.site_request_id() == null
                && (!plan.probe()
                        || !Objects.equals(item.operation_status(), business)
                        || !"enterprise_pending".equals(state))) notifyJob(actor, plan.call());
    }

    Db03Actor caller(
            EnterpriseStore.EnterpriseOriginalView item,
            EnterpriseStore.EnterpriseOriginalEnvelopeView permit) {
        var owner =
                new Db03Actor(
                        item.tenant_id(),
                        item.member_id(),
                        item.space_id(),
                        "",
                        item.identity_epoch(),
                        false);
        var details = access.content(owner, SESSION, permit.session_ref());
        return new Db03Actor(owner.tenant(), owner.actor(), owner.space(), string(details, "session"),
                owner.identityEpoch(), false);
    }

    Object verify(JsonNode input, boolean consume) {
        var live = db.transaction(() -> binding(input));
        var actor = live.actor();
        access.refreshPrincipal(actor);
        if (actor.sessionId().startsWith("staff:")) {
            if (inventory == null) throw Failure.forbidden();
            inventory.refresh(actor, live.item().job_id());
        }
        return db.transaction(() -> verify(input, consume, actor));
    }

    private record Binding(
            Db03Actor actor,
            EnterpriseStore.EnterpriseOriginalView item,
            EnterpriseStore.EnterpriseOriginalEnvelopeView ticket) {}

    private Binding binding(JsonNode input) {
        shape(input, "tenant", "client", "actor", "callId", "permitId", "requestHash", "dispatchEpoch",
                "operationId", "action", "intentRevision", "interactionId");
        String tenant = id(input, "tenant");
        String call = id(input, "callId");
        String permit = id(input, "permitId");
        String digest = id(input, "requestHash");
        if (!endpoint.tenant().equals(tenant) || !endpoint.client().equals(id(input, "client")))
            throw Failure.forbidden();
        var item = row(tenant, call);
        var ticket = db.enterprise.read(new EnterpriseStore.EnterpriseLookup(tenant, permit, call));
        long now = System.currentTimeMillis();
        if (ticket == null
                || !"sending".equals(ticket.delivery())
                || !digest.equals(ticket.request_hash())
                || !item.member_id().equals(id(input, "actor"))
                || !item.action().equals(string(input, "action"))
                || !ticket.interaction_id().equals(string(input, "interactionId"))
                || ticket.call_revision() != item.revision()
                || !"sending".equals(item.state())
                || ticket.expires_ms() <= now) throw Failure.forbidden();
        return new Binding(caller(item, ticket), item, ticket);
    }

    private Object verify(JsonNode input, boolean consume, Db03Actor actor) {
        var binding = binding(input);
        if (!actor.equals(binding.actor())) throw Failure.forbidden();
        var ticket = binding.ticket();
        var item = binding.item();
        String tenant = actor.tenant();
        String call = item.call_id();
        String permit = ticket.outbox_id();
        String digest = id(input, "requestHash");
        String epoch = id(input, "dispatchEpoch");
        long now = System.currentTimeMillis();
        owned(actor, call);
        if (ticket.probe() == 1) {
            if (consume) throw Failure.forbidden();
            access.require(actor, RECEIPT_ACTION);
            jobs.requireReceipt(actor, item.job_id(), item.tool());
        } else {
            enabled(actor, item);
            if (consume) {
                String operation = string(input, "operationId");
                long revision = Fields.nonNegativeInteger(input, "intentRevision");
                if (writing(item)) {
                    id(input, "operationId");
                    expect(
                            (item.operation_id() == null || operation.equals(item.operation_id()))
                                    && item.intent_expires_ms() > now
                                    && revision == item.intent_revision() + 1);
                    access.require(actor, ENTERPRISE_CONFIRM);
                } else if (STOCK_RECEIPT.equals(item.action())) {
                    expect(
                            operation.equals(
                                    id(
                                            access.content(actor, INPUT, item.input_ref()),
                                            "operationId")));
                } else expect(operation.isEmpty() && revision == 0);
                changed(
                        db.enterprise.write(
                                new EnterpriseStore.EnterpriseConsume(
                                        now,
                                        epoch,
                                        operation.isEmpty() ? null : operation,
                                        revision,
                                        tenant,
                                        permit,
                                        call,
                                        item.revision(),
                                        now)));
            }
        }
        return Map.of(
                "permitId",
                permit,
                "callId",
                call,
                "requestHash",
                digest,
                "dispatchEpoch",
                epoch,
                "expiresAt",
                Math.min(now + 3000, ticket.expires_ms()));
    }

    Object receive(JsonNode input) {
        var keys = new java.util.ArrayList<>(List.of("eventId", "tenantRef", "installationRef", "sourceEpoch",
                "originKey", "operationId", "operationRevision", "kind", "occurredAt", "payloadHash"));
        if (input.has("receiptId")) keys.add("receiptId");
        shape(input, keys.toArray(String[]::new));
        String event = id(input, "eventId");
        String tenant = id(input, "tenantRef");
        String client = id(input, "installationRef");
        String call = id(input, "originKey");
        String operation = id(input, "operationId");
        String status = id(input, "kind");
        long revision = positive(input, "operationRevision");
        long at = positive(input, "occurredAt");
        var fields = new java.util.ArrayList<Object>(List.of(event, tenant, client, 1, call, operation, revision, status, at));
        String receipt = input.has("receiptId") ? id(input, "receiptId") : null;
        if (receipt != null) fields.add(receipt);
        String digest = Db03EnterpriseGateway.digest(Json.bytes(fields));
        if (!tenant.equals(endpoint.tenant()) || !client.equals(endpoint.client())
                || positive(input, "sourceEpoch") != 1 || !STATUSES.contains(status)
                || at > System.currentTimeMillis() / 1000 + 5 || !digest.equals(id(input, "payloadHash")))
            throw Failure.forbidden();
        var prior = db.enterprise.read(new EnterpriseStore.EnterpriseEvent(tenant, client, event));
        if (prior != null) {
            expect(digest.equals(prior.digest()));
            return Map.of("eventId", event);
        }
        var item = row(tenant, call);
        var consumed = db.enterprise.read(new EnterpriseStore.EnterpriseConsumed(tenant, call));
        if (!writing(item) || consumed == null || !operation.equals(consumed.operation_id()))
            throw Failure.invisible();
        // Leave a gap unacknowledged. The sender retains it for ordered replay, and
        // a receipt request may independently resolve the original operation.
        expect(revision <= Math.max(1, item.operation_revision()) + 1);
        if (receipt != null) rememberTicket(item, operation, revision, status, receipt);
        changed(
                db.enterprise.write(
                        new EnterpriseStore.EnterpriseReceive(
                                tenant,
                                client,
                                event,
                                digest,
                                call,
                                operation,
                                revision,
                                status,
                                at * 1000,
                                System.currentTimeMillis())));
        long previous = item.operation_revision();
        if (revision == previous && item.operation_status() != null)
            expect(status.equals(item.operation_status()));
        if (revision > previous && !"sending".equals(item.state())) {
            if (CLOSED.contains(item.state())) expect(status.equals(item.operation_status()));
            else {
                var actor = caller(item, consumed);
                settle(actor, consumed, true);
                outcome(
                        item,
                        verifiedState(item, stateFor(item, status), status),
                        operation,
                        revision,
                        status,
                        null,
                        0,
                        0,
                        null,
                        item.intent_revision());
                notifyJob(actor, call);
            }
        }
        return Map.of("eventId", event);
    }
}
