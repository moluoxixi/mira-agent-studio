package io.mira.platform;

import static io.mira.platform.AuthorizationStore.*;
import static io.mira.platform.Fields.*;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.EnterpriseIdentity.Person;

import java.util.*;

final class BusinessTasks {
    private final EnterpriseIdentity identity;
    private final AuthorizationStore db;
    private final AgentWork agents;

    BusinessTasks(EnterpriseIdentity identity, AgentWork agents) {
        this.agents = agents;
        this.identity = identity;
        db = identity.store;
    }

    ObjectNode context(Person p) {
        return object(
                Map.of(
                        "tenant",
                        db.tenant,
                        "team",
                        db.team,
                        "actor",
                        p.actor(),
                        "session",
                        p.session()));
    }

    ObjectNode gateway(String path, String payload) {
        return identity.remote(
                db.gateway + "/gateway/v1/" + path,
                basic(db.client, string(db.config, "gatewayKey")),
                payload,
                false);
    }

    private boolean writing(String action) {
        return action.equals("stock.submit") || action.equals("stock.cancel");
    }

    private ObjectNode task(Person p, String id) {
        var row =
                db.row(
                        "SELECT * FROM observed_task WHERE tenant=? AND team=? AND actor=? AND"
                                + " id=?",
                        db.tenant,
                        db.team,
                        p.actor(),
                        id);
        if (row == null || !p.actions().contains(string(row, "action"))) throw Failure.invisible();
        return row;
    }

    private ObjectNode visible(ObjectNode row, Person p) {
        var result = row.deepCopy().retain("id", "action", "state", "revision", "created");
        if (agents.linked(row))
            result.put("jobId", id(row, "execution"))
                    .put("agentId", id(row, "step"))
                    .put(
                            "handoverPending",
                            "waiting".equals(string(row, "state"))
                                    && row.path("interaction_revision").asInt() > 1);
        String answer = agents.answer(row, p);
        if (answer != null) result.put("answer", answer);
        result.set("args", parse(string(row, "args")));
        if (row.hasNonNull("operation")) result.put("operationId", string(row, "operation"));
        if (row.hasNonNull("result")) {
            var data = parse(string(row, "result"));
            if (p.actions().contains("stock.receipt")) {
                if (row.hasNonNull("receipt_result"))
                    data.setAll(parse(string(row, "receipt_result")));
                if (row.hasNonNull("progress")) {
                    var progress = parse(string(row, "progress"));
                    if (progress.path("revision").asLong() > data.path("revision").asLong())
                        data.setAll(progress);
                }
                if (row.path("was_cancelled").asInt() == 1) data.put("status", "cancelled");
            }
            result.set("result", data);
        }
        if (!p.session().equals(string(row, "session"))
                && Set.of("draft", "waiting", "ready").contains(string(row, "state")))
            result.put("otherSession", true);
        else if ("waiting".equals(string(row, "state"))
                && !result.path("handoverPending").asBoolean())
            result.put(
                    "url",
                    db.gateway + "/gateway/v1/interactions/" + id(row, "interaction") + "/start");
        return result;
    }

    private ObjectNode permitRecord(ObjectNode r) {
        return db.row(
                """
                SELECT p.session,p.consumed,p.epoch,t.operation,t.intent_revision,t.intent_expires FROM dispatch_permit p
                JOIN business_task t ON t.id=p.task AND t.revision=p.revision AND t.session=p.session
                WHERE t.tenant=? AND t.team=? AND t.actor=? AND t.action=? AND t.state='sending' AND t.id=? AND p.id=?
                 AND p.request_hash=? AND COALESCE(p.interaction,'')=? AND p.expires>?
                """,
                db.tenant,
                db.team,
                id(r, "actor"),
                string(r, "action"),
                id(r, "callId"),
                id(r, "permitId"),
                id(r, "requestHash"),
                string(r, "interactionId"),
                now());
    }

