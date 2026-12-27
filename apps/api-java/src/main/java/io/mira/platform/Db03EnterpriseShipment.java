package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;

import java.util.Objects;
import java.util.Set;

import static io.mira.platform.Db03EnterprisePurchase.Buyer;
import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.Fields.id;
import static io.mira.platform.Fields.positive;
import static io.mira.platform.Fields.shape;
import static io.mira.platform.Fields.string;

/** A claimed attempt creates one durable permit. A read can only reconcile an existing operation. */
final class Db03EnterpriseShipment {
    private final Db03EnterprisePurchase purchase;
    private final Db03EnterpriseOrders orders;
    private final Database db;
    private final Db03Access access;
    private final Db03Budget budget;
    private record Plan(String call, String permit, long revision, boolean probe, byte[] payload) {}

    Db03EnterpriseShipment(Db03EnterprisePurchase purchase, Db03Budget budget) {
        this.purchase = purchase;
        this.budget = budget;
        orders = purchase.orders;
        db = purchase.db;
        access = purchase.access;
    }

    private Row evidence(Row item) {
        var proof = found(db.one("enterprise.intentEvidence", item.text("tenant_id"), item.text("call_id"),
                item.text("intent_ref")));
        if (!"confirm".equals(proof.text("decision")) || !proof.text("input_digest").equals(item.text("input_digest"))
                || proof.number("expires_ms") != item.number("intent_expires_ms")) throw Failure.forbidden();
        return proof;
    }

    private Db03Actor signer(Row item, String attempt) {
        var proof = evidence(item);
        String tenant = item.text("tenant_id"), scope = item.text("space_id");
        var session = access.load(tenant, Db03EnterprisePurchase.AUTHORITY, proof.text("confirmation_id"));
        var approver = new Db03Actor(tenant, proof.text("member_id"), scope, string(session, "session"),
                positive(session, "epoch"), false);
        access.require(approver, "enterprise.confirm");
        access.require(approver, "enterprise.write");
        if (proof.number("expires_ms") <= System.currentTimeMillis() || !attempt.equals(id(session, "attemptId"))
                || access.member(approver, scope) != positive(session, "membership")
                || !approver.actor().equals(purchase.owner(approver, item, true).approver()))
            throw Failure.forbidden();
        return approver;
    }

    private Plan prepare(Buyer buyer, Row item, String attempt, boolean probe) {
        var a = buyer.actor();
        var proof = evidence(item);
        if (!probe) signer(item, attempt);
        String call = item.text("call_id"), permit = Database.id(), job = item.text("job_id");
        long now = System.currentTimeMillis(), expires = now + 45000, revision = item.number("revision") + 1;
        var data = purchase.gateway.context(a).put("jobId", job).put("attemptId", attempt)
                .put("tool", Db03EnterprisePurchase.TOOL).put("action", item.text("action")).put("occurrence", 1)
                .put("mode", buyer.staffId() == null ? "user" : "position").put("approver", buyer.approver())
                .put("callId", call).put("step", item.text("step_id")).put("permitId", permit)
                .put("intentRef", proof.text("confirmation_id")).put("intentRevision", proof.number("call_revision"))
                .put("intentExpiresMs", proof.number("expires_ms")).put("expiresMs", expires).put("probe", probe);
        if (buyer.staffId() != null) data.put("staffId", buyer.staffId());
        data.set("args", purchase.arguments(a, item));
        String previous = purchase.previousId(a, item);
        if (previous != null) data.put("previousId", previous);
        if (item.text("operation_id") != null) data.put("operationId", item.text("operation_id"));
        byte[] payload = Json.bytes(data);
        long cost = probe ? 0 : orders.price(a, item);
        changed(db.update("enterprise.send", now, a.tenant(), call, item.number("revision"), item.text("state")));
        changed(db.update("enterprise.permit", a.tenant(), permit, call, revision,
                Db03EnterpriseGateway.digest(payload), access.putContent(a, "enterprise-caller", object().put("session", a.sessionId())),
                "", probe ? 1 : 0, expires, cost, access.putContent(a, "enterprise-delivery", data),
                probe ? permit : attempt, probe ? "purchase.status" : "purchase.execute", now));
        changed(db.update("enterprise.claim", now, a.tenant(), permit, now));
        if (!probe) {
            budget.reserve(a, "enterprise/" + permit, "enterprise." + Db03EnterprisePurchase.TOOL, cost,
                    Db03Budget.Usage.forJob(found(db.one("job.get", a.tenant(), job))));
            budget.sent(a, "enterprise/" + permit);
        }
        return new Plan(call, permit, revision, probe, payload);
    }

    void execute(Db03Actor a, String job, String attempt) {
        var plan = db.transaction(() -> {
            var state = orders.jobs.purchaseState(a, job);
            if (!"running".equals(state.path("state").asText()) || !attempt.equals(id(state, "attemptId")))
                throw conflict();
            var item = orders.owned(a, id(state, "callId"));
            var buyer = purchase.owner(a, item, true);
            if (!job.equals(item.text("job_id")) || !"ready".equals(item.text("state"))) throw conflict();
            purchase.current(buyer, item);
            return prepare(buyer, item, attempt, false);
        });
        deliver(a, plan);
    }

