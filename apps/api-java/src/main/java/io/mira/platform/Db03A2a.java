package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;
import io.mira.platform.assets.SkillPackage;
import io.mira.platform.model.ModelTarget;

import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.write;

final class Db03A2a {
    static final Map<String, Set<String>> ROUTES = Map.of("a2a", Set.of("cards", "inspect", "bind", "send", "read", "cancel"));
    private static final Set<String> TERMINAL = Set.of("done", "cancelled", "failed");
    private final Database db;
    private final Db03Access access;
    private final Db03Connections connections;
    private final Db03Deployments deployments;
    private final Db03Budget budget;
    private final Db03A2aInbound inbound;

    Db03A2a(Database db, Db03Access access, Db03Budget budget, Db03Connections connections,
            Db03Deployments deployments, Db03Jobs jobs) {
        this.db = db;
        this.access = access;
        this.budget = budget;
        this.connections = connections;
        this.deployments = deployments;
        inbound = new Db03A2aInbound(db, access, deployments, jobs);
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        space(a);
        return switch (op) {
            case "a2a.inspect", "a2a.bind" -> discover(a, op, in);
            case "a2a.cards" -> db.transaction(() -> cards(a, in));
            case "a2a.send" -> send(a, in);
            case "a2a.read", "a2a.cancel" -> follow(a, in, op.equals("a2a.cancel"));
            default -> throw Failure.invisible();
        };
    }

    private Db03Connections.Grant grant(Db03Actor a, String connection, long version) {
        var grant = connections.grant(a, connection, version, space(a), "a2a", "");
        if (!grant.target().kind().equals("a2a")) throw Failure.forbidden();
        return grant;
    }

    private Object discover(Db03Actor a, String op, JsonNode in) {
        boolean bind = op.equals("a2a.bind");
        if (bind) write(in, "id", "version", "digest");
        else Fields.shape(in, "id", "version");
        String id = Fields.id(in, "id");
        long version = Fields.positive(in, "version");
        var allowed = db.transaction(() -> {
            access.require(a, op);
            return grant(a, id, version);
        });
        var card = A2aProtocol.inspect(allowed.target());
        if (!bind) return db.transaction(() -> {
            access.require(a, op);
            if (!allowed.equals(grant(a, id, version))) throw conflict();
            return Map.of("name", card.name(), "version", card.version(), "digest", card.digest(),
                    "endpoint", allowed.target().baseUrl() + "/rpc");
        });
        return access.command(a, op, in, () -> {
            revision(in, 0);
            if (!allowed.equals(grant(a, id, version)) || !card.digest().equals(Fields.string(in, "digest")))
                throw new Failure(409, "A2A_CARD_CHANGED");
            String cardId = Database.id();
            changed(db.update("a2a.bind", a.tenant(), cardId, a.space(), id, version, allowed.revision(), card.name(),
                    card.version(), card.digest(), access.putContent(a, "agent-card", card.document()),
                    a.actor(), System.currentTimeMillis()));
            return Map.of("cardId", cardId, "digest", card.digest());
        });
    }

    private record Target(Row card, ModelTarget remote) {}

    private Target target(Db03Actor a, String id) {
        var row = found(db.one("a2a.card", a.tenant(), a.space(), id));
        var grant = grant(a, row.text("connection_id"), row.number("conn_rev"));
        if (grant.revision() != row.number("grant_rev") || !row.text("digest").equals(
                Db03Access.digest(access.content(a, "agent-card", row.text("content_id"))))) throw Failure.forbidden();
        return new Target(row, grant.target());
    }

    private Object cards(Db03Actor a, JsonNode in) {
        if (in.has("messageId")) Fields.shape(in, "cardId", "messageId");
        else if (in.has("delegationId")) Fields.shape(in, "pending", "createdMs", "delegationId");
        else Fields.shape(in);
        access.require(a, "a2a.cards");
        if (!in.isEmpty()) access.require(a, "a2a.read");
        var output = object();
        var local = output.putArray("local");
        for (var release : deployments.visible(a, null, "a2a")) {
            if (release.config().path("collaborators").isEmpty()) local.add(release.summary());
        }
        var targets = output.putArray("remote");
        var allowed = new HashSet<String>();
        var permissions = access.permissions(a);
        if (permissions.contains("a2a.send") || permissions.contains("a2a.read")) {
            for (var row : db.all("a2a.cards", a.tenant(), a.space())) {
                try {
                    target(a, row.text("card_id"));
                    allowed.add(row.text("card_id"));
                    targets.addObject().put("cardId", row.text("card_id")).put("version", row.text("app_version"))
                            .put("name", row.text("name")).put("connectionId", row.text("connection_id"))
                            .put("connectionRevision", row.number("conn_rev"));
                } catch (Failure denied) {
                    if (denied.status >= 500) throw denied;
                }
            }
        }
        if (permissions.contains("a2a.read")) history(a, in, output, allowed);
        else output.putArray("history");
        return output;
    }

