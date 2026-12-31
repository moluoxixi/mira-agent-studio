package io.mira.platform.governance;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.BoundedJson;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** An independent, loopback-only rehearsal receiver. A claimed delivery can only be queried. */
final class GovernanceReminders {
    private final GovernanceStore governanceStore;
    private static final String NOTICES_SEND = "notices.send";
    private static final long TERM = 30L * 86_400_000;
    private static final HttpClient HTTP = HttpClient.newBuilder().proxy(HttpClient.Builder.NO_PROXY)
            .followRedirects(HttpClient.Redirect.NEVER).connectTimeout(Duration.ofMillis(1500)).build();
    private record Receiver(int port, String token, String reference) {}
    private record Grant(long route, long consent) {}
    private record Delivery(String id, boolean send, String state) {}
    private final Database db;
    private final Access access;

    GovernanceReminders(Database db, Access access) {
        this.db = db;
        this.governanceStore = new GovernanceStore(this.db);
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

    Object handle(Actor actor, String op, JsonNode input) {
        if (!"enterprise".equals(Fields.string(input, "channel"))) throw Failure.invalid();
        Receiver receiver = receiver(actor.tenant());
        if ("notices.settings".equals(op)) return db.transaction(() -> {
            Fields.shape(input, "channel");
            access.require(actor, op);
            return settings(actor, receiver);
        });
        if (receiver == null) throw Failure.unavailable();
        if (NOTICES_SEND.equals(op) || "notices.receipt".equals(op))
            return deliver(actor, input, receiver, NOTICES_SEND.equals(op), false);
        if (!"notices.route".equals(op) && !"notices.consent".equals(op)) throw Failure.invalid();
        return access.command(
                actor,
                op,
                input,
                () -> {
                    Fields.shape(input, "requestId", "channel", "enabled", "expectedRevision");
                    String tenant = actor.tenant();
                    boolean enabled = Fields.bool(input, "enabled");
                    long revision = Fields.expected(input);
                    GovernanceStore.ReminderRouteView route =
                            governanceStore.read(new GovernanceStore.ReminderRoute(tenant));
                    if ("notices.route".equals(op)) {
                        if (revision != (route == null ? 0 : route.revision())) throw conflict();
                        changed(
                                governanceStore.write(
                                        new GovernanceStore.ReminderSetRoute(
                                                tenant,
                                                receiver.reference(),
                                                enabled ? 1 : 0,
                                                revision)));
                    } else {
                        GovernanceStore.ReminderConsentView consent =
                                governanceStore.read(
                                        new GovernanceStore.ReminderConsent(tenant, actor.actor()));
                        if (revision != (consent == null ? 0 : consent.revision()))
                            throw conflict();
                        if (route == null || enabled && !enabled(route, receiver)) throw conflict();
                        long now = System.currentTimeMillis();
                        changed(
                                governanceStore.write(
                                        new GovernanceStore.ReminderSetConsent(
                                                tenant,
                                                actor.actor(),
                                                route.revision(),
                                                enabled ? 1 : 0,
                                                enabled ? now + TERM : now,
                                                revision)));
                    }
                    return Map.of(
                            "channel", "enterprise", "enabled", enabled, "revision", revision + 1);
                });
    }

    private static boolean enabled(GovernanceStore.ReminderRouteView route, Receiver receiver) {
        return route != null
                && receiver != null
                && route.enabled() == 1
                && receiver.reference().equals(route.receiver_ref());
    }

    private ObjectNode settings(Actor actor, Receiver receiver) {
        var route = governanceStore.read(new GovernanceStore.ReminderRoute(actor.tenant()));
        var consent =
                governanceStore.read(
                        new GovernanceStore.ReminderConsent(actor.tenant(), actor.actor()));
        boolean on = enabled(route, receiver);
        boolean active =
                on
                        && consent != null
                        && consent.enabled() == 1
                        && consent.expires_ms() > System.currentTimeMillis()
                        && consent.route_revision() == route.revision();
        return object().put("available", receiver != null)
                .put("enabled", on)
                .put("consent", active)
                .put("revision", route == null ? 0 : route.revision())
                .put("consentRevision", consent == null ? 0 : consent.revision())
                .put("expiresMs", active ? consent.expires_ms() : 0);
    }

    private Grant authorize(Actor actor, Receiver receiver, String notice, boolean sending) {
        access.require(actor, "governance.inspect");
        access.require(actor, "notices.receipt");
        if (sending) access.require(actor, NOTICES_SEND);
        found(
                governanceStore.read(
                        new GovernanceStore.NoticesCurrent(
                                actor.tenant(),
                                notice,
                                actor.actor(),
                                System.currentTimeMillis())));
        var state = settings(actor, receiver);
        if (!state.path("consent").asBoolean()) throw Failure.forbidden();
        return new Grant(state.path("revision").asLong(), state.path("consentRevision").asLong());
    }

    private GovernanceStore.ReminderItemView current(
            Actor actor, Receiver receiver, String notice, boolean sending) {
        var grant = authorize(actor, receiver, notice, sending);
        GovernanceStore.ReminderItemView item =
                found(
                        governanceStore.read(
                                new GovernanceStore.ReminderItem(
                                        actor.tenant(), notice, actor.actor())));
        if (!item.receiver_ref().equals(receiver.reference())
                || item.route_revision() != grant.route()
                || item.consent_revision() != grant.consent()) throw Failure.forbidden();
        return item;
    }

    private Object deliver(Actor actor, JsonNode in, Receiver receiver, boolean send, boolean automatic) {
        if (send) Fields.shape(in, "requestId", "noticeId", "channel");
        else Fields.shape(in, "noticeId", "channel");
        String tenant = actor.tenant();
        String notice = Fields.id(in, "noticeId");
        if (send)
            access.command(
                    actor,
                    automatic ? "notices.enterprise.auto" : NOTICES_SEND,
                    NOTICES_SEND,
                    in,
                    () -> current(actor, receiver, notice, true),
                    () -> {
                        var grant = authorize(actor, receiver, notice, true);
                        governanceStore.write(
                                new GovernanceStore.ReminderPrepare(
                                        tenant,
                                        notice,
                                        Database.id(),
                                        actor.actor(),
                                        receiver.reference(),
                                        grant.route(),
                                        grant.consent(),
                                        System.currentTimeMillis()));
                        return Map.of(
                                "deliveryId", current(actor, receiver, notice, true).delivery_id());
                    });
        access.refreshIfExpiring(actor);
        var delivery =
                db.transaction(
                        () -> {
                            var item = current(actor, receiver, notice, send);
                            String state = item.state();
                            boolean claim = send && "prepared".equals(state);
                            if (claim) {
                                db.requireRecovery();
                                changed(
                                        governanceStore.write(
                                                new GovernanceStore.ReminderClaim(tenant, notice)));
                            }
                            return new Delivery(item.delivery_id(), claim, state);
                        });
        if (delivery.send() || Set.of("unknown", "sending", "missing").contains(delivery.state())) {
            String state = exchange(actor, receiver, delivery);
            db.transaction(
                    () -> {
                        long now = System.currentTimeMillis();
                        governanceStore.write(
                                new GovernanceStore.ReminderObserve(
                                        state,
                                        now,
                                        "delivered".equals(state) ? now : null,
                                        tenant,
                                        notice,
                                        delivery.id()));
                        return null;
                    });
        }
        return db.transaction(
                () -> {
                    var row = current(actor, receiver, notice, send);
                    var result =
                            object().put("deliveryId", row.delivery_id()).put("state", row.state());
                    if (row.delivered_ms() != null) result.put("deliveredMs", row.delivered_ms());
                    return result;
                });
    }

    private String exchange(Actor actor, Receiver receiver, Delivery delivery) {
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
            return Fields.choice(reply, "state", "delivered", "declined", "missing", "unknown");
        } catch (Failure ignored) {
            return "unknown";
        }
    }

    // Only an authenticated owner may dispatch. Assigned work waits for its new owner's refresh.
    void flush(Actor actor) {
        var receiver = receiver(actor.tenant());
        if (receiver == null) return;
        try {
            List<GovernanceStore.ReminderPendingView> pending =
                    db.transaction(
                            () -> {
                                var rights = access.permissions(actor);
                                if (!rights.containsAll(
                                                Set.of(
                                                        "governance.inspect",
                                                        NOTICES_SEND,
                                                        "notices.receipt"))
                                        || !settings(actor, receiver).path("consent").asBoolean())
                                    return List.of();
                                return governanceStore.list(
                                        new GovernanceStore.ReminderPending(
                                                actor.tenant(),
                                                actor.actor(),
                                                System.currentTimeMillis()));
                            });
            for (GovernanceStore.ReminderPendingView row : pending) {
                String id = row.notice_id();
                deliver(actor, object().put("channel", "enterprise").put("noticeId", id)
                        .put("requestId", "reminder-" + id), receiver, true, true);
            }
        } catch (Failure ignored) {
            // The incident already exists. Transport failure must not roll back or duplicate its origin.
        }
    }
}
