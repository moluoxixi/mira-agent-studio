package io.mira.platform;

import static io.mira.platform.AuthorizationStore.*;
import static io.mira.platform.Fields.*;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.Headers;

import java.security.MessageDigest;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;

/** A scheduler can select an occurrence, never a person, SKU or tool. */
final class AssignedInventory {
    private final EnterpriseIdentity identity;
    private final AuthorizationStore db;
    private final BusinessTasks tasks;

    AssignedInventory(EnterpriseIdentity identity, BusinessTasks tasks) {
        this.identity = identity;
        db = identity.store;
        this.tasks = tasks;
    }

    Object handle(String path, Headers headers, ObjectNode body) {
        var scheduler = db.config.path("scheduler");
        allow(
                scheduler.isObject()
                        && !headers.containsKey("Origin")
                        && !headers.containsKey("X-Mira-User")
                        && headers.getOrDefault("Cookie", List.of()).stream()
                                .allMatch(String::isEmpty));
        boolean start = path.equals("/api/assigned-inventory");
        String expected =
                start
                        ? basic(id(scheduler, "id"), id(scheduler, "key"))
                        : basic(db.client, id(db.config, "callbackKey"));
        if (headers.getOrDefault("Authorization", List.of()).size() != 1
                || !MessageDigest.isEqual(
                        expected.getBytes(UTF_8),
                        headers.getFirst("Authorization").getBytes(UTF_8)))
            throw new Failure(401, "UNAUTHENTICATED");
        return start ? run(body) : permit(body, path.endsWith("/consume"));
    }

    private ObjectNode resolve(String assignment) {
        allow(
                db.config
                        .path("scheduler")
                        .path("assignments")
                        .valueStream()
                        .anyMatch(v -> assignment.equals(v.asText())));
        var g =
                identity.remote(
                        db.issuer + "/iam/v1/assignments/resolve",
                        basic(db.client, id(db.config, "secret")),
                        text(
                                Map.of(
                                        "assignment",
                                        assignment,
                                        "tenant",
                                        db.tenant,
                                        "team",
                                        db.team)),
                        false);
        if (string(g, "state").equals("awaiting_authorization")) {
            shape(g, "state");
            return null;
        }
        shape(
                g,
                "state",
                "assignment",
                "actor",
                "position",
                "mode",
                "tenant",
                "team",
                "issuer",
                "client",
                "basis",
                "issuedAt",
                "expiresAt",
                "sku");
        String actor = id(g, "actor"), position = id(g, "position");
        long issued = positive(g, "issuedAt"), expires = positive(g, "expiresAt");
        allow(
                string(g, "state").equals("authorized")
                        && id(g, "assignment").equals(assignment)
                        && id(g, "tenant").equals(db.tenant)
                        && id(g, "team").equals(db.team)
                        && id(g, "client").equals(db.client)
                        && string(g, "issuer").equals(db.issuer)
                        && string(g, "mode")
                                .equals(actor.equals(position) ? "position" : "delegated")
                        && id(g, "basis").length() == 43
                        && id(g, "sku").matches("[A-Z0-9][A-Z0-9_-]{1,31}")
                        && issued <= now() + 1
                        && expires > now()
                        && expires > issued
                        && expires - issued <= 5);
        for (String member : List.of(actor, position).stream().distinct().toList())
            allow(
                    db.config
                                    .path("subjects")
                                    .valueStream()
                                    .anyMatch(
                                            s ->
                                                    member.equals(id(s, "actor"))
                                                            && member.equals(id(s, "sub")))
                            && identity.membership(member).read());
        return g;
    }

    private ObjectNode recheck(ObjectNode prior) {
        var g = resolve(id(prior, "assignment"));
        allow(g != null);
        for (String k : List.of("basis", "actor", "position", "sku"))
            allow(id(g, k).equals(id(prior, k)));
        return g;
    }

