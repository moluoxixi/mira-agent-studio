package io.mira.platform.enterprise;

import static io.mira.platform.enterprise.EnterpriseOrders.INPUT;
import static io.mira.platform.enterprise.EnterpriseOrders.OUTPUT;
import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;

import java.util.Map;
import java.util.Set;

/** The authorized buyer may be a position. A human still confirms every immutable business step. */
final class EnterprisePurchase {
    private final EnterpriseStore enterpriseStore;
    static final String TOOL = "purchase_fulfillment";
    static final String AUTHORITY = "enterprise-confirmation";
    private static final Map<String, String> PREVIOUS_STEP = Map.of("reserve", "purchase", "ship", "reserve");
    private final EnterpriseOrders orders;
    private final Database db;
    private final Access access;
    private final EnterpriseGateway gateway;
    record Buyer(Actor actor, String approver, String staffId) {}

    EnterprisePurchase(Database db, Access access, EnterpriseGateway gateway,
            EnterpriseOrders orders) {
        this.orders = orders;
        this.db = db;
        this.enterpriseStore = new EnterpriseStore(this.db);
        this.access = access;
        this.gateway = gateway;
    }

    String operation(Actor a, JsonNode in) {
        var row =
                enterpriseStore.read(
                        new EnterpriseStore.EnterprisePurchaseOperation(
                                a.tenant(), gateway.client(), a.space(), id(in, "operationId")));
        return row == null ? null : row.call_id();
    }

    private Buyer buyer(Actor a, String job, boolean write) {
        var position = orders.inventory == null ? null : orders.inventory.buyer(a, job, write);
        if (position == null && a.sessionId().startsWith("staff:")) throw Failure.forbidden();
        var buyer = position == null ? new Buyer(a, a.actor(), null)
                : new Buyer(position.actor(), position.approver(), position.staffId());
        access.require(buyer.actor(), write ? "enterprise.write" : "enterprise.receipt");
        if (write) orders.jobs.requireTool(buyer.actor(), job, TOOL);
        else orders.jobs.requireReceipt(buyer.actor(), job, TOOL);
        return buyer;
    }

    Buyer owner(Actor a, Projections.EnterpriseOriginalView item, boolean write) {
        if (!TOOL.equals(item.tool()) || !a.space().equals(item.space_id()))
            throw Failure.forbidden();
        if (orders.inventory == null && !a.actor().equals(item.member_id()))
            throw Failure.forbidden();
        var buyer = buyer(a, item.job_id(), write);
        orders.owned(buyer.actor(), item.call_id());
        return buyer;
    }

    ObjectNode current(Buyer buyer, Projections.EnterpriseOriginalView item) {
        var state = orders.jobs.purchaseState(buyer.actor(), item.job_id());
        if (!item.step_id().equals(state.path("purchaseStep").asText())
                || !item.call_id().equals(state.path("callId").asText())) throw conflict();
        return state;
    }

    private Projections.EnterpriseOriginalView previous(Actor a, String job, String step) {
        var key = PREVIOUS_STEP.get(step);
        if (key == null) {
            if (!"purchase".equals(step)) throw Failure.invalid();
            return null;
        }
        var prior =
                found(
                        enterpriseStore.read(
                                new EnterpriseStore.EnterpriseOriginal(
                                        a.tenant(), gateway.client(), job, key, 1)));
        orders.owned(a, prior.call_id());
        if (!TOOL.equals(prior.tool())
                || !"succeeded".equals(prior.state())
                || !"done".equals(prior.operation_status())
                || prior.operation_id() == null
                || prior.receipt_ref() == null) throw conflict();
        var receipt = access.content(a, OUTPUT, prior.receipt_ref());
        if (!prior.operation_id().equals(id(receipt, "operationId"))
                || !key.equals(id(receipt, "step"))
                || !"done".equals(id(receipt, "status"))) throw conflict();
        return prior;
    }

    String previousId(Actor a, Projections.EnterpriseOriginalView item) {
        var prior = previous(a, item.job_id(), item.step_id());
        if (prior == null) return null;
        if (!prior.input_ref().equals(item.input_ref())) throw conflict();
        return prior.operation_id();
    }

    private static String digest(String step, JsonNode args) {
        return Secrets.hash(TOOL, step, Secrets.digest(args));
    }

    ObjectNode arguments(Actor a, Projections.EnterpriseOriginalView item) {
        var args = access.content(a, INPUT, item.input_ref());
        if (!digest(item.step_id(), args).equals(item.input_digest())) throw conflict();
        return args;
    }

    ObjectNode view(Actor a, Projections.EnterpriseOriginalView item) {
        var result = orders.view(item).put("step", item.step_id());
        result.set("args", arguments(a, item));
        return result;
    }

    private ObjectNode announce(Actor a, String call) {
        return view(a, orders.notifyJob(a, call));
    }

