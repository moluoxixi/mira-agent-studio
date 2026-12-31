package io.mira.platform.enterprise;

import static io.mira.platform.enterprise.EnterpriseOrders.DELIVERY_ENVELOPE;
import static io.mira.platform.enterprise.EnterpriseOrders.OUTPUT;
import static io.mira.platform.enterprise.EnterpriseOrders.SESSION;
import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;
import static io.mira.platform.protocol.Fields.string;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.Database;
import io.mira.platform.enterprise.EnterpriseOrders.Plan;
import io.mira.platform.enterprise.EnterprisePurchase.Buyer;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.Objects;
import java.util.Set;

/** A claimed attempt creates one durable permit. A read can only reconcile an existing operation. */
final class EnterpriseShipment {
    private final EnterpriseStore enterpriseStore;
    private final EnterprisePurchase purchase;
    private final EnterpriseOrders orders;
    private final Database db;
    private final Access access;
    private final Budget budget;
    private final EnterpriseGateway gateway;

    EnterpriseShipment(Database db, Access access, Budget budget,
            EnterpriseGateway gateway, EnterpriseOrders orders, EnterprisePurchase purchase) {
        this.db = db;
        this.enterpriseStore = new EnterpriseStore(this.db);
        this.access = access;
        this.budget = budget;
        this.gateway = gateway;
        this.orders = orders;
        this.purchase = purchase;
    }

    private EnterpriseStore.EnterpriseIntentEvidenceView evidence(
            Projections.EnterpriseOriginalView item) {
        var proof =
                found(
                        enterpriseStore.read(
                                new EnterpriseStore.EnterpriseIntentEvidence(
                                        item.tenant_id(), item.call_id(), item.intent_ref())));
        if (!"confirm".equals(proof.decision())
                || !proof.input_digest().equals(item.input_digest())
                || proof.expires_ms() != item.intent_expires_ms()) throw Failure.forbidden();
        return proof;
    }

    private Actor signer(Projections.EnterpriseOriginalView item, String attempt) {
        var proof = evidence(item);
        String tenant = item.tenant_id();
        String scope = item.space_id();
        var session =
                access.load(tenant, EnterprisePurchase.AUTHORITY, proof.confirmation_id());
        var approver =
                new Actor(
                        tenant,
                        proof.member_id(),
                        scope,
                        string(session, "session"),
                        positive(session, "epoch"),
                        false);
        access.require(approver, "enterprise.confirm");
        access.require(approver, "enterprise.write");
        if (proof.expires_ms() <= System.currentTimeMillis()
                || !attempt.equals(id(session, "attemptId"))
                || access.member(approver, scope) != positive(session, "membership")
                || !approver.actor().equals(purchase.owner(approver, item, true).approver()))
            throw Failure.forbidden();
        return approver;
    }