    private void history(Db03Actor a, JsonNode in, ObjectNode output, Set<String> allowed) {
        var items = output.putArray("history");
        String card = in.has("cardId") ? Fields.id(in, "cardId") : null;
        String message = in.has("messageId") ? Fields.id(in, "messageId") : null;
        Long before = in.has("createdMs") ? Fields.positive(in, "createdMs") : null;
        String after = in.has("delegationId") ? Fields.id(in, "delegationId") : null;
        long priority = in.has("pending") && Fields.bool(in, "pending") ? 1 : 0;
        if (allowed.isEmpty() || card != null && !allowed.contains(card)) return;
        // Only expose cursors for cards reauthorized in this transaction, even across a page of hidden rows.
        Row last = null;
        while (true) {
            var rows = db.all("a2a.list", priority, before, after, card, message, a.tenant(), a.space(), a.actor());
            for (var row : rows) {
                if (!allowed.contains(row.text("basis_id"))) continue;
                if (items.size() == 100) {
                    output.putObject("next").put("pending", last.number("priority") == 1)
                            .put("createdMs", last.number("created_ms")).put("delegationId", last.text("delegation_id"));
                    return;
                }
                items.add(summary(row));
                last = row;
            }
            if (rows.size() < 101) return;
            Row tail = rows.getLast();
            before = tail.number("created_ms");
            after = tail.text("delegation_id");
            priority = tail.number("priority");
        }
    }

    private Row get(String tenant, String id) {
        return found(db.one("a2a.get", tenant, id));
    }

    private Row owned(Db03Actor a, String id) {
        var row = get(a.tenant(), id);
        if (!a.actor().equals(row.text("actor"))) throw Failure.invisible();
        target(a, row.text("basis_id"));
        return row;
    }

    private static ObjectNode summary(Row row) {
        return object().put("delegationId", row.text("delegation_id")).put("messageId", row.text("message_id"))
                .put("cardId", row.text("basis_id")).put("state", row.text("state"))
                .put("revision", row.number("revision")).put("createdMs", row.number("created_ms"));
    }

    private ObjectNode view(Db03Actor a, String id) {
        access.require(a, "a2a.read");
        var row = owned(a, id);
        var result = summary(row);
        if (row.text("remote_task") != null) result.put("remoteTask", row.text("remote_task"));
        if (row.text("result_id") != null)
            result.put("result", Fields.string(access.content(a, "remote-result", row.text("result_id")), "text"));
        return result;
    }

    private String original(Db03Actor a, JsonNode in, Target target) {
        var matches = db.all("a2a.original", a.tenant(), a.actor(), Fields.id(in, "requestId"),
                target.card().text("connection_id"), Fields.id(in, "messageId"));
        if (matches.isEmpty()) {
            // A reopened editor has new IDs. Compare its content under the original message IDs.
            for (var pending : db.all("a2a.unresolved", a.tenant(), a.actor(), Fields.id(in, "cardId"))) {
                ObjectNode original = in.deepCopy();
                original.put("requestId", pending.text("step_id")).put("messageId", pending.text("message_id"));
                if (pending.text("request_hash").equals(Db03Access.digest(original)))
                    throw new Failure(409, "A2A_PENDING_MESSAGE");
            }
            return null;
        }
        if (matches.size() != 1 || !matches.getFirst().text("request_hash").equals(Db03Access.digest(in)))
            throw new Failure(409, "SUBMISSION_CONFLICT");
        return matches.getFirst().text("delegation_id");
    }

    private Object send(Db03Actor a, JsonNode in) {
        Fields.shape(in, "cardId", "messageId", "requestId", "text");
        String card = Fields.id(in, "cardId"), message = Fields.id(in, "messageId");
        String text = SkillPackage.plain(DomainInput.text(in, "text", 10000), 10000);
        var target = db.transaction(() -> {
            access.require(a, "a2a.send");
            access.require(a, "a2a.read");
            return target(a, card);
        });
        String existing = db.transaction(() -> original(a, in, target));
        if (existing != null) return db.transaction(() -> view(a, existing));
        if (!A2aProtocol.inspect(target.remote()).digest().equals(target.card().text("digest")))
            throw new Failure(409, "A2A_CARD_CHANGED");
        var first = new AtomicBoolean();
        var response = (JsonNode) access.command(a, "a2a.send", in, () -> {
            access.require(a, "a2a.read");
            var now = target(a, card);
            if (!now.remote().equals(target.remote()) || original(a, in, now) != null) throw conflict();
            String id = Database.id();
            long at = System.currentTimeMillis();
            budget.reserve(a, id, "a2a.send", target.remote().unitE8());
            changed(db.update("collab.start", a.tenant(), id, null, Fields.id(in, "requestId"), 1, null, null,
                    "remote", a.actor(), target.card().text("connection_id"), target.card().number("conn_rev"),
                    card, Db03Access.digest(in), message, null, null, "sending", at, at + target.remote().timeoutMs()));
            budget.sent(a, id);
            first.set(true);
            return object().put("id", id);
        });
        String id = Fields.id(response, "id");
        if (first.get()) transact(a, id, target.remote(), "SendMessage", message, text, 0);
        return db.transaction(() -> view(a, id));
    }