    Object permit(ObjectNode r, boolean consume) {
        shape(
                r,
                "tenant",
                "client",
                "actor",
                "action",
                "callId",
                "permitId",
                "requestHash",
                "dispatchEpoch",
                "operationId",
                "intentRevision",
                "interactionId");
        allow(db.tenant.equals(id(r, "tenant")) && db.client.equals(id(r, "client")));
        var original = permitRecord(r);
        allow(original != null);
        var p = identity.current(string(original, "session"));
        allow(p.actor().equals(id(r, "actor")) && p.actions().contains(string(r, "action")));
        var t = task(p, id(r, "callId"));
        if (agents.linked(t)) agents.validate(p, t, !string(r, "interactionId").isEmpty(), false);
        return db.transaction(
                () -> {
                    var row = permitRecord(r);
                    allow(row != null && identity.local(p.session()) != null);
                    if (consume) {
                        var operation = string(r, "operationId");
                        var revision = r.get("intentRevision");
                        allow(
                                revision.isIntegralNumber()
                                        && !row.hasNonNull("consumed")
                                        && (!row.hasNonNull("operation")
                                                || operation.equals(string(row, "operation")))
                                        && (!writing(string(r, "action"))
                                                || (!operation.isBlank()
                                                        && positive(row, "intent_expires") > now()
                                                        && row.get("intent_revision").asInt() + 1
                                                                == revision.asInt())));
                        claim(
                                db.run(
                                                "UPDATE dispatch_permit SET"
                                                    + " consumed=?,epoch=?,operation=?,intent_revision=?"
                                                    + " WHERE id=? AND consumed IS NULL",
                                                System.currentTimeMillis(),
                                                id(r, "dispatchEpoch"),
                                                operation,
                                                revision.asInt(),
                                                id(r, "permitId"))
                                        == 1);
                    }
                    return Map.of(
                            "permitId",
                            id(r, "permitId"),
                            "callId",
                            id(r, "callId"),
                            "requestHash",
                            id(r, "requestHash"),
                            "dispatchEpoch",
                            id(r, "dispatchEpoch"),
                            "expiresAt",
                            System.currentTimeMillis() + 3000);
                });
    }

    private Object refresh(Person p, ObjectNode t, boolean cancel) {
        String id = id(t, "id");
        var payload = context(p).put("callId", id).put("interactionId", id(t, "interaction"));
        if (cancel)
            payload.put("stateRevision", positive(t, "interaction_revision")).put("command", id);
        var r =
                gateway(
                        cancel ? "interactions/cancel" : "interactions/resolve",
                        payload.toString());
        var state =
                switch (string(r, "status")) {
                    case "ready" ->
                            !agents.linked(t) || agents.validate(p, t, false, true)
                                    ? "ready"
                                    : "waiting";
                    case "waiting" -> "waiting";
                    case "expired" -> "expired";
                    default -> "cancelled";
                };
        db.run(
                "UPDATE business_task SET state=?,interaction_revision=?,revision=revision+1 WHERE"
                        + " id=? AND revision=? AND (state<>? OR interaction_revision<>?)",
                state,
                positive(r, "stateRevision"),
                id,
                positive(t, "revision"),
                state,
                positive(r, "stateRevision"));
        var updated = task(p, id);
        agents.finish(updated);
        return visible(updated, p);
    }

