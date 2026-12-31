package io.mira.platform.catalogfeedback;

import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.Fields.choice;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.capabilities.Capabilities;
import io.mira.platform.catalogops.CatalogOps;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.matching.Matching;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;

/** A suggestion belongs to one person's current plan. Feedback never edits its sources. */
public final class CatalogFeedback {
    private final CatalogOps ops;
    public static final Map<String, Set<String>> ROUTES = Map.of("creation", Set.of("feedback"));
    private static final String OP = "creation.feedback";
    private final Database db;
    private final Access access;
    private final Matching matching;

    public CatalogFeedback(Database db, Access access, Matching matching, CatalogOps ops) {
        this.ops = ops;
        this.db = db;
        this.access = access;
        this.matching = matching;
    }

    private record Target(String requirement, String kind) {}

    private record Batch(
            String creationId,
            String planId,
            long revision,
            Map<Target, String> targets,
            Map<Target, String> reasons,
            int unmet,
            long cost) {}

    private Batch batch(Actor a, JsonNode input) {
        access.require(a, OP);
        String creation = Fields.id(input, "creationId");
        String planId = Fields.id(input, "planId");
        var plan = matching.current(a, creation, planId);
        long revision = Fields.positive(plan, "revision");
        var targets = new HashMap<Target, String>();
        for (var item : plan.path("selections")) {
            var ref = item.path("ref");
            targets.put(
                    new Target(Fields.id(item, "requirementId"), Fields.id(ref, "kind")),
                    selection(item));
        }
        for (var item : plan.path("gaps")) {
            var kind = Fields.id(item, "expectedKind");
            targets.put(
                    new Target(Fields.id(item, "requirementId"), kind), Secrets.hash("gap", kind));
        }
        var reasons = new java.util.LinkedHashMap<Target, String>();
        for (var row : ops.feedback(a, creation, planId)) {
            var target = new Target(row.requirement_id(), row.kind());
            if (revision != row.revision() || !row.target_hash().equals(targets.get(target)))
                throw conflict();
            reasons.put(target, row.reason());
        }
        return new Batch(
                creation,
                planId,
                revision,
                targets,
                reasons,
                plan.path("gaps").size(),
                Fields.expected(plan, "costE8"));
    }

    private static String selection(JsonNode input) {
        return Secrets.hash(
                "selection", Secrets.digest(input.path("ref")), Fields.id(input, "digest"));
    }

    private static ObjectNode item(Target target, String reason) {
        return object().put("requirementId", target.requirement())
                .put("kind", target.kind())
                .put("reason", reason);
    }

    private static String check(
            Batch batch, JsonNode input, Target target, String digest, String reason) {
        if (Fields.positive(input, "expectedRevision") != batch.revision()) throw conflict();
        if (!digest.equals(batch.targets().get(target))) throw Failure.invisible();
        String prior = batch.reasons().get(target);
        if (prior != null && !reason.equals(prior)) throw conflict();
        return prior;
    }

    private void recheck(Actor a, JsonNode input) {
        db.transaction(
                () -> {
                    access.require(a, OP);
                    return true;
                });
        matching.read(a, Fields.id(input, "creationId"), Fields.id(input, "planId"));
    }

    public Object handle(Actor a, String operation, JsonNode input) {
        if (!OP.equals(operation)) throw Failure.invisible();
        space(a);
        if ("list".equals(choice(input, "action", "record", "list"))) {
            Fields.shape(input, "action", "creationId", "planId");
            recheck(a, input);
            return db.transaction(
                    () -> {
                        var batch = batch(a, input);
                        var response =
                                object().put("planId", batch.planId())
                                        .put("revision", batch.revision())
                                        .put("unmet", batch.unmet())
                                        .put("estimatedE8", batch.cost());
                        var items = response.putArray("items");
                        batch.reasons()
                                .forEach((target, reason) -> items.add(item(target, reason)));
                        return response;
                    });
        }
        var submitted = Access.submitted(input);
        String kind;
        String digest;
        if (input.has("ref")) {
            Fields.shape(
                    submitted,
                    "action",
                    "creationId",
                    "planId",
                    "requirementId",
                    "requestId",
                    "expectedRevision",
                    "reason",
                    "ref",
                    "digest");
            kind = Capabilities.validate(input.path("ref"));
            digest = selection(input);
        } else {
            Fields.shape(
                    submitted,
                    "action",
                    "creationId",
                    "planId",
                    "requirementId",
                    "requestId",
                    "expectedRevision",
                    "reason",
                    "expectedKind");
            kind =
                    choice(
                            input,
                            "expectedKind",
                            "skill",
                            "soul",
                            "agent",
                            "service",
                            "tool",
                            "knowledge");
            digest = Secrets.hash("gap", kind);
        }
        var target = new Target(Fields.id(input, "requirementId"), kind);
        String reason = choice(input, "reason", "scope", "fields", "missed");
        Fields.positive(input, "expectedRevision");
        Fields.id(input, "requestId");
        recheck(a, input);
        return access.resourceCommand(
                a,
                OP,
                OP,
                input,
                receipt -> {
                    if (check(batch(a, input), input, target, digest, reason) == null)
                        throw conflict();
                },
                () -> {
                    var batch = batch(a, input);
                    if (check(batch, input, target, digest, reason) == null)
                        ops.recordFeedback(
                                a,
                                batch.creationId(),
                                batch.planId(),
                                target.requirement(),
                                kind,
                                batch.revision(),
                                digest,
                                reason);
                    return item(target, reason)
                            .put("planId", batch.planId())
                            .put("revision", batch.revision());
                });
    }
}
