package io.mira.platform.onboarding;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.space;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.Map;
import java.util.Set;

/** Reserve a scoped operation locally. Only the independent gateway can attest a publication. */
public final class Onboarding {
    private final Database db;
    private final Access access;
    private final Enterprise enterprise;
    private final OnboardingStore onboardingStore;

    public Onboarding(Database db, Access access, Enterprise enterprise) {
        this.db = db;
        this.access = access;
        this.enterprise = enterprise;
        this.onboardingStore = new OnboardingStore(db);
    }

    public static final Map<String, Set<String>> ROUTES =
            Map.of(
                    "onboarding",
                    Set.of(
                            "importTools",
                            "verifyTools",
                            "publishService",
                            "readResult",
                            "retireService",
                            "reviewOrder"));

    private OnboardingStore.OnboardingRequest scope(Actor a, String request) {
        return new OnboardingStore.OnboardingRequest(
                a.tenant(),
                space(a),
                a.actor(),
                request,
                a.identityEpoch(),
                access.member(a, space(a)));
    }

    private void require(Actor a, String operation, JsonNode input) {
        access.require(a, operation);
        access.require(a, "enterprise.read");
        if ("onboarding.verifyTools".equals(operation) && input.has("imported"))
            access.require(a, "onboarding.importTools");
        if ("onboarding.reviewOrder".equals(operation)
                || ("onboarding.readResult".equals(operation) && input.has("callId"))) {
            access.require(a, "onboarding.reviewOrder");
            if ("onboarding.readResult".equals(operation)) Fields.shape(input, "callId");
            else
                Fields.shape(
                        input, "requestId", "expectedRevision", "decision", "digest", "callId");
            access.require(a, "enterprise.review");
            return;
        }
        if ("onboarding.readResult".equals(operation)) {
            if (input.has("requestId")) {
                Fields.shape(input, "requestId");
                var row = found(onboardingStore.read(scope(a, Fields.id(input, "requestId"))));
                access.require(a, "onboarding." + row.operation());
                if ("reviewOrder".equals(row.operation())) {
                    access.require(a, "enterprise.review");
                    return;
                }
            } else if (input.has("sources")) {
                Fields.shape(input, "sources");
                if (!Fields.bool(input, "sources")) throw Failure.invalid();
            } else {
                if (input.has("serviceId")) {
                    Fields.shape(input, "serviceId", "version");
                    Fields.id(input, "serviceId");
                    Fields.positive(input, "version");
                } else Fields.shape(input);
                return;
            }
        }
        var right = Enterprise.management(access.permissions(a)).get("tools.manage");
        if (right == null) throw Failure.forbidden();
        access.require(a, right);
    }

    public Object handle(Actor a, String operation, JsonNode input) {
        var endpoint = enterprise.requireEndpoint(a.tenant());
        String action = operation.substring("onboarding.".length());
        if (!"readResult".equals(action)) {
            String request = Fields.id(input, "requestId");
            access.command(
                    a,
                    operation,
                    operation,
                    input,
                    () -> require(a, operation, input),
                    () -> {
                        require(a, operation, input);
                        var q = scope(a, request);
                        if (onboardingStore.read(q) != null)
                            throw new Failure(409, "SUBMISSION_CONFLICT");
                        changed(
                                onboardingStore.write(
                                        new OnboardingStore.OnboardingReserve(
                                                a.tenant(),
                                                space(a),
                                                a.actor(),
                                                request,
                                                q.identityEpoch(),
                                                q.membershipEpoch(),
                                                action,
                                                System.currentTimeMillis())));
                        return object().put("requestId", request);
                    });
        }
        ObjectNode request =
                db.transaction(
                        () -> {
                            require(a, operation, input);
                            ObjectNode context =
                                    endpoint.context(a)
                                            .put("op", action)
                                            .put("identityEpoch", a.identityEpoch())
                                            .put("membershipEpoch", access.member(a, space(a)));
                            if ("reviewOrder".equals(action)
                                    || ("readResult".equals(action) && input.has("callId"))) {
                                var row =
                                        found(
                                                enterprise.callForReview(
                                                        a.tenant(), Fields.id(input, "callId")));
                                if (!space(a).equals(row.space_id())
                                        || !endpoint.client().equals(row.installation_ref())
                                        || row.intent_ref() == null
                                        || !"ready".equals(row.state())) throw Failure.invisible();
                                var pending =
                                        found(
                                                onboardingStore.read(
                                                        new OnboardingStore.OnboardingPending(
                                                                a.tenant(),
                                                                space(a),
                                                                row.call_id(),
                                                                row.intent_ref(),
                                                                System.currentTimeMillis())));
                                var order =
                                        access.content(a, "onboarding-order", pending.order_ref());
                                if ("readResult".equals(action))
                                    context.put("op", "readReview").set("input", order);
                                else {
                                    ObjectNode vote = (ObjectNode) input.deepCopy();
                                    vote.remove("callId");
                                    vote.set("order", order);
                                    context.set("input", vote);
                                }
                            } else context.set("input", input);
                            return context;
                        });
        var result = endpoint.post("onboarding", Json.bytes(request));
        return db.transaction(
                () -> {
                    require(a, operation, input);
                    if (access.member(a, space(a)) != request.path("membershipEpoch").longValue())
                        throw Failure.forbidden();
                    return result;
                });
    }
}