    private Plan prepare(
            Buyer buyer, Projections.EnterpriseOriginalView item, String attempt, boolean probe) {
        var a = buyer.actor();
        var proof = evidence(item);
        if (!probe) signer(item, attempt);
        String call = item.call_id();
        String permit = Database.id();
        String job = item.job_id();
        long now = System.currentTimeMillis();
        long expires = now + 45000;
        long revision = item.revision() + 1;
        var data =
                gateway.context(a)
                        .put("jobId", job)
                        .put("attemptId", attempt)
                        .put("tool", EnterprisePurchase.TOOL)
                        .put("action", item.action())
                        .put("occurrence", 1)
                        .put("mode", buyer.staffId() == null ? "user" : "position")
                        .put("approver", buyer.approver())
                        .put("callId", call)
                        .put("step", item.step_id())
                        .put("permitId", permit)
                        .put("intentRef", proof.confirmation_id())
                        .put("intentRevision", proof.call_revision())
                        .put("intentExpiresMs", proof.expires_ms())
                        .put("expiresMs", expires)
                        .put("probe", probe);
        if (buyer.staffId() != null) data.put("staffId", buyer.staffId());
        data.set("args", purchase.arguments(a, item));
        String previous = purchase.previousId(a, item);
        if (previous != null) data.put("previousId", previous);
        if (item.operation_id() != null) data.put("operationId", item.operation_id());
        byte[] payload = Json.bytes(data);
        long cost = probe ? 0 : orders.price(a, item);
        changed(
                enterpriseStore.write(
                        new EnterpriseStore.EnterpriseSend(
                                now, a.tenant(), call, item.revision(), item.state())));
        changed(
                enterpriseStore.write(
                        new EnterpriseStore.EnterprisePermit(
                                a.tenant(),
                                permit,
                                call,
                                revision,
                                EnterpriseGateway.digest(payload),
                                access.putContent(
                                        a, SESSION, object().put("session", a.sessionId())),
                                "",
                                probe ? 1 : 0,
                                expires,
                                cost,
                                access.putContent(a, DELIVERY_ENVELOPE, data),
                                probe ? permit : attempt,
                                probe ? "purchase.status" : "purchase.execute",
                                now)));
        changed(
                enterpriseStore.write(
                        new EnterpriseStore.EnterpriseClaim(now, a.tenant(), permit, now)));
        if (!probe) {
            budget.reserve(
                    a,
                    "enterprise/" + permit,
                    "enterprise." + EnterprisePurchase.TOOL,
                    cost,
                    orders.usage(a, job));
            budget.sent(a, "enterprise/" + permit);
        }
        return new Plan(call, permit, revision, probe, payload);
    }

    void execute(Actor a, String job, String attempt) {
        access.refreshPrincipal(a);
        var plan =
                db.transaction(
                        () -> {
                            var state = orders.jobs.purchaseState(a, job);
                            if (!"running".equals(state.path("state").asText())
                                    || !attempt.equals(id(state, "attemptId"))) throw conflict();
                            var item = orders.owned(a, id(state, "callId"));
                            var buyer = purchase.owner(a, item, true);
                            if (!job.equals(item.job_id()) || !"ready".equals(item.state()))
                                throw conflict();
                            purchase.current(buyer, item);
                            return prepare(buyer, item, attempt, false);
                        });
        deliver(a, plan);
    }