    private Object follow(Db03Actor a, JsonNode in, boolean cancel) {
        if (cancel) write(in, "delegationId");
        else Fields.shape(in, "delegationId");
        String id = Fields.id(in, "delegationId");
        var start = db.transaction(() -> {
            access.require(a, "a2a.read");
            if (cancel) access.require(a, "a2a.cancel");
            return owned(a, id);
        });
        if (TERMINAL.contains(start.text("state"))) return db.transaction(() -> view(a, id));
        String remote = start.text("remote_task");
        var target = db.transaction(() -> target(a, start.text("basis_id")));
        if (remote == null) return db.transaction(() -> {
            var row = owned(a, id);
            if ("sending".equals(row.text("state")) && row.number("deadline_ms") <= System.currentTimeMillis())
                record(a, row, new A2aProtocol.Outcome("unknown", null, null, null), target.remote());
            return view(a, id);
        });
        long rev = start.number("revision");
        if (cancel) {
            var dispatch = new AtomicBoolean();
            access.command(a, "a2a.cancel", in, () -> {
                var row = owned(a, id);
                revision(in, row.number("revision"));
                if (row.number("revision") != start.number("revision") || "cancel_pending".equals(row.text("state"))) throw conflict();
                record(a, row, new A2aProtocol.Outcome("cancel_pending", remote, row.text("context_id"), null), target.remote());
                dispatch.set(true);
                return object().put("id", id);
            });
            if (!dispatch.get()) return db.transaction(() -> view(a, id));
            rev++;
        }
        transact(a, id, target.remote(), cancel ? "CancelTask" : "GetTask", remote, null, rev);
        return db.transaction(() -> view(a, id));
    }

    private void transact(Db03Actor a, String id, ModelTarget target, String method, String identity, String text, long rev) {
        A2aProtocol.Outcome outcome;
        try {
            outcome = A2aProtocol.call(target, method, identity, text);
        } catch (Failure unknown) {
            if (!method.equals("SendMessage")) return;
            outcome = new A2aProtocol.Outcome("unknown", null, null, null);
        }
        var receipt = outcome;
        db.transaction(() -> {
            var row = owned(a, id);
            if (row.number("revision") == rev && !TERMINAL.contains(row.text("state"))) record(a, row, receipt, target);
            return null;
        });
    }

    private void record(Db03Actor a, Row row, A2aProtocol.Outcome outcome, ModelTarget target) {
        String id = row.text("delegation_id"), previous = row.text("state");
        String state = outcome.state();
        if (TERMINAL.contains(previous)) throw conflict();
        if (row.text("remote_task") != null && (!row.text("remote_task").equals(outcome.task())
                || !row.text("context_id").equals(outcome.context()))) throw conflict();
        if ("cancel_pending".equals(previous) && !TERMINAL.contains(state)) return;
        if (state.equals(previous)) return;
        if (Set.of("unknown", "sending").contains(previous) && !"unknown".equals(state)) budget.settle(a, id, target.unitE8());
        String result = outcome.text() == null ? null : access.putContent(a, "remote-result", object().put("text", outcome.text()));
        changed(db.update("collab.change", state, a.tenant(), id, previous));
        changed(db.update("collab.receipt", a.tenant(), id, row.number("revision") + 1, state, result,
                outcome.task(), outcome.context(), System.currentTimeMillis()));
    }

    Object receive(Db03Delivery.Proof proof, String path, JsonNode in) {
        if (path.endsWith("/inbound")) return inbound.receive(proof, in);
        Fields.shape(in, "application", "audience", "space", "cardId", "delegationId", "messageId", "task");
        if (!proof.source().equals(Fields.id(in, "application")) || !proof.audience().equals(Fields.id(in, "audience")))
            throw Failure.forbidden();
        return db.transaction(() -> {
            Db03Delivery.consume(db, "a2a", proof);
            String id = Fields.id(in, "delegationId");
            var row = get(proof.tenant(), id);
            if (!row.text("basis_id").equals(Fields.id(in, "cardId"))
                    || !row.text("message_id").equals(Fields.id(in, "messageId"))) throw Failure.forbidden();
            String owner = row.text("actor");
            var member = found(db.one("access.current", proof.tenant(), owner));
            var a = new Db03Actor(proof.tenant(), owner, Fields.id(in, "space"), "", member.number("identity_epoch"), false);
            access.member(a, a.space());
            var target = target(a, row.text("basis_id"));
            if (!target.card().text("name").equals(proof.source())) throw Failure.forbidden();
            record(a, row, A2aProtocol.task(in.path("task")), target.remote());
            return Map.of("accepted", true);
        });
    }
}