    private Object permit(ObjectNode r, boolean consume) {
        shape(
                r,
                "tenant",
                "client",
                "actor",
                "callId",
                "permitId",
                "requestHash",
                "dispatchEpoch",
                "action",
                "operationId",
                "interactionId",
                "intentRevision");
        require(
                string(r, "action").equals("stock.read")
                        && string(r, "operationId").isEmpty()
                        && string(r, "interactionId").isEmpty()
                        && r.path("intentRevision").isNumber()
                        && r.path("intentRevision").doubleValue() == 0);
        allow(id(r, "client").equals(db.client) && id(r, "tenant").equals(db.tenant));
        String call = id(r, "callId"),
                permit = id(r, "permitId"),
                requestHash = id(r, "requestHash"),
                epoch = id(r, "dispatchEpoch");
        Supplier<ObjectNode> current =
                () ->
                        db.row(
                                "SELECT * FROM assigned_read WHERE tenant=? AND team=? AND client=?"
                                    + " AND revision=? AND actor=? AND call_id=? AND permit_id=?"
                                    + " AND request_hash=? AND expires>? AND state='sending'",
                                db.tenant,
                                db.team,
                                db.client,
                                db.revision,
                                id(r, "actor"),
                                call,
                                permit,
                                requestHash,
                                now());
        var row = current.get();
        allow(row != null);
        var g = recheck(row);
        return db.transaction(
                () -> {
                    allow(current.get() != null);
                    if (consume)
                        claim(
                                db.run(
                                                "UPDATE OR IGNORE assigned_read SET epoch=? WHERE"
                                                    + " call_id=? AND epoch IS NULL",
                                                epoch,
                                                call)
                                        == 1);
                    return Map.of(
                            "callId",
                            call,
                            "permitId",
                            permit,
                            "requestHash",
                            requestHash,
                            "dispatchEpoch",
                            epoch,
                            "expiresAt",
                            Math.min(
                                    System.currentTimeMillis() + 3000,
                                    Math.min(positive(g, "expiresAt"), positive(row, "expires"))
                                            * 1000));
                });
    }

    private Object run(ObjectNode body) {
        shape(body, "assignment", "occurrence");
        String assignment = id(body, "assignment");
        long occurrence = positive(body, "occurrence");
        var g = resolve(assignment);
        if (g == null) return Map.of("state", "awaiting_authorization");
        String call = random(),
                permit = random(),
                actor = id(g, "actor"),
                position = id(g, "position"),
                sku = id(g, "sku"),
                basis = id(g, "basis");
        long expires = now() + 30;
        var params =
                object(
                                Map.of(
                                        "tenant", db.tenant, "team", db.team, "actor", actor,
                                        "session", basis))
                        .put("mode", id(g, "mode"))
                        .put("action", "stock.read")
                        .put("chain", assignment)
                        .put("execution", assignment)
                        .put("attempt", 1)
                        .put("step", position)
                        .put("occurrence", occurrence)
                        .put("callId", call)
                        .put("permitId", permit)
                        .put("expiresAt", expires)
                        .put("intentRevision", 0)
                        .put("intentRef", call)
                        .put("intentExpires", expires);
        params.set("args", object(Map.of("sku", sku)));
        String payload = text(params);
        claim(
                db.run(
                                "INSERT OR IGNORE INTO assigned_read"
                                    + " (tenant,team,client,revision,assignment,occurrence,actor,position,sku,basis,call_id,permit_id,request_hash,expires)"
                                    + " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                                db.tenant,
                                db.team,
                                db.client,
                                db.revision,
                                assignment,
                                occurrence,
                                actor,
                                position,
                                sku,
                                basis,
                                call,
                                permit,
                                hash(payload),
                                expires)
                        == 1);
        try {
            var result = tasks.gateway("invocations", payload);
            recheck(g);
            allow(
                    sku.equals(id(result, "sku"))
                            && result.path("available").isIntegralNumber()
                            && db.run(
                                            "UPDATE assigned_read SET state='finished' WHERE"
                                                + " call_id=? AND epoch IS NOT NULL AND"
                                                + " state='sending' AND expires>?",
                                            call,
                                            now())
                                    == 1);
            return Map.of(
                    "state",
                    "finished",
                    "result",
                    Map.of("sku", sku, "available", result.get("available")));
        } catch (RuntimeException e) {
            db.run(
                    "UPDATE assigned_read SET state='failed' WHERE call_id=? AND state='sending'",
                    call);
            throw e;
        }
    }
}
