package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.write;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.assets.PlainText;
import io.mira.platform.model.ModelTarget;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

final class Db03A2a {
    private static final String A2A_SEND = "a2a.send";
    private static final String A2A_READ = "a2a.read";
    private static final String A2A_CANCEL = "a2a.cancel";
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
            case A2A_SEND -> send(a, in);
            case A2A_READ, A2A_CANCEL -> follow(a, in, A2A_CANCEL.equals(op));
            default -> throw Failure.invisible();
        };
    }

    private Db03Connections.Grant grant(Db03Actor a, String connection, long version) {
        var grant = connections.grant(a, connection, version, space(a), "a2a", "");
        if (!"a2a".equals(grant.target().kind())) throw Failure.forbidden();
        return grant;
    }

    private Object discover(Db03Actor a, String op, JsonNode in) {
        boolean bind = "a2a.bind".equals(op);
        if (bind) write(in, "id", "version", "digest", "lookupOnly");
        else Fields.shape(in, "id", "version");
        String id = Fields.id(in, "id");
        long version = Fields.positive(in, "version");
        if (bind && in.has("lookupOnly"))
            return access.resourceCommand(a, op, op, in,
                    receipt -> target(a, Fields.id(receipt, "cardId")), null);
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
        return access.command(
                a,
                op,
                in,
                () -> {
                    revision(in, 0);
                    if (!allowed.equals(grant(a, id, version))
                            || !card.digest().equals(Fields.string(in, "digest")))
                        throw new Failure(409, "A2A_CARD_CHANGED");
                    String cardId = Database.id();
                    changed(
                            db.a2a.write(
                                    new A2aStore.A2aBind(
                                            a.tenant(),
                                            cardId,
                                            a.space(),
                                            id,
                                            version,
                                            allowed.revision(),
                                            card.name(),
                                            card.version(),
                                            card.digest(),
                                            access.putContent(a, "agent-card", card.document()),
                                            a.actor(),
                                            System.currentTimeMillis())));
                    return Map.of("cardId", cardId, "digest", card.digest());
                });
    }

    private record Target(A2aStore.A2aCardView card, ModelTarget remote) {}

    private Target target(Db03Actor a, String id) {
        var row = found(db.a2a.read(new A2aStore.A2aCard(a.tenant(), a.space(), id)));
        var grant = grant(a, row.connection_id(), row.conn_rev());
        if (grant.revision() != row.grant_rev()
                || !row.digest()
                        .equals(
                                Secrets.digest(
                                        access.content(a, "agent-card", row.content_id()))))
            throw Failure.forbidden();
        return new Target(row, grant.target());
    }

    private Object cards(Db03Actor a, JsonNode in) {
        if (in.has("messageId")) Fields.shape(in, "cardId", "messageId");
        else if (in.has("delegationId")) Fields.shape(in, "pending", "createdMs", "delegationId");
        else Fields.shape(in);
        access.require(a, "a2a.cards");
        if (!in.isEmpty()) access.require(a, A2A_READ);
        var output = object();
        var local = output.putArray("local");
        for (var release : deployments.visible(a, null, "a2a")) {
            if (release.config().path("collaborators").isEmpty()) local.add(release.summary());
        }
        var targets = output.putArray("remote");
        var allowed = new HashSet<String>();
        var permissions = access.permissions(a);
        if (permissions.contains(A2A_SEND) || permissions.contains(A2A_READ)) {
            for (var row : db.a2a.list(new A2aStore.A2aCards(a.tenant(), a.space()))) {
                try {
                    target(a, row.card_id());
                    allowed.add(row.card_id());
                    targets.addObject()
                            .put("cardId", row.card_id())
                            .put("version", row.app_version())
                            .put("name", row.name())
                            .put("connectionId", row.connection_id())
                            .put("connectionRevision", row.conn_rev());
                } catch (Failure denied) {
                    if (denied.isServerError()) throw denied;
                }
            }
        }
        if (permissions.contains(A2A_READ)) history(a, in, output, allowed);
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
        // Only expose cursors for cards reauthorized in this transaction, even across a page of
        // hidden rows.
        A2aStore.A2aListView last = null;
        while (true) {
            var rows =
                    db.a2a.list(
                            new A2aStore.A2aList(
                                    priority,
                                    before,
                                    after,
                                    card,
                                    message,
                                    a.tenant(),
                                    a.space(),
                                    a.actor()));
            for (var row : rows) {
                if (!allowed.contains(row.basis_id())) continue;
                if (items.size() == 100) {
                    output.putObject("next")
                            .put("pending", last.priority() == 1)
                            .put("createdMs", last.created_ms())
                            .put("delegationId", last.delegation_id());
                    return;
                }
                items.add(summary(row));
                last = row;
            }
            if (rows.size() < 101) return;
            A2aStore.A2aListView tail = rows.getLast();
            before = tail.created_ms();
            after = tail.delegation_id();
            priority = tail.priority();
        }
    }

    private A2aStore.A2aGetView get(String tenant, String id) {
        return found(db.a2a.read(new A2aStore.A2aGet(tenant, id)));
    }

    private A2aStore.A2aGetView owned(Db03Actor a, String id) {
        var row = get(a.tenant(), id);
        if (!a.actor().equals(row.actor())) throw Failure.invisible();
        target(a, row.basis_id());
        return row;
    }

    private static ObjectNode summary(Projections.Delegation row) {
        return object().put("delegationId", row.delegation_id())
                .put("messageId", row.message_id())
                .put("cardId", row.basis_id())
                .put("state", row.state())
                .put("revision", row.revision())
                .put("createdMs", row.created_ms());
    }

    private ObjectNode view(Db03Actor a, String id) {
        access.require(a, A2A_READ);
        var row = owned(a, id);
        var result = summary(row);
        if (row.remote_task() != null) result.put("remoteTask", row.remote_task());
        if (row.result_id() != null)
            result.put(
                    "result",
                    Fields.string(access.content(a, "remote-result", row.result_id()), "text"));
        return result;
    }

    private String original(Db03Actor a, JsonNode in, Target target) {
        var matches =
                db.a2a.list(
                        new A2aStore.A2aOriginal(
                                a.tenant(),
                                a.actor(),
                                Fields.id(in, "requestId"),
                                target.card().connection_id(),
                                Fields.id(in, "messageId")));
        if (matches.isEmpty()) {
            // A reopened editor has new IDs. Compare its content under the original message IDs.
            for (var pending :
                    db.a2a.list(
                            new A2aStore.A2aUnresolved(
                                    a.tenant(), a.actor(), Fields.id(in, "cardId")))) {
                ObjectNode original = in.deepCopy();
                original.put("requestId", pending.step_id()).put("messageId", pending.message_id());
                if (pending.request_hash().equals(Secrets.digest(original)))
                    throw new Failure(409, "A2A_PENDING_MESSAGE");
            }
            return null;
        }
        if (matches.size() != 1 || !matches.getFirst().request_hash().equals(Secrets.digest(in)))
            throw new Failure(409, "SUBMISSION_CONFLICT");
        return matches.getFirst().delegation_id();
    }

    private Object send(Db03Actor a, JsonNode in) {
        Fields.shape(in, "cardId", "messageId", "requestId", "text");
        String card = Fields.id(in, "cardId");
        String message = Fields.id(in, "messageId");
        String text = PlainText.require(DomainInput.text(in, "text", 10000), 10000);
        var target = db.transaction(() -> {
            access.require(a, A2A_SEND);
            access.require(a, A2A_READ);
            return target(a, card);
        });
        String existing = db.transaction(() -> original(a, in, target));
        if (existing != null) return db.transaction(() -> view(a, existing));
        if (!A2aProtocol.inspect(target.remote()).digest().equals(target.card().digest()))
            throw new Failure(409, "A2A_CARD_CHANGED");
        var first = new AtomicBoolean();
        var response =
                (JsonNode)
                        access.command(
                                a,
                                A2A_SEND,
                                in,
                                () -> {
                                    access.require(a, A2A_READ);
                                    var now = target(a, card);
                                    if (!now.remote().equals(target.remote())
                                            || original(a, in, now) != null) throw conflict();
                                    String id = Database.id();
                                    long at = System.currentTimeMillis();
                                    budget.reserve(a, id, A2A_SEND, target.remote().unitE8());
                                    changed(
                                            db.collaboration.write(
                                                    new CollaborationStore.CollabStart(
                                                            a.tenant(),
                                                            id,
                                                            null,
                                                            Fields.id(in, "requestId"),
                                                            1,
                                                            null,
                                                            null,
                                                            "remote",
                                                            a.actor(),
                                                            target.card().connection_id(),
                                                            target.card().conn_rev(),
                                                            card,
                                                            Secrets.digest(in),
                                                            message,
                                                            null,
                                                            null,
                                                            "sending",
                                                            at,
                                                            at + target.remote().timeoutMs())));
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
            access.require(a, A2A_READ);
            if (cancel) access.require(a, A2A_CANCEL);
            return owned(a, id);
        });
        if (TERMINAL.contains(start.state())) return db.transaction(() -> view(a, id));
        String remote = start.remote_task();
        var target = db.transaction(() -> target(a, start.basis_id()));
        if (remote == null)
            return db.transaction(
                    () -> {
                        var row = owned(a, id);
                        if ("sending".equals(row.state())
                                && row.deadline_ms() <= System.currentTimeMillis())
                            record(
                                    a,
                                    row,
                                    new A2aProtocol.Outcome("unknown", null, null, null),
                                    target.remote());
                        return view(a, id);
                    });
        long rev = start.revision();
        if (cancel) {
            var dispatch = new AtomicBoolean();
            access.command(
                    a,
                    A2A_CANCEL,
                    in,
                    () -> {
                        var row = owned(a, id);
                        revision(in, row.revision());
                        if (row.revision() != start.revision()
                                || "cancel_pending".equals(row.state())) throw conflict();
                        record(
                                a,
                                row,
                                new A2aProtocol.Outcome(
                                        "cancel_pending", remote, row.context_id(), null),
                                target.remote());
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
            if (!"SendMessage".equals(method)) return;
            outcome = new A2aProtocol.Outcome("unknown", null, null, null);
        }
        var receipt = outcome;
        db.transaction(
                () -> {
                    var row = owned(a, id);
                    if (row.revision() == rev && !TERMINAL.contains(row.state()))
                        record(a, row, receipt, target);
                    return null;
                });
    }

    private void record(
            Db03Actor a, A2aStore.A2aGetView row, A2aProtocol.Outcome outcome, ModelTarget target) {
        String id = row.delegation_id();
        String previous = row.state();
        String state = outcome.state();
        if (TERMINAL.contains(previous)) throw conflict();
        if (row.remote_task() != null
                && (!row.remote_task().equals(outcome.task())
                        || !row.context_id().equals(outcome.context()))) throw conflict();
        if ("cancel_pending".equals(previous) && !TERMINAL.contains(state)) return;
        if (state.equals(previous)) return;
        if (Set.of("unknown", "sending").contains(previous) && !"unknown".equals(state)) budget.settle(a, id, target.unitE8());
        String result = outcome.text() == null ? null : access.putContent(a, "remote-result", object().put("text", outcome.text()));
        changed(
                db.collaboration.write(
                        new CollaborationStore.CollabChange(state, a.tenant(), id, previous)));
        changed(
                db.collaboration.write(
                        new CollaborationStore.CollabReceipt(
                                a.tenant(),
                                id,
                                row.revision() + 1,
                                state,
                                result,
                                outcome.task(),
                                outcome.context(),
                                System.currentTimeMillis())));
    }

    Object receive(Db03Delivery.Proof proof, String path, JsonNode in) {
        if (path.endsWith("/inbound")) return inbound.receive(proof, in);
        Fields.shape(in, "application", "audience", "space", "cardId", "delegationId", "messageId", "task");
        if (!proof.source().equals(Fields.id(in, "application")) || !proof.audience().equals(Fields.id(in, "audience")))
            throw Failure.forbidden();
        return db.transaction(
                () -> {
                    Db03Delivery.consume(db, "a2a", proof);
                    String id = Fields.id(in, "delegationId");
                    var row = get(proof.tenant(), id);
                    if (!row.basis_id().equals(Fields.id(in, "cardId"))
                            || !row.message_id().equals(Fields.id(in, "messageId")))
                        throw Failure.forbidden();
                    String owner = row.actor();
                    var member =
                            found(
                                    db.access.read(
                                            new AccessStore.AccessCurrent(proof.tenant(), owner)));
                    var a =
                            new Db03Actor(
                                    proof.tenant(),
                                    owner,
                                    Fields.id(in, "space"),
                                    "",
                                    member.identity_epoch(),
                                    false);
                    access.member(a, a.space());
                    var target = target(a, row.basis_id());
                    if (!target.card().name().equals(proof.source())) throw Failure.forbidden();
                    record(a, row, A2aProtocol.task(in.path("task")), target.remote());
                    return Map.of("accepted", true);
                });
    }
}
