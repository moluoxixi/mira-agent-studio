package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;

/** An independent, loopback-only rehearsal receiver. A claimed delivery can only be queried. */
final class Db03GovernanceReminders {
    private static final long TERM = 30L * 86_400_000;
    private static final HttpClient HTTP = HttpClient.newBuilder().proxy(HttpClient.Builder.NO_PROXY)
            .followRedirects(HttpClient.Redirect.NEVER).connectTimeout(Duration.ofMillis(1500)).build();
    private record Receiver(int port, String token, String reference) {}
    private record Grant(long route, long consent) {}
    private record Delivery(String id, boolean send, String state) {}
    private final Database db;
    private final Db03Access access;

    Db03GovernanceReminders(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
        for (var tenant : access.config().tenants()) receiver(tenant.path("tenant").textValue());
    }

    private Receiver receiver(String tenant) {
        for (var entry : access.config().tenants()) {
            if (!tenant.equals(entry.path("tenant").asText()) || !entry.has("reminders")) continue;
            var route = entry.get("reminders");
            Fields.shape(route, "port", "tokenEnv");
            long port = Fields.positive(route, "port");
            String env = Fields.envName(route, "tokenEnv");
            String token = access.config().environment().get(env);
            if (!access.rehearsal() || port > 65535 || token == null || !token.matches("[a-f0-9]{64}")
                    || !env.startsWith("MIRA_TEST_REMINDER")) throw Failure.invalid();
            return new Receiver((int) port, token, Secrets.hash(access.config().installationId(), tenant,
                    Long.toString(port), token));
        }
        return null;
    }

    Object handle(Db03Actor actor, String op, JsonNode input) {
        if (!"enterprise".equals(Fields.string(input, "channel"))) throw Failure.invalid();
        Receiver receiver = receiver(actor.tenant());
        if (op.equals("notices.settings")) return db.transaction(() -> {
            Fields.shape(input, "channel");
            access.require(actor, op);
            return settings(actor, receiver);
        });
        if (receiver == null) throw Failure.unavailable();
        if (op.equals("notices.send") || op.equals("notices.receipt"))
            return deliver(actor, input, receiver, op.equals("notices.send"), false);
        if (!op.equals("notices.route") && !op.equals("notices.consent")) throw Failure.invalid();
        return access.command(actor, op, input, () -> {
            Fields.shape(input, "requestId", "channel", "enabled", "expectedRevision");
            String tenant = actor.tenant();
            boolean enabled = Fields.bool(input, "enabled");
            long revision = DomainInput.expected(input);
            Row route = db.one("reminder.route", tenant);
            if (op.equals("notices.route")) {
                if (revision != (route == null ? 0 : route.number("revision"))) throw conflict();
                changed(db.update("reminder.setRoute", tenant, receiver.reference(), enabled ? 1 : 0, revision));
            } else {
                Row consent = db.one("reminder.consent", tenant, actor.actor());
                if (revision != (consent == null ? 0 : consent.number("revision"))) throw conflict();
                if (route == null || enabled && !enabled(route, receiver)) throw conflict();
                long now = System.currentTimeMillis();
                changed(db.update("reminder.setConsent", tenant, actor.actor(), route.number("revision"),
                        enabled ? 1 : 0, enabled ? now + TERM : now, revision));
            }
            return Map.of("channel", "enterprise", "enabled", enabled, "revision", revision + 1);
        });
    }

    private static boolean enabled(Row route, Receiver receiver) {
        return route != null && receiver != null && route.number("enabled") == 1
                && receiver.reference().equals(route.text("receiver_ref"));
    }

    private ObjectNode settings(Db03Actor actor, Receiver receiver) {
        var route = db.one("reminder.route", actor.tenant());
        var consent = db.one("reminder.consent", actor.tenant(), actor.actor());
        boolean on = enabled(route, receiver);
        boolean active = on && consent != null && consent.number("enabled") == 1
                && consent.number("expires_ms") > System.currentTimeMillis()
                && consent.number("route_revision") == route.number("revision");
        return object().put("available", receiver != null).put("enabled", on).put("consent", active)
                .put("revision", route == null ? 0 : route.number("revision"))
                .put("consentRevision", consent == null ? 0 : consent.number("revision"))
                .put("expiresMs", active ? consent.number("expires_ms") : 0);
    }

