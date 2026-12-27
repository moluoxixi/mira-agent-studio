package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

import static io.mira.platform.Fields.id;
import static io.mira.platform.Fields.positive;
import static io.mira.platform.Fields.shape;
import static io.mira.platform.Fields.string;

/** Claims one original tool call and one short-lived dispatch permit per attempt. */
final class Db03EnterpriseOrders {
    private static final String READ = "enterprise.read";
    private static final String WRITE = "enterprise.write";
    private static final String RECEIPT = "enterprise.receipt";
    private static final String INPUT = "enterprise-arguments";
    private static final String SESSION = "enterprise-caller";
    private static final String ENVELOPE = "enterprise-delivery";
    private static final String OUTPUT = "enterprise-outcome";
    private static final Set<String> CLOSED = Set.of("succeeded", "rejected", "cancelled", "failed");
    private static final Set<String> STATUSES = Set.of("pending", "approved", "done", "rejected", "cancelled", "denied");
    private final Database db;
    private final Db03Access access;
    private final Db03Budget budget;
    private final Db03EnterpriseGateway endpoint;
    private final Map<String, Runnable> siteChecks = new ConcurrentHashMap<>();
    Db03Enterprise.Jobs jobs;
    Db03StaffInventory inventory;
    final Db03EnterprisePurchase purchase;

    void inventory(Db03StaffInventory validator) {
        if (inventory != null) throw new IllegalStateException("Inventory already attached");
        this.inventory = Objects.requireNonNull(validator);
    }

    Db03EnterpriseOrders(Database db, Db03Access access, Db03Budget budget, Db03EnterpriseGateway endpoint) {
        this.db = db;
        this.access = access;
        this.budget = budget;
        this.endpoint = endpoint;
        this.purchase = new Db03EnterprisePurchase(this, db, access, budget, endpoint);
    }

    void attach(Db03Enterprise.Jobs jobs) {
        if (this.jobs != null) throw new IllegalStateException("Jobs already attached");
        this.jobs = Objects.requireNonNull(jobs);
    }

    Object handle(Db03Actor actor, String operation, JsonNode input) {
        if (jobs == null) throw Failure.unavailable();
        if (actor.space() == null) throw Failure.forbidden();
        if (input.has("id") && db.transaction(() ->
                row(actor.tenant(), id(input, "id")).text("site_request_id") != null)) throw Failure.invisible();
        if (purchase.handles(actor, input)) return purchase.handle(actor, operation, input);
        return switch (operation) {
            case "enterprise.prepare" -> prepare(actor, input);
            case "enterprise.confirm" -> confirm(actor, input);
            case "enterprise.dispatch", "enterprise.continue" -> dispatch(actor, operation, input);
            case "enterprise.receipt" -> receipt(actor, input);
            default -> throw Failure.invisible();
        };
    }

    private static void expect(boolean valid) {
        if (!valid) throw new Failure(409, "REVISION_CONFLICT");
    }

    private static void changed(int count) { expect(count == 1); }

    // One local item per pending job, including a step that has not yet been prepared.
    // Never reconcile, send, bill, or read input text while rendering the inbox.
    List<ObjectNode> todo(Db03Actor actor) {
        var result = new java.util.ArrayList<ObjectNode>();
        var permissions = access.permissions(actor);
        for (var row : db.all("enterprise.todo", actor.tenant(), actor.space(), actor.actor(), System.currentTimeMillis())) {
            String job = row.text("job_id"), tool = row.text("tool"), state = row.text("state");
            try {
                jobs.requireReceipt(actor, job, tool);
                if (Set.of("waiting", "confirm", "ready", "interaction_required", "failed").contains(state)) {
                    if (!permissions.contains(WRITE) || ("cancel_outbound".equals(tool)
                            && !permissions.contains("enterprise.cancel"))) continue;
                    if (Set.of("submit_outbound", "cancel_outbound", "purchase_fulfillment").contains(tool)
                            && !permissions.contains("enterprise.confirm")) continue;
                }
                if ("receipt".equals(state) && !permissions.contains("jobs.resume")) continue;
                if ("failed".equals(state) && (!permissions.contains("jobs.retry")
                        || !jobs.purchaseState(actor, job).path("retryable").asBoolean())) continue;
                result.add(DomainInput.object().put("jobId", job).put("tool", tool).put("state", state));
            } catch (Failure revoked) {
                if (revoked.status >= 500) throw revoked;
            }
        }
        return result;
    }

    private static String action(String tool, JsonNode args) {
        switch (tool) {
            case "submit_outbound" -> {
                shape(args, "sku", "quantity");
                if (!args.path("quantity").isIntegralNumber() || positive(args, "quantity") > 20)
                    throw Failure.invalid();
            }
            case "stock_lookup", "stock_availability" -> shape(args, "sku");
            case "cancel_outbound" -> {
                shape(args, "original");
                id(args, "original");
                return "stock.cancel";
            }
            case "get_outbound" -> {
                shape(args, "operationId");
                id(args, "operationId");
                return "stock.receipt";
            }
            default -> throw Failure.invalid();
        }
        if (!string(args, "sku").matches("[A-Z0-9][A-Z0-9_-]{1,31}")) throw Failure.invalid();
        return tool.equals("submit_outbound") ? "stock.submit" : "stock.read";
    }