    private Object invoke(Person p, ObjectNode t, String op) {
        if (agents.linked(t) && !op.equals("recover"))
            agents.validate(p, t, op.equals("continue"), false);
        long revision = positive(t, "revision"), next = revision + 1, expires = now() + 30;
        String id = id(t, "id"), action = string(t, "action"), permit = random();
        boolean continuing = "continue".equals(op), renew = "renew".equals(op);
        int expected =
                t.get("intent_revision").asInt()
                        + (renew && t.hasNonNull("interaction") && writing(action) ? 1 : 0);
        String intent = !renew && t.hasNonNull("intent") ? id(t, "intent") : random();
        long until =
                !renew && t.hasNonNull("intent_expires")
                        ? positive(t, "intent_expires")
                        : now() + 300;
        if (!"recover".equals(op) && writing(action) && until <= now())
            throw new Failure(409, "RECONFIRM_REQUIRED");
        var params =
                context(p)
                        .put("mode", "user")
                        .put("action", action)
                        .put("chain", id(t, "chain"))
                        .put("execution", id(t, "execution"))
                        .put("attempt", positive(t, "attempt"))
                        .put("step", id(t, "step"))
                        .put("occurrence", positive(t, "occurrence"))
                        .put("callId", id)
                        .put("permitId", permit)
                        .put("expiresAt", expires)
                        .put("intentRef", intent)
                        .put("intentExpires", until)
                        .put("intentRevision", expected);
        if (renew) params.put("renew", true);
        params.set("args", parse(string(t, "args")));
        if (continuing)
            params.set(
                    "ref",
                    object(
                            Map.of(
                                    "interactionId",
                                    id(t, "interaction"),
                                    "interactionRevision",
                                    positive(t, "interaction_round"),
                                    "stateRevision",
                                    positive(t, "interaction_revision"),
                                    "command",
                                    random())));
        String payload = params.toString();
        db.transaction(
                () -> {
                    claim(
                            db.run(
                                            "UPDATE business_task SET"
                                                + " state='sending',revision=?,intent=?,intent_expires=?,intent_revision=?,session=?"
                                                + " WHERE id=? AND revision=? AND session=?",
                                            next,
                                            intent,
                                            until,
                                            expected,
                                            p.session(),
                                            id,
                                            revision,
                                            string(t, "session"))
                                    == 1);
                    db.run(
                            "INSERT INTO"
                                + " dispatch_permit(id,task,request_hash,session,revision,interaction,expires)"
                                + " VALUES(?,?,?,?,?,?,?)",
                            permit,
                            id,
                            hash(payload),
                            p.session(),
                            next,
                            continuing ? id(t, "interaction") : null,
                            expires);
                    return null;
                });
        try {
            var result =
                    gateway(op.equals("recover") ? "operations/resolve" : "invocations", payload);
            String status = result.path("status").asText();
            boolean waiting = "interaction_required".equals(status);
            if (waiting)
                require(
                        id.equals(id(result, "callId"))
                                && positive(result, "interactionRevision") > 0);
            String state =
                    waiting
                            ? "waiting"
                            : status.equals("unknown")
                                    ? "unknown"
                                    : status.equals("unsent") ? "expired" : "finished";
            int applied = state.equals("expired") ? result.get("intentRevision").asInt() : expected;
            claim(
                    db.run(
                                    "UPDATE business_task SET"
                                        + " state=?,revision=revision+1,interaction=?,interaction_revision=?,interaction_round=?,interaction_expires=?,intent_revision=?,operation=?,result=?"
                                        + " WHERE id=? AND revision=? AND state='sending'",
                                    state,
                                    waiting ? id(result, "interactionId") : null,
                                    waiting ? positive(result, "stateRevision") : null,
                                    waiting ? positive(result, "interactionRevision") : null,
                                    waiting ? positive(result, "expiresAt") : null,
                                    applied,
                                    result.hasNonNull("operationId")
                                            ? id(result, "operationId")
                                            : null,
                                    waiting || state.equals("expired") ? null : result.toString(),
                                    id,
                                    next)
                            == 1);
            var fresh = identity.current(p.session());
            var updated = task(fresh, id);
            agents.finish(updated);
            return visible(updated, fresh);
        } catch (RuntimeException e) {
            db.run(
                    "UPDATE business_task SET state=?,revision=revision+1 WHERE id=? AND revision=?"
                            + " AND state='sending'",
                    writing(action) ? "unknown" : "failed",
                    id,
                    next);
            throw e;
        }
    }

    static String normalize(Person p, ObjectNode input) {
        String action = string(input, "action");
        var args = input.get("args");
        switch (action) {
            case "stock.read", "stock.submit" -> {
                if (action.equals("stock.read")) shape(args, "sku");
                else {
                    shape(args, "sku", "quantity");
                    require(positive(args, "quantity") <= 20);
                }
                require(string(args, "sku").matches("[A-Z0-9][A-Z0-9_-]{1,31}"));
            }
            case "stock.receipt" -> {
                shape(args, "operationId");
                id(args, "operationId");
            }
            case "stock.cancel" -> {
                shape(args, "original");
                id(args, "original");
            }
            default -> throw Failure.invalid();
        }
        allow(p.actions().contains(action));
        return action.equals("stock.submit")
                ? object(Map.of("sku", string(args, "sku")))
                        .put("quantity", positive(args, "quantity"))
                        .toString()
                : args.toString();
    }