    Object receipt(Db03Actor a, String call) {
        var plan = db.transaction(() -> {
            access.require(a, "enterprise.receipt");
            var item = orders.row(a.tenant(), call);
            var buyer = purchase.owner(a, item, false);
            if ("sending".equals(item.text("state"))) {
                var pending = found(db.one("enterprise.latest", a.tenant(), call));
                if (pending.number("expires_ms") > System.currentTimeMillis()) return null;
                finish(buyer.actor(), item, pending, null, false);
                item = orders.row(a.tenant(), call);
            }
            if (!Set.of("enterprise_pending", "unknown").contains(item.text("state"))
                    || item.text("operation_id") == null) return null;
            var state = purchase.current(buyer, item);
            return prepare(buyer, item, id(state, "attemptId"), true);
        });
        if (plan != null) deliver(a, plan);
        return db.transaction(() -> {
            access.require(a, "enterprise.receipt");
            var item = orders.row(a.tenant(), call);
            return purchase.view(purchase.owner(a, item, false).actor(), item);
        });
    }

    private void deliver(Db03Actor a, Plan plan) {
        ObjectNode reply;
        boolean refused = false;
        try {
            reply = purchase.gateway.post(plan.probe() ? "operations/resolve" : "invocations", plan.payload());
        } catch (Failure unavailable) {
            refused = unavailable.status == 403;
            reply = null; // A timeout is never proof that a business action was not delivered.
        }
        var result = reply;
        boolean denied = refused;
        db.transaction(() -> {
            var item = orders.row(a.tenant(), plan.call());
            if (item.number("revision") != plan.revision()) return null;
            var ticket = found(db.one("enterprise.lookup", a.tenant(), plan.permit(), plan.call()));
            finish(orders.caller(item, ticket), item, ticket, result, denied);
            return null;
        });
    }

    private void finish(Db03Actor a, Row item, Row ticket, JsonNode response, boolean denied) {
        boolean probe = ticket.number("probe") == 1, consumed = ticket.fields().get("consumed_ms") != null;
        String operation = consumed ? ticket.text("operation_id") : item.text("operation_id");
        String state = "unknown", status = "unknown", receipt = null;
        long version = item.number("operation_revision");
        if ((consumed || probe) && response != null && operation != null
                && operation.equals(response.path("operationId").textValue())
                && item.text("step_id").equals(response.path("step").textValue())
                && purchase.arguments(a, item).path("reference").equals(response.path("reference"))
                && response.path("revision").isIntegralNumber() && response.path("revision").canConvertToLong()
                && response.path("revision").longValue() > version
                && Set.of("done", "rejected", "approved", "pending", "not_delivered").contains(response.path("status").asText())) {
            status = response.path("status").asText();
            version = response.path("revision").longValue();
            state = switch (status) {
                case "done" -> "succeeded";
                case "rejected", "not_delivered" -> "failed";
                default -> "enterprise_pending";
            };
            receipt = access.putContent(a, Db03EnterprisePurchase.EVIDENCE, response);
        } else if (!probe && !consumed && denied) {
            state = "failed";
            status = "not_authorized";
        } else if (probe && ("pending".equals(item.text("operation_status")) || "approved".equals(item.text("operation_status")))) {
            state = "enterprise_pending";
            status = item.text("operation_status");
        }
        String call = item.text("call_id");
        changed(db.update("enterprise.delivered", response == null ? "uncertain" : "observed", a.tenant(), ticket.text("outbox_id")));
        orders.settle(a, ticket, consumed);
        orders.outcome(item, state, operation, version, status, null, 0, 0, receipt, evidence(item).number("call_revision"));
        orders.jobs.toolResult(a, item.text("job_id"), call, status.equals("not_delivered") ? status : state, operation);
    }

    private Db03Actor validate(JsonNode in, boolean consume, boolean commit) {
        String tenant = id(in, "tenant"), call = id(in, "callId"), permit = id(in, "permitId");
        var item = orders.row(tenant, call);
        var ticket = found(db.one("enterprise.lookup", tenant, permit, call));
        String operation = id(in, "operationId");
        if (!purchase.gateway.client().equals(id(in, "client")) || !item.text("action").equals(string(in, "action"))
                || !item.text("member_id").equals(id(in, "actor")) || ticket.number("probe") != (consume ? 0 : 1)
                || !ticket.text("request_hash").equals(id(in, "requestHash")) || ticket.number("expires_ms") <= System.currentTimeMillis()
                || !ticket.text("delivery").equals("sending") || !item.text("state").equals("sending")
                || ticket.number("call_revision") != item.number("revision")
                || positive(in, "intentRevision") != evidence(item).number("call_revision")
                || (item.text("operation_id") != null && !operation.equals(item.text("operation_id")))) throw Failure.forbidden();
        var actor = orders.caller(item, ticket);
        var buyer = purchase.owner(actor, item, consume);
        var state = purchase.current(buyer, item);
        if (!consume) return actor;
        if (!"running".equals(state.path("state").asText()) || !ticket.text("request_id").equals(id(state, "attemptId")))
            throw conflict();
        var signer = signer(item, id(state, "attemptId"));
        if (commit) {
            long now = System.currentTimeMillis();
            changed(db.update("enterprise.consume", now, id(in, "dispatchEpoch"), operation, positive(in, "intentRevision"),
                    tenant, permit, call, item.number("revision"), now));
        }
        return signer;
    }

    Object verify(JsonNode in, boolean consume) {
        shape(in, "tenant", "client", "actor", "callId", "permitId", "action", "requestHash", "dispatchEpoch",
                "operationId", "intentRevision");
        var actor = db.transaction(() -> validate(in, consume, false));
        access.refreshPrincipal(actor);
        return db.transaction(() -> {
            if (!Objects.equals(actor, validate(in, consume, true))) throw Failure.forbidden();
            return object().put("callId", id(in, "callId")).put("permitId", id(in, "permitId"))
                    .put("requestHash", id(in, "requestHash")).put("dispatchEpoch", id(in, "dispatchEpoch"))
                    .put("expiresAt", System.currentTimeMillis() + 3000);
        });
    }
}