    Database.Row row(String tenant, String call) {
        var found = db.one("enterprise.call", tenant, call);
        if (found == null || !endpoint.client().equals(found.text("installation_ref")))
            throw Failure.invisible();
        return found;
    }

    Database.Row owned(Db03Actor actor, String call) {
        var item = row(actor.tenant(), call);
        if (!actor.actor().equals(item.text("member_id")) || !actor.space().equals(item.text("space_id")))
            throw Failure.invisible();
        if (actor.identityEpoch() != item.number("identity_epoch")
                || access.member(actor, actor.space()) != item.number("membership_epoch"))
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

    private Db03StaffInventory.Duty duty(Db03Actor actor, Database.Row item) {
        if (inventory == null || !"stock_lookup".equals(item.text("tool"))) throw Failure.forbidden();
        var duty = inventory.require(actor, item.text("job_id"));
        if (!duty.position().equals(item.text("step_id"))
                || !duty.sku().equals(string(access.content(actor, INPUT, item.text("input_ref")), "sku")))
            throw Failure.forbidden();
        return duty;
    }

    private void original(Db03Actor actor, JsonNode args, boolean consumed) {
        access.require(actor, "enterprise.cancel");
        access.require(actor, RECEIPT);
        var source = db.one("enterprise.byOperation", actor.tenant(), endpoint.client(), actor.space(),
                actor.actor(), id(args, "original"));
        if (source == null) throw Failure.invisible();
        var order = owned(actor, source.text("call_id"));
        if (!"stock.submit".equals(order.text("action"))) throw Failure.invisible();
        jobs.requireReceipt(actor, order.text("job_id"), order.text("tool"));
        expect(consumed || "enterprise_pending".equals(order.text("state"))
                && "pending".equals(order.text("operation_status")));
    }

    private void enabled(Db03Actor actor, Database.Row item) {
        if (item.text("site_request_id") != null) {
            access.require(actor, READ);
            Runnable check = siteChecks.get(item.text("call_id"));
            if (check == null) throw Failure.forbidden();
            check.run();
            return;
        }
        access.require(actor, WRITE);
        jobs.requireTool(actor, item.text("job_id"), item.text("tool"));
        if (actor.sessionId().startsWith("staff:")) duty(actor, item);
        if ("stock.receipt".equals(item.text("action"))) access.require(actor, RECEIPT);
        if ("stock.cancel".equals(item.text("action"))) {
            var prior = db.one("enterprise.consumed", actor.tenant(), item.text("call_id"));
            original(actor, access.content(actor, INPUT, item.text("input_ref")), prior != null);
        }
    }

    ObjectNode view(Database.Row item) {
        var result = JsonNodeFactory.instance.objectNode()
                .put("id", item.text("call_id")).put("jobId", item.text("job_id"))
                .put("tool", item.text("tool")).put("status", item.text("state"))
                .put("revision", item.number("revision"));
        if (item.text("operation_id") != null) result.put("operationId", item.text("operation_id"));
        if (item.text("operation_status") != null) result.put("businessStatus", item.text("operation_status"));
        if ("interaction_required".equals(item.text("state")))
            result.put("url", endpoint.origin() + "/gateway/v1/interactions/" + item.text("interaction_id") + "/start");
        return result;
    }

    private ObjectNode notifyJob(Db03Actor actor, String call) {
        var item = row(actor.tenant(), call);
        jobs.toolResult(actor, item.text("job_id"), call, item.text("state"), item.text("operation_id"));
        return view(item);
    }

    // A site never acquires its author's authority. A callback from a previous
    // process has no registered verifier and therefore cannot consume a permit.
    JsonNode siteInventory(Db03Actor actor, String origin, String sku, Runnable recheck) {
        var args = JsonNodeFactory.instance.objectNode().put("sku", sku);
        var input = args.deepCopy().put("requestId", origin);
        action("stock_availability", args);
        String digest = Secrets.hash("stock_availability", Db03Access.digest(args));
        access.command(actor, "enterprise.site", READ, input, recheck, () -> {
            recheck.run();
            String call = Database.id();
            changed(db.update("enterprise.prepareSite", actor.tenant(), call, endpoint.client(), actor.space(),
                    actor.actor(), actor.identityEpoch(), access.member(actor, actor.space()), origin, digest,
                    access.putContent(actor, INPUT, args), System.currentTimeMillis()));
            reserve(actor, row(actor.tenant(), call), false, "enterprise.site", origin);
            return Map.of("id", call);
        });
        final String call = db.transaction(() -> {
            var stored = db.one("enterprise.site", actor.tenant(), endpoint.client(), actor.space(), actor.actor(), origin);
            if (stored == null || !digest.equals(stored.text("input_digest"))) throw Failure.invisible();
            return stored.text("call_id");
        });
        if (siteChecks.putIfAbsent(call, recheck) != null) throw new Failure(409, "REQUEST_PENDING");
        try {
            var plan = db.transaction(() -> {
                var item = owned(actor, call);
                enabled(actor, item);
                if (!item.text("state").equals("sending")) return null;
                var ticket = db.one("enterprise.latest", actor.tenant(), call);
                if (ticket.number("expires_ms") <= System.currentTimeMillis()) {
                    changed(db.update("enterprise.delivered", "closed", actor.tenant(), ticket.text("outbox_id")));
                    if (ticket.fields().get("consumed_ms") == null) settle(actor, ticket, false);
                    outcome(item, "failed", null, 0, null, null, 0, 0, null, 0);
                    return null;
                }
                return envelope(actor, item, ticket);
            });
            if (plan != null) execute(actor, plan, READ);
            return db.transaction(() -> {
                var item = owned(actor, call);
                enabled(actor, item);
                if (!"succeeded".equals(item.text("state"))) throw Failure.unavailable();
                return access.content(actor, OUTPUT, item.text("receipt_ref"));
            });
        } finally {
            siteChecks.remove(call, recheck);
        }
    }

    private Object prepare(Db03Actor actor, JsonNode input) {
        shape(input, "requestId", "jobId", "step", "ordinal", "tool", "args");
        var args = input.path("args");
        String job = id(input, "jobId"), step = id(input, "step"), tool = id(input, "tool");
        long ordinal = positive(input, "ordinal");
        String action = action(tool, args);
        String digest = Secrets.hash(tool, Db03Access.digest(args));
        return access.command(actor, "enterprise.prepare", WRITE, input, () -> {
            jobs.requireReceipt(actor, job, tool);
            if ("stock.receipt".equals(action)) access.require(actor, RECEIPT);
            if ("stock.cancel".equals(action)) original(actor, args, true);
        }, () -> {
            jobs.requireTool(actor, job, tool);
            if ("stock.receipt".equals(action)) access.require(actor, RECEIPT);
            if ("stock.cancel".equals(action)) original(actor, args, false);
            var prior = db.one("enterprise.original", actor.tenant(), endpoint.client(), job, step, ordinal);
            if (prior != null) {
                var original = owned(actor, prior.text("call_id"));
                if (!digest.equals(original.text("input_digest"))) throw new Failure(409, "SUBMISSION_CONFLICT");
                return view(original);
            }
            String call = Database.id();
            changed(db.update("enterprise.prepare", actor.tenant(), call, endpoint.client(), actor.space(),
                    actor.actor(), actor.identityEpoch(), access.member(actor, actor.space()), job, step,
                    ordinal, tool, action, digest, access.putContent(actor, INPUT, args),
                    writing(action) ? "confirmation" : "ready", System.currentTimeMillis()));
            return notifyJob(actor, call);
        });
    }

    private Object confirm(Db03Actor actor, JsonNode input) {
        shape(input, "requestId", "id", "expectedRevision", "decision");
        String call = id(input, "id");
        String decision = id(input, "decision");
        if (!Set.of("confirm", "reject").contains(decision)) throw Failure.invalid();
        return access.command(actor, "enterprise.confirm", "enterprise.confirm", input, () -> {
            var item = owned(actor, call);
            jobs.requireReceipt(actor, item.text("job_id"), item.text("tool"));
            if ("stock.cancel".equals(item.text("action"))) access.require(actor, "enterprise.cancel");
        }, () -> {
            var item = owned(actor, call);
            enabled(actor, item);
            long revision = positive(input, "expectedRevision");
            expect(revision == item.number("revision") && "confirmation".equals(item.text("state")));
            long now = System.currentTimeMillis(), expires = now + 300_000;
            String intent = Database.id();
            changed(db.update("enterprise.intent", actor.tenant(), call, revision, intent, actor.actor(),
                    item.text("input_digest"), decision, now, expires));
            changed(db.update("enterprise.confirm", decision.equals("confirm") ? "ready" : "cancelled",
                    intent, expires, now, actor.tenant(), call, revision));
            return notifyJob(actor, call);
        });
    }

    private record Plan(String call, String permit, long revision, boolean probe, byte[] payload) {}

    private static boolean writing(String action) {
        return "stock.submit".equals(action) || "stock.cancel".equals(action);
    }

    private static boolean writing(Database.Row item) {
        return writing(item.text("action"));
    }

    private Plan reserve(Db03Actor actor, Database.Row item, boolean probe, String command, String request) {
        String call = item.text("call_id"), permit = Database.id();
        long revision = item.number("revision") + 1, now = System.currentTimeMillis();
        long expires = (now + 45_000) / 1000;
        String interaction = !probe ? item.text("interaction_id") : null;
        var args = access.content(actor, INPUT, item.text("input_ref"));
        expect(Secrets.hash(item.text("tool"), Db03Access.digest(args)).equals(item.text("input_digest")));
        boolean site = item.text("site_request_id") != null;
        var data = endpoint.context(actor).put("mode", "user").put("tool", item.text("tool"))
                .put("action", item.text("action")).put("chain", site ? "site" : item.text("job_id"))
                .put("execution", site ? item.text("site_request_id") : item.text("job_id")).put("step", item.text("step_id"))
                .put("attempt", 1).put("occurrence", item.number("ordinal"))
                .put("callId", call).put("permitId", permit).put("expiresAt", expires)
                .put("intentRef", writing(item) ? item.text("intent_ref") : call)
                .put("intentRevision", item.number("intent_revision"))
                .put("intentExpires", item.number("intent_expires_ms") / 1000);
        if (actor.sessionId().startsWith("staff:")) {
            var assignment = duty(actor, item);
            data.put("mode", assignment.mode()).put("chain", assignment.id()).put("execution", assignment.id())
                    .put("session", assignment.basis());
        }
        data.set("args", args);
        if (interaction != null) {
            data.putObject("ref").put("interactionId", interaction)
                    .put("interactionRevision", item.number("interaction_round"))
                    .put("stateRevision", item.number("interaction_revision") + 1).put("command", permit);
        } else if (!probe && item.number("intent_revision") > 0) data.put("renew", true);
        byte[] payload = Json.bytes(data);
        var session = JsonNodeFactory.instance.objectNode().put("session", actor.sessionId());
        changed(db.update("enterprise.send", now, actor.tenant(), call, item.number("revision"), item.text("state")));
        long amount = probe ? 0 : price(actor, item);
        changed(db.update("enterprise.permit", actor.tenant(), permit, call, revision,
                Db03EnterpriseGateway.digest(payload), access.putContent(actor, SESSION, session),
                interaction == null ? "" : interaction, probe ? 1 : 0, expires * 1000, amount,
                access.putContent(actor, ENVELOPE, data), request, command, now));
        if (!probe) {
            var usage = site || !access.config().capabilities().contains("jobs") ? Db03Budget.Usage.EMPTY
                    : Db03Budget.Usage.forJob(DomainInput.found(db.one("job.get", actor.tenant(), item.text("job_id"))));
            budget.reserve(actor, "enterprise/" + permit, "enterprise." + item.text("tool"), amount, usage);
            budget.sent(actor, "enterprise/" + permit);
        }
        return new Plan(call, permit, revision, probe, payload);
    }

    long price(Db03Actor actor, Database.Row item) {
        for (var tenant : access.config().tenants()) {
            if (!actor.tenant().equals(tenant.path("tenant").asText())) continue;
            var price = tenant.path("enterprisePricesE8").path(item.text("tool"));
            if (price.isMissingNode() && access.rehearsal()) return 1;
            if (price.isIntegralNumber() && price.canConvertToLong()
                    && price.longValue() >= 0 && price.longValue() <= 9_007_199_254_740_991L)
                return price.longValue();
        }
        throw new Failure(503, "PRICE_UNAVAILABLE");
    }

    private Object dispatch(Db03Actor actor, String operation, JsonNode input) {
        shape(input, "requestId", "id", "expectedRevision");
        String call = id(input, "id");
        boolean resume = operation.equals("enterprise.continue");
        String command = id(input, "requestId");
        if (resume) checkReady(actor, call, input);

        access.command(actor, operation, WRITE, input, () -> {
            var item = owned(actor, call);
            enabled(actor, item);
            expect(item.number("revision") == positive(input, "expectedRevision")
                    && (resume ? "interaction_required" : "ready").equals(item.text("state")));
            if (writing(item) && item.number("intent_expires_ms") <= System.currentTimeMillis())
                throw new Failure(409, "RECONFIRM_REQUIRED");
            reserve(actor, item, false, operation, command);
            return Map.of("id", call);
        });
        var plan = db.transaction(() -> {
            var item = owned(actor, call);
            var ticket = db.one("enterprise.originalEnvelope", actor.tenant(), call, operation, command);
            if (ticket == null || !"prepared".equals(ticket.text("delivery"))) return null;
            enabled(actor, item);
            return envelope(actor, item, ticket);
        });
        if (plan == null) return db.transaction(() -> response(actor, call, WRITE));
        return execute(actor, plan, WRITE);
    }

    private Plan envelope(Db03Actor actor, Database.Row item, Database.Row ticket) {
        expect(item.number("revision") == ticket.number("call_revision"));
        byte[] payload = Json.bytes(access.content(actor, ENVELOPE, ticket.text("envelope_ref")));
        if (!Db03EnterpriseGateway.digest(payload).equals(ticket.text("request_hash"))) throw Failure.unavailable();
        return new Plan(item.text("call_id"), ticket.text("outbox_id"), item.number("revision"), false, payload);
    }

    private ObjectNode response(Db03Actor actor, String call, String permission) {
        access.require(actor, permission);
        var item = owned(actor, call);
        if (RECEIPT.equals(permission)) jobs.requireReceipt(actor, item.text("job_id"), item.text("tool"));
        else jobs.requireTool(actor, item.text("job_id"), item.text("tool"));
        var result = view(item);
        // A replay of the original dispatch cannot stand in for a fresh disclosure check.
        if (item.text("receipt_ref") != null && !"stock.receipt".equals(item.text("action"))
                && access.permissions(actor).contains(RECEIPT))
            result.set("result", access.content(actor, OUTPUT, item.text("receipt_ref")));
        return result;
    }

    private void checkReady(Db03Actor actor, String call, JsonNode input) {
        var request = db.transaction(() -> {
            var item = owned(actor, call);
            if (!"interaction_required".equals(item.text("state"))
                    || item.number("revision") != positive(input, "expectedRevision")) return null;
            enabled(actor, item);
            return endpoint.context(actor).put("callId", call).put("interactionId", item.text("interaction_id"));
        });
        if (request == null) return;
        var status = endpoint.post("interactions/resolve", Json.bytes(request));
        if (!"ready".equals(status.path("status").textValue())
                || !id(request, "interactionId").equals(id(status, "interactionId")))
            throw new Failure(409, "AUTHORIZATION_PENDING");
    }

    // For job resumption only. Read the final local evidence under the same
    // transaction as the job transition. This path never queries the gateway.
    String receiptText(Db03Actor actor, String call) {
        access.require(actor, RECEIPT);
        var item = owned(actor, call);
        if (item.text("job_id") == null) throw Failure.invisible();
        jobs.requireReceipt(actor, item.text("job_id"), item.text("tool"));
        expect("succeeded".equals(item.text("state")));
        if (Db03EnterprisePurchase.TOOL.equals(item.text("tool"))) return purchase.summary(actor, item);
        if ("stock.read".equals(item.text("action"))) {
            var facts = access.content(actor, OUTPUT, item.text("receipt_ref"));
            var args = access.content(actor, INPUT, item.text("input_ref"));
            String sku = string(args, "sku");
            if (!sku.equals(string(facts, "sku")) || !facts.path("available").isIntegralNumber()
                    || !facts.path("available").canConvertToLong()) throw Failure.malformed();
            return "商品 " + sku + " 的可用量为 " + facts.path("available").longValue() + "。";
        }
        if ("stock.receipt".equals(item.text("action"))) {
            String label = switch (item.text("operation_status")) {
                case "pending" -> "等待审批";
                case "approved" -> "已批准，等待执行";
                case "done" -> "已执行";
                case "denied" -> "已拒绝";
                case "rejected" -> "未通过";
                case "cancelled" -> "已撤销";
                default -> throw Failure.malformed();
            };
            return "出库单 " + item.text("operation_id") + " " + label + "。";
        }
        if ("stock.cancel".equals(item.text("action"))) {
            expect("cancelled".equals(item.text("operation_status")) && item.text("operation_id") != null);
            String source = id(access.content(actor, INPUT, item.text("input_ref")), "original");
            return "出库单 " + source + " 已撤销。撤单号 " + item.text("operation_id") + "。";
        }
        expect("done".equals(item.text("operation_status")) && item.text("operation_id") != null);
        return "出库单 " + item.text("operation_id") + " 已执行。";
    }

    private Object receipt(Db03Actor actor, JsonNode input) {
        String key = input.has("receiptId") ? "receiptId" : input.has("operationId") ? "operationId" : "id";
        shape(input, key);
        String call = !"id".equals(key) ? db.transaction(() -> {
            access.require(actor, RECEIPT);
            var match = db.one("receiptId".equals(key) ? "enterprise.byReceipt" : "enterprise.byOperation",
                    actor.tenant(), endpoint.client(), actor.space(), actor.actor(), id(input, key));
            if (match == null) throw Failure.invisible();
            return match.text("call_id");
        }) : id(input, "id");
        var plan = db.transaction(() -> {
            access.require(actor, RECEIPT);
            var item = owned(actor, call);
            jobs.requireReceipt(actor, item.text("job_id"), item.text("tool"));
            long now = System.currentTimeMillis();
            boolean stale = false;
            if ("sending".equals(item.text("state"))) {
                var pending = db.one("enterprise.latest", actor.tenant(), call);
                stale = pending.number("expires_ms") <= now;
                if (stale) {
                    changed(db.update("enterprise.delivered", "closed", actor.tenant(), pending.text("outbox_id")));
                    if (pending.fields().get("consumed_ms") == null) settle(actor, pending, false);
                    if (!writing(item)) {
                        outcome(item, "unknown", item.text("operation_id"), item.number("operation_revision"),
                                item.text("operation_status"), null, 0, 0, null, item.number("intent_revision"));
                        notifyJob(actor, call);
                    }
                }
            }
            if (!writing(item)) return null;
            boolean expired = item.number("intent_expires_ms") <= now
                    && Set.of("ready", "interaction_required").contains(item.text("state"));
            if (stale || expired || "unknown".equals(item.text("state")) || "enterprise_pending".equals(item.text("state")))
                return reserve(actor, item, true, "receipt", Database.id());
            return null;
        });
        if (plan != null) execute(actor, plan, RECEIPT);
        var scope = disclosure(actor, call);
        return db.transaction(() -> {
            access.require(actor, RECEIPT);
            var item = owned(actor, call);
            jobs.requireReceipt(actor, item.text("job_id"), item.text("tool"));
            expect(Objects.equals(item.text("operation_id"), scope.operation())
                    && item.number("operation_revision") <= scope.revision());
            if ("receiptId".equals(key) && !scope.fields().contains("receipt")) throw Failure.forbidden();
            var result = view(item);
            var args = access.content(actor, INPUT, item.text("input_ref"));
            if (scope.operation() != null) args.retain(scope.fields());
            result.set("args", args);
            var ticket = ticket(item);
            if (ticket != null && scope.fields().contains("receipt")) result.put("receiptId", ticket.text("receipt_id"));
            if (item.text("receipt_ref") != null) {
                var facts = access.content(actor, OUTPUT, item.text("receipt_ref"));
                if (scope.operation() != null) facts.retain(scope.fields());
                result.set("result", facts);
            }
            if (!"id".equals(key)) access.audit(actor.tenant(), actor.actor(), "enterprise.receipt." + key,
                    Database.id(), Db03Access.digest(input), Map.of("callId", call, "revision", scope.revision()));
            return result;
        });
    }

    private record Disclosure(String operation, long revision, Set<String> fields) {}

    // The gateway checks the current get_outbound grant against its own journal.
    // This is never a warehouse call, a dispatch lease or a model execution.
    private Disclosure disclosure(Db03Actor actor, String call) {
        var operation = db.transaction(() -> {
            access.require(actor, RECEIPT);
            var item = owned(actor, call);
            jobs.requireReceipt(actor, item.text("job_id"), item.text("tool"));
            return item.text("operation_id");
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

    private Database.Row ticket(Database.Row item) {
        if (!"stock.submit".equals(item.text("action"))) return null;
        return db.one("enterprise.ticket", item.text("tenant_id"), endpoint.client(), item.text("call_id"));
    }

    private void rememberTicket(Database.Row item, String operation, long revision, String status, String receipt) {
        expect("stock.submit".equals(item.text("action")) && Set.of("done", "denied").contains(status));
        db.update("enterprise.storeReceipt", item.text("tenant_id"), endpoint.client(), item.text("call_id"),
                operation, receipt, revision, System.currentTimeMillis());
        var saved = ticket(item);
        expect(saved != null && receipt.equals(saved.text("receipt_id")) && operation.equals(saved.text("operation_id"))
                && revision == saved.number("operation_revision"));
    }

    // A completion notice without a warehouse document is a fact to reconcile, not a delivery.
    private String verifiedState(Database.Row item, String state, String business) {
        return "stock.submit".equals(item.text("action")) && "done".equals(business)
                && ticket(item) == null ? "unknown" : state;
    }

    private static String stateFor(Database.Row item, String status) {
        if ("stock.receipt".equals(item.text("action")) && STATUSES.contains(status)) return "succeeded";
        if ("stock.cancel".equals(item.text("action"))) {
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

    void settle(Db03Actor actor, Database.Row permit, boolean sent) {
        if (permit == null || permit.number("probe") == 1 || permit.fields().get("settled_ms") != null) return;
        String origin = "enterprise/" + permit.text("outbox_id");
        budget.settle(actor, origin, sent ? permit.number("price_e8") : 0L);
        changed(db.update("enterprise.settled", System.currentTimeMillis(), actor.tenant(), permit.text("outbox_id")));
    }

    void outcome(Database.Row item, String state, String operation, long revision,
            String business, String interaction, long round, long current, String receipt, long intent) {
        changed(db.update("enterprise.outcome", state, operation, revision, business,
                interaction, round, current, receipt, intent, System.currentTimeMillis(),
                item.text("tenant_id"), item.text("call_id"), item.number("revision")));
    }

    private Object execute(Db03Actor actor, Plan plan, String permission) {
        boolean claimed = db.transaction(() -> {
            long now = System.currentTimeMillis();
            var item = owned(actor, plan.call());
            if (item.number("revision") != plan.revision()) return false;
            if (plan.probe()) {
                access.require(actor, RECEIPT);
                jobs.requireReceipt(actor, item.text("job_id"), item.text("tool"));
            } else enabled(actor, item);
            return db.update("enterprise.claim", now, actor.tenant(), plan.permit(), now) == 1;
        });
        if (permission.equals(READ) && !claimed) throw new Failure(409, "REQUEST_PENDING");
        if (!claimed) return db.transaction(() -> response(actor, plan.call(), permission));
        ObjectNode response;
        try {
            response = endpoint.post(plan.probe() ? "operations/resolve" : "invocations", plan.payload());
        } catch (Failure unavailable) {
            // Once the permit is consumed only the same order can prove the outcome.
            response = null;
        }
        ObjectNode answer = response;
        db.transaction(() -> {
            var item = row(actor.tenant(), plan.call());
            if (item.number("revision") == plan.revision() && item.text("state").equals("sending"))
                finish(actor, item, plan, answer);
            return null;
        });
        if (permission.equals(READ)) return null;
        return db.transaction(() -> response(actor, plan.call(), permission));
    }

    private void finish(Db03Actor actor, Database.Row item, Plan plan, ObjectNode answer) {
        var permit = db.one("enterprise.lookup", actor.tenant(), plan.permit(), plan.call());
        changed(db.update("enterprise.delivered", answer == null ? "uncertain" : "observed", actor.tenant(), plan.permit()));
        var consumed = db.one("enterprise.consumed", actor.tenant(), plan.call());
        String operation = consumed == null ? item.text("operation_id") : consumed.text("operation_id");
        long revision = item.number("operation_revision"), intent = item.number("intent_revision");
        String state = "unknown", business = item.text("operation_status"), interaction = null, receipt = null;
        long round = 0, current = 0;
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
        } else if ("stock.read".equals(item.text("action"))) {
            if (consumed == null) throw Failure.malformed();
            var args = access.content(actor, INPUT, item.text("input_ref"));
            if (!string(args, "sku").equals(string(answer, "sku")) || !answer.path("available").isIntegralNumber()
                    || !answer.path("unit").isTextual()) throw Failure.malformed();
            if (item.text("tool").equals("stock_availability")) answer.retain("sku", "available", "unit");
            else answer.retain("sku", "name", "warehouse", "bin", "available", "unit", "updated");
            receipt = access.putContent(actor, OUTPUT, answer);
            state = "succeeded";
            settle(actor, permit, true);
        } else {
            String status = id(answer, "status");
            if ("unsent".equals(status)) {
                expect(plan.probe());
                intent = answer.path("intentRevision").asLong();
                if (intent < 0) throw Failure.malformed();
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
                    var args = access.content(actor, INPUT, item.text("input_ref"));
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
            var progress = db.one("enterprise.progress", actor.tenant(), endpoint.client(), plan.call(), operation);
            if (progress != null && progress.number("operation_revision") >= revision) {
                if (progress.number("operation_revision") == revision && business != null)
                    expect(business.equals(progress.text("status")));
                revision = progress.number("operation_revision");
                business = progress.text("status");
                state = stateFor(item, business);
            }
        }
        // The gateway can deliver a committed event before returning the HTTP
        // response. Settle the final evidence once after merging both sources.
        if (writing(item) && consumed != null && !state.equals("unknown"))
            settle(actor, consumed, !state.equals("confirmation"));
        state = verifiedState(item, state, business);
        outcome(item, state, operation, revision, business, interaction, round, current, receipt, intent);
        if (item.text("site_request_id") == null && (!plan.probe()
                || !Objects.equals(item.text("operation_status"), business)
                || !state.equals("enterprise_pending"))) notifyJob(actor, plan.call());
    }

    Db03Actor caller(Database.Row item, Database.Row permit) {
        var owner = new Db03Actor(item.text("tenant_id"), item.text("member_id"), item.text("space_id"),
                "", item.number("identity_epoch"), false);
        var details = access.content(owner, SESSION, permit.text("session_ref"));
        return new Db03Actor(owner.tenant(), owner.actor(), owner.space(), string(details, "session"),
                owner.identityEpoch(), false);
    }

    Object gateway(String path, JsonNode input) {
        if ("/api/gateway/events".equals(path)) return db.transaction(() -> receive(input));
        boolean consume = switch (path) {
            case "/api/gateway/dispatch-authorizations/check" -> false;
            case "/api/gateway/dispatch-authorizations/consume" -> true;
            default -> throw Failure.invisible();
        };
        if (input.path("action").asText().startsWith("procurement.")) return purchase.dispatch.verify(input, consume);
        var live = db.transaction(() -> binding(input));
        var actor = live.actor();
        access.refreshPrincipal(actor);
        if (actor.sessionId().startsWith("staff:")) {
            if (inventory == null) throw Failure.forbidden();
            inventory.refresh(actor, live.item().text("job_id"));
        }
        return db.transaction(() -> verify(input, consume, actor));
    }

    private record Binding(Db03Actor actor, Database.Row item, Database.Row ticket) {}

    private Binding binding(JsonNode input) {
        shape(input, "tenant", "client", "actor", "callId", "permitId", "requestHash", "dispatchEpoch",
                "operationId", "action", "intentRevision", "interactionId");
        String tenant = id(input, "tenant"), call = id(input, "callId"), permit = id(input, "permitId");
        String digest = id(input, "requestHash");
        if (!endpoint.tenant().equals(tenant) || !endpoint.client().equals(id(input, "client")))
            throw Failure.forbidden();
        var item = row(tenant, call);
        var ticket = db.one("enterprise.lookup", tenant, permit, call);
        long now = System.currentTimeMillis();
        if (ticket == null || !"sending".equals(ticket.text("delivery")) || !digest.equals(ticket.text("request_hash"))
                || !item.text("member_id").equals(id(input, "actor"))
                || !item.text("action").equals(string(input, "action"))
                || !ticket.text("interaction_id").equals(string(input, "interactionId"))
                || ticket.number("call_revision") != item.number("revision")
                || !item.text("state").equals("sending") || ticket.number("expires_ms") <= now)
            throw Failure.forbidden();
        return new Binding(caller(item, ticket), item, ticket);
    }

    private Object verify(JsonNode input, boolean consume, Db03Actor actor) {
        var binding = binding(input);
        if (!actor.equals(binding.actor())) throw Failure.forbidden();
        var ticket = binding.ticket();
        var item = binding.item();
        String tenant = actor.tenant(), call = item.text("call_id"), permit = ticket.text("outbox_id");
        String digest = id(input, "requestHash"), epoch = id(input, "dispatchEpoch");
        long now = System.currentTimeMillis();
        owned(actor, call);
        if (ticket.number("probe") == 1) {
            if (consume) throw Failure.forbidden();
            access.require(actor, RECEIPT);
            jobs.requireReceipt(actor, item.text("job_id"), item.text("tool"));
        } else {
            enabled(actor, item);
            if (consume) {
                String operation = string(input, "operationId");
                if (!input.path("intentRevision").isIntegralNumber()) throw Failure.invalid();
                long revision = input.path("intentRevision").longValue();
                if (writing(item)) {
                    id(input, "operationId");
                    expect((item.text("operation_id") == null || operation.equals(item.text("operation_id")))
                            && item.number("intent_expires_ms") > now && revision == item.number("intent_revision") + 1);
                    access.require(actor, "enterprise.confirm");
                } else if ("stock.receipt".equals(item.text("action"))) {
                    expect(operation.equals(id(access.content(actor, INPUT, item.text("input_ref")), "operationId")));
                } else expect(operation.isEmpty() && revision == 0);
                changed(db.update("enterprise.consume", now, epoch, operation.isEmpty() ? null : operation,
                        revision, tenant, permit, call, item.number("revision"), now));
            }
        }
        return Map.of("permitId", permit, "callId", call, "requestHash", digest, "dispatchEpoch", epoch,
                "expiresAt", Math.min(now + 3000, ticket.number("expires_ms")));
    }

    private Object receive(JsonNode input) {
        var keys = new java.util.ArrayList<>(List.of("eventId", "tenantRef", "installationRef", "sourceEpoch",
                "originKey", "operationId", "operationRevision", "kind", "occurredAt", "payloadHash"));
        if (input.has("receiptId")) keys.add("receiptId");
        shape(input, keys.toArray(String[]::new));
        String event = id(input, "eventId"), tenant = id(input, "tenantRef"), client = id(input, "installationRef");
        String call = id(input, "originKey"), operation = id(input, "operationId"), status = id(input, "kind");
        long revision = positive(input, "operationRevision"), at = positive(input, "occurredAt");
        var fields = new java.util.ArrayList<Object>(List.of(event, tenant, client, 1, call, operation, revision, status, at));
        String receipt = input.has("receiptId") ? id(input, "receiptId") : null;
        if (receipt != null) fields.add(receipt);
        String digest = Db03EnterpriseGateway.digest(Json.bytes(fields));
        if (!tenant.equals(endpoint.tenant()) || !client.equals(endpoint.client())
                || positive(input, "sourceEpoch") != 1 || !STATUSES.contains(status)
                || at > System.currentTimeMillis() / 1000 + 5 || !digest.equals(id(input, "payloadHash")))
            throw Failure.forbidden();
        var prior = db.one("enterprise.event", tenant, client, event);
        if (prior != null) {
            expect(digest.equals(prior.text("digest")));
            return Map.of("eventId", event);
        }
        var item = row(tenant, call);
        var consumed = db.one("enterprise.consumed", tenant, call);
        if (!writing(item) || consumed == null || !operation.equals(consumed.text("operation_id")))
            throw Failure.invisible();
        // Leave a gap unacknowledged. The sender retains it for ordered replay, and
        // a receipt request may independently resolve the original operation.
        expect(revision <= Math.max(1, item.number("operation_revision")) + 1);
        if (receipt != null) rememberTicket(item, operation, revision, status, receipt);
        changed(db.update("enterprise.receive", tenant, client, event, digest, call, operation, revision,
                status, at * 1000, System.currentTimeMillis()));
        long previous = item.number("operation_revision");
        if (revision == previous && item.text("operation_status") != null)
            expect(status.equals(item.text("operation_status")));
        if (revision > previous && !"sending".equals(item.text("state"))) {
            if (CLOSED.contains(item.text("state"))) expect(status.equals(item.text("operation_status")));
            else {
                var actor = caller(item, consumed);
                settle(actor, consumed, true);
                outcome(item, verifiedState(item, stateFor(item, status), status), operation, revision, status, null, 0, 0, null,
                        item.number("intent_revision"));
                notifyJob(actor, call);
            }
        }
        return Map.of("eventId", event);
    }
}