    private Object prepare(Person p, ObjectNode input) {
        shape(input, "op", "id", "action", "args");
        String action = string(input, "action"),
                id = id(input, "id"),
                normalized = normalize(p, input);
        var args = input.get("args");
        if (action.equals("stock.cancel")) {
            var original =
                    db.row(
                            "SELECT * FROM observed_task WHERE operation=? AND tenant=? AND team=?"
                                    + " AND actor=? AND action='stock.submit'",
                            id(args, "original"),
                            db.tenant,
                            db.team,
                            p.actor());
            if (original != null)
                claim(
                        "pending"
                                .equals(
                                        visible(original, p)
                                                .path("result")
                                                .path("status")
                                                .asText()));
        }
        var digest = hash(text(List.of(action, normalized)));
        db.run(
                """
                INSERT OR IGNORE INTO business_task(id,tenant,team,actor,session,action,args,origin_hash,chain,state,created,execution,step)
                VALUES(?,?,?,?,?,?,?,?,?,'draft',?,?,?)
                """,
                id,
                db.tenant,
                db.team,
                p.actor(),
                p.session(),
                action,
                normalized,
                digest,
                "workbench",
                System.currentTimeMillis(),
                id,
                "inventory");
        var t = task(p, id);
        claim(digest.equals(string(t, "origin_hash")));
        return visible(t, p);
    }

    Object handle(Person p, ObjectNode input) {
        String op = string(input, "op");
        if (op.equals("availability")) {
            shape(input, "op");
            var supported = Set.of("stock.read", "stock.receipt", "stock.submit", "stock.cancel");
            allow(p.actions().stream().anyMatch(supported::contains));
            var data = gateway("availability", context(p).toString());
            shape(data, "state", "actions");
            String state = string(data, "state");
            allow(
                    Set.of("ready", "target_unverified", "package_review_required").contains(state)
                            && data.path("actions").isArray());
            List<String> result = new ArrayList<>();
            for (var action : data.get("actions")) {
                allow(action.isTextual() && supported.contains(action.asText()));
                if (p.actions().contains(action.asText())) result.add(action.asText());
            }
            return Map.of("state", state, "actions", result);
        }
        db.run(
                """
                UPDATE business_task SET state=CASE WHEN state='sending' THEN
                CASE WHEN action IN ('stock.submit','stock.cancel') THEN 'unknown' ELSE 'failed' END ELSE 'expired' END,revision=revision+1
                WHERE tenant=? AND team=? AND actor=? AND ((state='sending' AND NOT EXISTS(SELECT 1 FROM dispatch_permit p
                 WHERE p.task=business_task.id AND p.revision=business_task.revision AND p.expires>?))
                  OR (state IN ('waiting','ready') AND interaction_expires<=?))
                """,
                db.tenant,
                db.team,
                p.actor(),
                now(),
                now());
        if (op.equals("list")) {
            agents.settle();
            var rows =
                    db.rows(
                            "SELECT * FROM observed_task WHERE tenant=? AND team=? AND actor=?"
                                    + " ORDER BY created DESC LIMIT 100",
                            db.tenant,
                            db.team,
                            p.actor());
            return Map.of(
                    "items",
                    rows.stream()
                            .filter(t -> p.actions().contains(string(t, "action")))
                            .map(row -> visible(row, p))
                            .toList());
        }
        if (op.equals("prepare")) return prepare(p, input);
        String id = id(input, "id");
        var t = task(p, id);
        String state = string(t, "state");
        if (op.equals("status")) {
            shape(input, "op", "id");
            if (p.session().equals(string(t, "session"))
                    && Set.of("waiting", "ready").contains(state)) return refresh(p, t, false);
            return visible(t, p);
        }
        shape(input, "op", "id", "revision");
        if (op.equals("complete")) {
            long revision = positive(input, "revision");
            claim(revision == positive(t, "revision"));
            agents.complete(p, t, revision);
            return visible(task(p, id), p);
        }
        require(Set.of("confirm", "continue", "cancel", "recover", "renew").contains(op));
        claim(
                positive(t, "revision") == positive(input, "revision")
                        && (p.session().equals(string(t, "session"))
                                || op.equals("recover")
                                || op.equals("renew")));
        if (op.equals("cancel")) {
            if (Set.of("waiting", "ready").contains(state)) return refresh(p, t, true);
            claim(state.equals("draft"));
            db.run(
                    "UPDATE business_task SET state='cancelled',revision=revision+1 WHERE id=? AND"
                            + " revision=?",
                    id,
                    positive(t, "revision"));
            var updated = task(p, id);
            agents.finish(updated);
            return visible(updated, p);
        }
        claim(
                op.equals("confirm") && state.equals("draft")
                        || op.equals("continue") && state.equals("ready")
                        || op.equals("renew") && state.equals("expired")
                        || op.equals("recover")
                                && state.equals("unknown")
                                && writing(string(t, "action")));
        return invoke(p, t, op);
    }
}