    Object prepare(Actor a, JsonNode in) {
        shape(in, "requestId", "jobId", "step", "ordinal", "tool", "args");
        String job = id(in, "jobId");
        String step = id(in, "step");
        if (!TOOL.equals(id(in, "tool")) || positive(in, "ordinal") != 1) throw Failure.invalid();
        var params = in.path("args");
        if ("purchase".equals(step)) {
            shape(params, "reference", "sku", "quantity", "destination");
            id(params, "reference");
            id(params, "destination");
            if (!id(params, "sku").matches("[A-Z0-9][A-Z0-9_-]{1,31}") || positive(params, "quantity") > 20)
                throw Failure.invalid();
        } else shape(params);
        return access.command(
                a,
                "enterprise.prepare",
                "enterprise.write",
                in,
                () -> {
                    buyer(a, job, false);
                },
                () -> {
                    var buyer = buyer(a, job, true);
                    var who = buyer.actor();
                    var state = orders.jobs.purchaseState(who, job);
                    if (!step.equals(state.path("purchaseStep").asText())) throw conflict();
                    var prior = previous(who, job, step);
                    var args = prior == null ? params : arguments(who, prior);
                    var original =
                            enterpriseStore.read(
                                    new EnterpriseStore.EnterpriseOriginal(
                                            a.tenant(), gateway.client(), job, step, 1));
                    String digest = digest(step, args);
                    if (original != null) {
                        orders.owned(who, original.call_id());
                        if (!digest.equals(original.input_digest()))
                            throw new Failure(409, "SUBMISSION_CONFLICT");
                        return view(who, original);
                    }
                    if (!"waiting".equals(state.path("state").asText()) || state.has("callId"))
                        throw conflict();
                    String call = Database.id();
                    changed(
                            enterpriseStore.write(
                                    new EnterpriseStore.EnterprisePrepare(
                                            a.tenant(),
                                            call,
                                            gateway.client(),
                                            a.space(),
                                            who.actor(),
                                            who.identityEpoch(),
                                            access.member(who, who.space()),
                                            job,
                                            step,
                                            1,
                                            TOOL,
                                            "procurement." + step,
                                            digest,
                                            prior == null
                                                    ? access.putContent(who, INPUT, args)
                                                    : prior.input_ref(),
                                            "confirmation",
                                            System.currentTimeMillis())));
                    return announce(who, call);
                });
    }

    Object confirm(Actor a, JsonNode in) {
        shape(in, "requestId", "id", "expectedRevision", "decision");
        String call = id(in, "id");
        String decision = id(in, "decision");
        if (!Set.of("confirm", "reject").contains(decision)) throw Failure.invalid();
        return access.command(
                a,
                "enterprise.confirm",
                "enterprise.confirm",
                in,
                () -> {
                    owner(a, orders.row(a.tenant(), call), false);
                },
                () -> {
                    access.require(a, "enterprise.write");
                    var item = orders.row(a.tenant(), call);
                    var buyer = owner(a, item, true);
                    if (!a.actor().equals(buyer.approver())) throw Failure.forbidden();
                    long revision = positive(in, "expectedRevision");
                    if (revision != item.revision() || !"confirmation".equals(item.state()))
                        throw conflict();
                    var state = current(buyer, item);
                    if (!Set.of("waiting", "confirm").contains(state.path("state").asText()))
                        throw conflict();
                    arguments(buyer.actor(), item);
                    previousId(buyer.actor(), item);
                    String intent =
                            access.putContent(
                                    a,
                                    AUTHORITY,
                                    object().put("session", a.sessionId())
                                            .put("epoch", a.identityEpoch())
                                            .put("membership", access.member(a, a.space()))
                                            .put("attemptId", id(state, "attemptId")));
                    orders.recordIntent(a, item, decision, intent);
                    return announce(buyer.actor(), call);
                });
    }

    void retry(Actor a, String job, String call) {
        var item = orders.owned(a, call);
        var buyer = owner(a, item, true);
        if (!job.equals(item.job_id())
                || !"waiting".equals(current(buyer, item).path("state").asText())
                || item.receipt_ref() == null) throw conflict();
        var evidence = access.content(a, OUTPUT, item.receipt_ref());
        if (!"not_delivered".equals(id(evidence, "status"))
                || !item.operation_id().equals(id(evidence, "operationId"))
                || item.operation_revision() != positive(evidence, "revision")
                || !item.step_id().equals(id(evidence, "step"))) throw conflict();
        previousId(a, item);
        changed(
                enterpriseStore.write(
                        new EnterpriseStore.EnterpriseRetry(
                                System.currentTimeMillis(), a.tenant(), call, item.revision())));
        announce(a, call);
    }

    String summary(Actor a, Projections.EnterpriseOriginalView item) {
        owner(a, item, false);
        var args = arguments(a, item);
        if (!"ship".equals(item.step_id())
                || !"done".equals(item.operation_status())
                || previousId(a, item) == null) throw conflict();
        var receipt = access.content(a, OUTPUT, item.receipt_ref());
        if (!item.operation_id().equals(id(receipt, "operationId"))
                || !"done".equals(id(receipt, "status"))) throw conflict();
        return "采购单 "
                + id(args, "reference")
                + " 已完成采购、预留和发货。商品 "
                + id(args, "sku")
                + "，数量 "
                + positive(args, "quantity")
                + "，收货点 "
                + id(args, "destination")
                + "。发货业务号 "
                + item.operation_id()
                + "。";
    }
}