    Object receipt(Actor a, String call) {
        var plan =
                db.transaction(
                        () -> {
                            access.require(a, "enterprise.receipt");
                            var item = orders.row(a.tenant(), call);
                            var buyer = purchase.owner(a, item, false);
                            if ("sending".equals(item.state())) {
                                var pending =
                                        found(
                                                enterpriseStore.read(
                                                        new EnterpriseStore.EnterpriseLatest(
                                                                a.tenant(), call)));
                                if (pending.expires_ms() > System.currentTimeMillis()) return null;
                                finish(buyer.actor(), item, pending, null, false);
                                item = orders.row(a.tenant(), call);
                            }
                            if (!Set.of("enterprise_pending", "unknown").contains(item.state())
                                    || item.operation_id() == null) return null;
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

    private void deliver(Actor a, Plan plan) {
        ObjectNode reply;
        boolean refused = false;
        try {
            reply = gateway.post(plan.probe() ? "operations/resolve" : "invocations", plan.payload());
        } catch (Failure unavailable) {
            refused = unavailable.status == 403;
            reply = null; // A timeout is never proof that a business action was not delivered.
        }
        var result = reply;
        boolean denied = refused;
        db.transaction(
                () -> {
                    var item = orders.row(a.tenant(), plan.call());
                    if (item.revision() != plan.revision()) return null;
                    var ticket =
                            found(
                                    enterpriseStore.read(
                                            new EnterpriseStore.EnterpriseLookup(
                                                    a.tenant(), plan.permit(), plan.call())));
                    finish(orders.caller(item, ticket), item, ticket, result, denied);
                    return null;
                });
    }

    private void finish(
            Actor a,
            Projections.EnterpriseOriginalView item,
            Projections.EnterpriseOriginalEnvelopeView ticket,
            JsonNode response,
            boolean denied) {
        boolean probe = ticket.probe() == 1;
        boolean consumed = ticket.consumed_ms() != null;
        String operation = consumed ? ticket.operation_id() : item.operation_id();
        String state = "unknown";
        String status = "unknown";
        String receipt = null;
        long version = item.operation_revision();
        if ((consumed || probe)
                && response != null
                && operation != null
                && operation.equals(response.path("operationId").textValue())
                && item.step_id().equals(response.path("step").textValue())
                && purchase.arguments(a, item).path("reference").equals(response.path("reference"))
                && Fields.isSafeInteger(response.path("revision"))
                && response.path("revision").longValue() > version
                && Set.of("done", "rejected", "approved", "pending", "not_delivered")
                        .contains(response.path("status").asText())) {
            status = response.path("status").asText();
            version = response.path("revision").longValue();
            state = switch (status) {
                case "done" -> "succeeded";
                case "rejected", "not_delivered" -> "failed";
                default -> "enterprise_pending";
            };
            receipt = access.putContent(a, OUTPUT, response);
        } else if (!probe && !consumed && denied) {
            state = "failed";
            status = "not_authorized";
        } else if (probe
                && ("pending".equals(item.operation_status())
                        || "approved".equals(item.operation_status()))) {
            state = "enterprise_pending";
            status = item.operation_status();
        }
        String call = item.call_id();
        changed(
                enterpriseStore.write(
                        new EnterpriseStore.EnterpriseDelivered(
                                response == null ? "uncertain" : "observed",
                                a.tenant(),
                                ticket.outbox_id())));
        orders.settle(a, ticket, consumed);
        orders.outcome(
                item,
                state,
                operation,
                version,
                status,
                null,
                0,
                0,
                receipt,
                evidence(item).call_revision());
        orders.jobs.toolResult(
                a, item.job_id(), call, "not_delivered".equals(status) ? status : state, operation);
    }

    private Actor validate(JsonNode in, boolean consume, boolean commit) {
        String tenant = id(in, "tenant");
        String call = id(in, "callId");
        String permit = id(in, "permitId");
        var item = orders.row(tenant, call);
        var ticket =
                found(
                        enterpriseStore.read(
                                new EnterpriseStore.EnterpriseLookup(tenant, permit, call)));
        String operation = id(in, "operationId");
        if (!gateway.client().equals(id(in, "client"))
                || !item.action().equals(string(in, "action"))
                || !item.member_id().equals(id(in, "actor"))
                || ticket.probe() != (consume ? 0 : 1)
                || !ticket.request_hash().equals(id(in, "requestHash"))
                || ticket.expires_ms() <= System.currentTimeMillis()
                || !"sending".equals(ticket.delivery())
                || !"sending".equals(item.state())
                || ticket.call_revision() != item.revision()
                || positive(in, "intentRevision") != evidence(item).call_revision()
                || (item.operation_id() != null && !operation.equals(item.operation_id())))
            throw Failure.forbidden();
        var actor = orders.caller(item, ticket);
        var buyer = purchase.owner(actor, item, consume);
        var state = purchase.current(buyer, item);
        if (!consume) return actor;
        if (!"running".equals(state.path("state").asText())
                || !ticket.request_id().equals(id(state, "attemptId"))) throw conflict();
        var signer = signer(item, id(state, "attemptId"));
        if (commit) {
            long now = System.currentTimeMillis();
            changed(
                    enterpriseStore.write(
                            new EnterpriseStore.EnterpriseConsume(
                                    now,
                                    id(in, "dispatchEpoch"),
                                    operation,
                                    positive(in, "intentRevision"),
                                    tenant,
                                    permit,
                                    call,
                                    item.revision(),
                                    now)));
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
