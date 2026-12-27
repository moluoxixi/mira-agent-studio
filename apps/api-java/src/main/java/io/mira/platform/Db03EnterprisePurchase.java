package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;

import java.util.Map;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.Fields.id;
import static io.mira.platform.Fields.positive;
import static io.mira.platform.Fields.shape;

/** The authorized buyer may be a position. A human still confirms every immutable business step. */
final class Db03EnterprisePurchase {
    static final String TOOL = "purchase_fulfillment";
    static final String ARGUMENTS = "enterprise-arguments";
    static final String EVIDENCE = "enterprise-outcome";
    static final String AUTHORITY = "enterprise-confirmation";
    private static final Map<String, String> PREVIOUS = Map.of("reserve", "purchase", "ship", "reserve");
    final Db03EnterpriseOrders orders;
    final Database db;
    final Db03Access access;
    final Db03EnterpriseGateway gateway;
    final Db03EnterpriseShipment dispatch;
    record Buyer(Db03Actor actor, String approver, String staffId) {}

    Db03EnterprisePurchase(Db03EnterpriseOrders orders, Database db, Db03Access access, Db03Budget budget,
            Db03EnterpriseGateway gateway) {
        this.orders = orders;
        this.db = db;
        this.access = access;
        this.gateway = gateway;
        dispatch = new Db03EnterpriseShipment(this, budget);
    }

    private String operation(Db03Actor a, JsonNode in) {
        var row = db.one("enterprise.purchaseOperation", a.tenant(), gateway.client(), a.space(), id(in, "operationId"));
        return row == null ? null : row.text("call_id");
    }

    boolean handles(Db03Actor a, JsonNode in) {
        if (in.has("id")) return db.transaction(() -> TOOL.equals(orders.row(a.tenant(), id(in, "id")).text("tool")));
        if (in.has("operationId")) return db.transaction(() -> operation(a, in) != null);
        return TOOL.equals(in.path("tool").textValue());
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        return switch (op) {
            case "enterprise.prepare" -> prepare(a, in);
            case "enterprise.confirm" -> confirm(a, in);
            case "enterprise.receipt" -> {
                shape(in, in.has("id") ? "id" : "operationId");
                String call = in.has("id") ? id(in, "id") : db.transaction(() -> operation(a, in));
                yield dispatch.receipt(a, call);
            }
            default -> throw Failure.forbidden(); // Only a claimed execution may dispatch.
        };
    }

    Buyer buyer(Db03Actor a, String job, boolean write) {
        var position = orders.inventory == null ? null : orders.inventory.buyer(a, job, write);
        if (position == null && a.sessionId().startsWith("staff:")) throw Failure.forbidden();
        var buyer = position == null ? new Buyer(a, a.actor(), null)
                : new Buyer(position.actor(), position.approver(), position.staffId());
        access.require(buyer.actor(), write ? "enterprise.write" : "enterprise.receipt");
        if (write) orders.jobs.requireTool(buyer.actor(), job, TOOL);
        else orders.jobs.requireReceipt(buyer.actor(), job, TOOL);
        return buyer;
    }

    Buyer owner(Db03Actor a, Row item, boolean write) {
        if (!TOOL.equals(item.text("tool")) || !a.space().equals(item.text("space_id"))) throw Failure.forbidden();
        if (orders.inventory == null && !a.actor().equals(item.text("member_id"))) throw Failure.forbidden();
        var buyer = buyer(a, item.text("job_id"), write);
        orders.owned(buyer.actor(), item.text("call_id"));
        return buyer;
    }

    ObjectNode current(Buyer buyer, Row item) {
        var state = orders.jobs.purchaseState(buyer.actor(), item.text("job_id"));
        if (!item.text("step_id").equals(state.path("purchaseStep").asText())
                || !item.text("call_id").equals(state.path("callId").asText())) throw conflict();
        return state;
    }

    private Row previous(Db03Actor a, String job, String step) {
        var key = PREVIOUS.get(step);
        if (key == null) {
            if (!step.equals("purchase")) throw Failure.invalid();
            return null;
        }
        var prior = found(db.one("enterprise.original", a.tenant(), gateway.client(), job, key, 1));
        orders.owned(a, prior.text("call_id"));
        if (!TOOL.equals(prior.text("tool")) || !"succeeded".equals(prior.text("state"))
                || !"done".equals(prior.text("operation_status")) || prior.text("operation_id") == null
                || prior.text("receipt_ref") == null) throw conflict();
        var receipt = access.content(a, EVIDENCE, prior.text("receipt_ref"));
        if (!prior.text("operation_id").equals(id(receipt, "operationId")) || !key.equals(id(receipt, "step"))
                || !"done".equals(id(receipt, "status"))) throw conflict();
        return prior;
    }

    String previousId(Db03Actor a, Row item) {
        var prior = previous(a, item.text("job_id"), item.text("step_id"));
        if (prior == null) return null;
        if (!prior.text("input_ref").equals(item.text("input_ref"))) throw conflict();
        return prior.text("operation_id");
    }

    private static String digest(String step, JsonNode args) {
        return Secrets.hash(TOOL, step, Db03Access.digest(args));
    }

    ObjectNode arguments(Db03Actor a, Row item) {
        var args = access.content(a, ARGUMENTS, item.text("input_ref"));
        if (!digest(item.text("step_id"), args).equals(item.text("input_digest"))) throw conflict();
        return args;
    }

    ObjectNode view(Db03Actor a, Row item) {
        var result = orders.view(item).put("step", item.text("step_id"));
        result.set("args", arguments(a, item));
        return result;
    }