    private Grant authorize(Db03Actor actor, Receiver receiver, String notice, boolean sending) {
        access.require(actor, "governance.inspect");
        access.require(actor, "notices.receipt");
        if (sending) access.require(actor, "notices.send");
        found(db.one("notices.current", actor.tenant(), notice, actor.actor(), System.currentTimeMillis()));
        var state = settings(actor, receiver);
        if (!state.path("consent").asBoolean()) throw Failure.forbidden();
        return new Grant(state.path("revision").asLong(), state.path("consentRevision").asLong());
    }

    private Row current(Db03Actor actor, Receiver receiver, String notice, boolean sending) {
        var grant = authorize(actor, receiver, notice, sending);
        Row item = found(db.one("reminder.item", actor.tenant(), notice, actor.actor()));
        if (!item.text("receiver_ref").equals(receiver.reference()) || item.number("route_revision") != grant.route()
                || item.number("consent_revision") != grant.consent()) throw Failure.forbidden();
        return item;
    }

    private Object deliver(Db03Actor actor, JsonNode in, Receiver receiver, boolean send, boolean automatic) {
        if (send) Fields.shape(in, "requestId", "noticeId", "channel");
        else Fields.shape(in, "noticeId", "channel");
        String tenant = actor.tenant(), notice = Fields.id(in, "noticeId");
        if (send) access.command(actor, automatic ? "notices.enterprise.auto" : "notices.send", "notices.send", in,
                () -> current(actor, receiver, notice, true), () -> {
                    var grant = authorize(actor, receiver, notice, true);
                    db.update("reminder.prepare", tenant, notice, Database.id(), actor.actor(), receiver.reference(),
                            grant.route(), grant.consent(), System.currentTimeMillis());
                    return Map.of("deliveryId", current(actor, receiver, notice, true).text("delivery_id"));
                });
        access.refreshIfExpiring(actor);
        var delivery = db.transaction(() -> {
            var item = current(actor, receiver, notice, send);
            String state = item.text("state");
            boolean claim = send && state.equals("prepared");
            if (claim) {
                db.requireRecovery();
                changed(db.update("reminder.claim", tenant, notice));
            }
            return new Delivery(item.text("delivery_id"), claim, state);
        });
        if (delivery.send() || Set.of("unknown", "sending", "missing").contains(delivery.state())) {
            String state = exchange(actor, receiver, delivery);
            db.transaction(() -> {
                long now = System.currentTimeMillis();
                db.update("reminder.observe", state, now, "delivered".equals(state) ? now : null,
                        tenant, notice, delivery.id());
                return null;
            });
        }
        return db.transaction(() -> {
            var row = current(actor, receiver, notice, send);
            var result = object().put("deliveryId", row.text("delivery_id")).put("state", row.text("state"));
            if (row.fields().get("delivered_ms") != null) result.put("deliveredMs", row.number("delivered_ms"));
            return result;
        });
    }

    private String exchange(Db03Actor actor, Receiver receiver, Delivery delivery) {
        var body = object().put("deliveryId", delivery.id());
        if (delivery.send()) body.put("recipient", Secrets.hash(receiver.reference(), actor.actor()));
        var uri = URI.create("http://127.0.0.1:" + receiver.port() + "/v1/reminders/"
                + (delivery.send() ? "send" : "receipt"));
        var request = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(2))
                .header("Content-Type", "application/json").header("Authorization", "Bearer " + receiver.token())
                .POST(HttpRequest.BodyPublishers.ofByteArray(Json.bytes(body))).build();
        try {
            var reply = BoundedJson.send(HTTP, request, 2000);
            Fields.shape(reply, "deliveryId", "state");
            if (!delivery.id().equals(Fields.id(reply, "deliveryId"))) return "unknown";
            return DomainInput.choice(reply, "state", "delivered", "declined", "missing", "unknown");
        } catch (Failure ignored) {
            return "unknown";
        }
    }

    // Only an authenticated owner may dispatch. Assigned work waits for its new owner's refresh.
    void flush(Db03Actor actor) {
        var receiver = receiver(actor.tenant());
        if (receiver == null) return;
        try {
            List<Row> pending = db.transaction(() -> {
                var rights = access.permissions(actor);
                if (!rights.containsAll(Set.of("governance.inspect", "notices.send", "notices.receipt"))
                        || !settings(actor, receiver).path("consent").asBoolean()) return List.of();
                return db.all("reminder.pending", actor.tenant(), actor.actor(), System.currentTimeMillis());
            });
            for (Row row : pending) {
                String id = row.text("notice_id");
                deliver(actor, object().put("channel", "enterprise").put("noticeId", id)
                        .put("requestId", "reminder-" + id), receiver, true, true);
            }
        } catch (Failure ignored) {
            // The incident already exists. Transport failure must not roll back or duplicate its origin.
        }
    }
}