    private ObjectNode announce(Db03Actor a, String call) {
        var item = orders.row(a.tenant(), call);
        orders.jobs.toolResult(a, item.text("job_id"), call, item.text("state"), item.text("operation_id"));
        return view(a, item);
    }

    private Object prepare(Db03Actor a, JsonNode in) {
        shape(in, "requestId", "jobId", "step", "ordinal", "tool", "args");
        String job = id(in, "jobId"), step = id(in, "step");
        if (!TOOL.equals(id(in, "tool")) || positive(in, "ordinal") != 1) throw Failure.invalid();
        var params = in.path("args");
        if ("purchase".equals(step)) {
            shape(params, "reference", "sku", "quantity", "destination");
            id(params, "reference");
            id(params, "destination");
            if (!id(params, "sku").matches("[A-Z0-9][A-Z0-9_-]{1,31}") || positive(params, "quantity") > 20)
                throw Failure.invalid();
        } else shape(params);
        return access.command(a, "enterprise.prepare", "enterprise.write", in, () -> {
            buyer(a, job, false);
        }, () -> {
            var buyer = buyer(a, job, true);
            var who = buyer.actor();
            var state = orders.jobs.purchaseState(who, job);
            if (!step.equals(state.path("purchaseStep").asText())) throw conflict();
            var prior = previous(who, job, step);
            var args = prior == null ? params : arguments(who, prior);
            var original = db.one("enterprise.original", a.tenant(), gateway.client(), job, step, 1);
            String digest = digest(step, args);
            if (original != null) {
                orders.owned(who, original.text("call_id"));
                if (!digest.equals(original.text("input_digest"))) throw new Failure(409, "SUBMISSION_CONFLICT");
                return view(who, original);
            }
            if (!"waiting".equals(state.path("state").asText()) || state.has("callId")) throw conflict();
            String call = Database.id();
            changed(db.update("enterprise.prepare", a.tenant(), call, gateway.client(), a.space(), who.actor(),
                    who.identityEpoch(), access.member(who, who.space()), job, step, 1, TOOL, "procurement." + step,
                    digest, prior == null ? access.putContent(who, ARGUMENTS, args) : prior.text("input_ref"),
                    "confirmation", System.currentTimeMillis()));
            return announce(who, call);
        });
    }

    private Object confirm(Db03Actor a, JsonNode in) {
        shape(in, "requestId", "id", "expectedRevision", "decision");
        String call = id(in, "id"), decision = id(in, "decision");
        if (!Set.of("confirm", "reject").contains(decision)) throw Failure.invalid();
        return access.command(a, "enterprise.confirm", "enterprise.confirm", in, () -> {
            owner(a, orders.row(a.tenant(), call), false);
        }, () -> {
            access.require(a, "enterprise.write");
            var item = orders.row(a.tenant(), call);
            var buyer = owner(a, item, true);
            if (!a.actor().equals(buyer.approver())) throw Failure.forbidden();
            long revision = positive(in, "expectedRevision");
            if (revision != item.number("revision") || !"confirmation".equals(item.text("state"))) throw conflict();
            var state = current(buyer, item);
            if (!Set.of("waiting", "confirm").contains(state.path("state").asText())) throw conflict();
            arguments(buyer.actor(), item);
            previousId(buyer.actor(), item);
            long now = System.currentTimeMillis(), expires = now + 300000;
            String intent = access.putContent(a, AUTHORITY, object().put("session", a.sessionId())
                    .put("epoch", a.identityEpoch()).put("membership", access.member(a, a.space()))
                    .put("attemptId", id(state, "attemptId")));
            changed(db.update("enterprise.intent", a.tenant(), call, revision, intent, a.actor(),
                    item.text("input_digest"), decision, now, expires));
            changed(db.update("enterprise.confirm", "confirm".equals(decision) ? "ready" : "cancelled",
                    intent, expires, now, a.tenant(), call, revision));
            return announce(buyer.actor(), call);
        });
    }

    void retry(Db03Actor a, String job, String call) {
        var item = orders.owned(a, call);
        var buyer = owner(a, item, true);
        if (!job.equals(item.text("job_id")) || !"waiting".equals(current(buyer, item).path("state").asText())
                || item.text("receipt_ref") == null) throw conflict();
        var evidence = access.content(a, EVIDENCE, item.text("receipt_ref"));
        if (!"not_delivered".equals(id(evidence, "status")) || !item.text("operation_id").equals(id(evidence, "operationId"))
                || item.number("operation_revision") != positive(evidence, "revision")
                || !item.text("step_id").equals(id(evidence, "step"))) throw conflict();
        previousId(a, item);
        changed(db.update("enterprise.retry", System.currentTimeMillis(), a.tenant(), call, item.number("revision")));
        announce(a, call);
    }

    void execute(Db03Actor a, String job, String attempt) {
        access.refreshPrincipal(a);
        dispatch.execute(a, job, attempt);
    }

    String summary(Db03Actor a, Row item) {
        owner(a, item, false);
        var args = arguments(a, item);
        if (!"ship".equals(item.text("step_id")) || !"done".equals(item.text("operation_status"))
                || previousId(a, item) == null) throw conflict();
        var receipt = access.content(a, EVIDENCE, item.text("receipt_ref"));
        if (!item.text("operation_id").equals(id(receipt, "operationId")) || !"done".equals(id(receipt, "status")))
            throw conflict();
        return "采购单 " + id(args, "reference") + " 已完成采购、预留和发货。商品 " + id(args, "sku")
                + "，数量 " + positive(args, "quantity") + "，收货点 " + id(args, "destination")
                + "。发货业务号 " + item.text("operation_id") + "。";
    }
}
