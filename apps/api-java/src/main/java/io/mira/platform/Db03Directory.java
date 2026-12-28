package io.mira.platform;

import static io.mira.platform.Db03SpaceFacts.ADD;
import static io.mira.platform.Db03SpaceFacts.Batch;
import static io.mira.platform.Db03SpaceFacts.CHECKPOINT;
import static io.mira.platform.Db03SpaceFacts.CREATE;
import static io.mira.platform.Db03SpaceFacts.DISABLE;
import static io.mira.platform.Db03SpaceFacts.Event;
import static io.mira.platform.Db03SpaceFacts.REMOVE;
import static io.mira.platform.Db03SpaceFacts.MEMBERS_SNAPSHOT;
import static io.mira.platform.Db03SpaceFacts.UPDATE;
import static io.mira.platform.Db03SpaceFacts.batches;
import static io.mira.platform.Db03SpaceFacts.integrity;
import static io.mira.platform.Db03SpaceFacts.payload;
import static io.mira.platform.Db03SpaceFacts.snapshot;
import static io.mira.platform.Db03SpaceFacts.validate;
import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.io.IOException;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Receive and fence first. Never grant while a cut is unavailable or a delivery is incomplete. */
final class Db03Directory {
    record Channel(String tenant, String source, long maxAge) {}
    private final Database db;
    private final Db03Access access;
    private final Map<String, Channel> channels = new HashMap<>();

    Db03Directory(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
        for (var tenant : access.config().tenants()) {
            if (!tenant.has("spaceEvents")) continue;
            var config = tenant.get("spaceEvents");
            String id = Fields.id(tenant, "tenant");
            long maxAge = Fields.positive(config, "maxAgeMs");
            if (maxAge > 86_400_000) throw Failure.invalid();
            channels.put(id, new Channel(id, Fields.string(config, "source"), maxAge));
        }
        db.transaction(
                () -> {
                    for (var tenant : access.config().tenants()) {
                        String id = Fields.id(tenant, "tenant");
                        var settings = db.access.read(new AccessStore.SpaceSettings(id));
                        if ("push".equals(settings.space_mode())) {
                            var channel = channel(id);
                            long epoch = settings.mode_epoch();
                            if (db.sp1.read(new Sp1Store.Sp1Latest(id, channel.source(), epoch))
                                    == null) throw Failure.invalid();
                            drain(channel, epoch);
                        }
                    }
                    return null;
                });
    }

    Channel channel(String tenant) {
        var channel = channels.get(tenant);
        if (channel == null) throw Failure.forbidden();
        return channel;
    }

    List<Batch> pending(Channel channel, long epoch) {
        return batches(
                db.sp1.list(new Sp1Store.Sp1Inbox(channel.tenant(), channel.source(), epoch)));
    }

    Object status(Db03Http exchange, Db03Delivery.Proof proof) {
        String query = exchange.request.getQueryString();
        String path = exchange.request.getRequestURI();
        String event = path.substring("/api/enterprise/space-events/".length());
        if (!event.matches("[A-Za-z0-9_-]{1,96}") || query == null
                || !query.matches("modeEpoch=[1-9][0-9]{0,15}")) throw Failure.invalid();
        long epoch = Long.parseLong(query.substring(10));
        return db.transaction(
                () -> {
                    Db03Delivery.consume(db, "space", proof);
                    return view(
                            found(
                                    db.sp1.read(
                                            new Sp1Store.Sp1Receipt(
                                                    proof.tenant(),
                                                    proof.source(),
                                                    epoch,
                                                    event))));
                });
    }

    private static Map<String, Object> view(Sp1Store.Sp1ReceiptView row) {
        var response = new HashMap<String, Object>();
        response.put("eventId", row.event_id());
        response.put("status", row.status());
        response.put("modeEpoch", row.mode_epoch());
        response.put("revision", row.revision());
        if (row.reason() != null) response.put("reason", row.reason());
        return response;
    }

    void receive(Db03Http exchange, Db03Delivery.Proof proof, JsonNode body) throws IOException {
        Event event = validate(proof, body);
        boolean apply =
                db.deny(
                        () -> {
                            Db03Delivery.consume(db, "space", proof);
                            var settings =
                                    db.access.read(new AccessStore.SpaceSettings(event.tenant()));
                            boolean active = "push".equals(settings.space_mode());
                            if (active && event.epoch() != settings.mode_epoch()
                                    || !active
                                            && (settings.pending_epoch() == null
                                                    || event.epoch() != settings.pending_epoch()
                                                    || !(MEMBERS_SNAPSHOT.equals(event.type())
                                                            || CHECKPOINT.equals(event.type()))))
                                throw Failure.forbidden();
                            var previous =
                                    db.sp1.read(
                                            new Sp1Store.Sp1Receipt(
                                                    event.tenant(),
                                                    event.source(),
                                                    event.epoch(),
                                                    event.id()));
                            if (previous != null) {
                                if (!event.digest().equals(previous.digest())) {
                                    db.sp1.write(
                                            new Sp1Store.Sp1Conflict(
                                                    event.tenant(),
                                                    event.source(),
                                                    event.epoch(),
                                                    event.id()));
                                    if (active) freeze(event.tenant(), "conflict");
                                }
                                return false;
                            }
                            var slot =
                                    db.sp1.read(
                                            new Sp1Store.Sp1Slot(
                                                    event.tenant(),
                                                    event.source(),
                                                    event.epoch(),
                                                    event.external(),
                                                    event.revision(),
                                                    event.part()));
                            boolean different =
                                    slot != null && !slot.fact_digest().equals(event.fact());
                            String state =
                                    slot == null
                                            ? "pending"
                                            : different ? "conflict" : slot.status();
                            String ref = access.store(event.tenant(), "sp1.event", event.body());
                            changed(
                                    db.sp1.write(
                                            new Sp1Store.Sp1Receive(
                                                    event.tenant(),
                                                    event.source(),
                                                    event.epoch(),
                                                    event.id(),
                                                    event.type(),
                                                    event.external(),
                                                    event.revision(),
                                                    event.part(),
                                                    event.digest(),
                                                    event.fact(),
                                                    ref,
                                                    state,
                                                    System.currentTimeMillis())));
                            if (!active) return false;
                            if (different) {
                                freeze(event.tenant(), "conflict");
                                return false;
                            }
                            if (!"applied".equals(state)) {
                                if (!event.external().isEmpty())
                                    mark(event.tenant(), event.external(), "pending");
                                else freeze(event.tenant(), "checkpoint");
                            }
                            return slot == null;
                        });
        var receipt =
                db.transaction(
                        () -> {
                            var settings =
                                    db.access.read(new AccessStore.SpaceSettings(event.tenant()));
                            if (apply
                                    && event.epoch() == settings.mode_epoch()
                                    && "push".equals(settings.space_mode()))
                                drain(channel(event.tenant()), event.epoch());
                            return found(
                                    db.sp1.read(
                                            new Sp1Store.Sp1Receipt(
                                                    event.tenant(),
                                                    event.source(),
                                                    event.epoch(),
                                                    event.id())));
                        });
        if ("conflict".equals(receipt.status())) throw conflict();
        exchange.respond(
                "applied".equals(receipt.status()) ? 200 : 202,
                "application/json",
                Json.bytes(view(receipt)));
    }

    private void freeze(String tenant, String reason) {
        db.sp1.write(new Sp1Store.Sp1Freeze(reason, tenant));
    }

    private void mark(String tenant, String external, String reason) {
        db.sp1.write(new Sp1Store.Sp1Mark(reason, tenant, external));
    }

    void finish(Channel channel, long epoch, Batch batch) {
        long now = System.currentTimeMillis();
        int affected =
                db.sp1.write(
                        new Sp1Store.Sp1Finish(
                                now,
                                channel.tenant(),
                                channel.source(),
                                epoch,
                                batch.external(),
                                batch.revision()));
        if (affected == 0) throw conflict();
        var first = batch.parts().getFirst();
        String request = Secrets.hash(channel.source(), Long.toString(epoch), batch.external(),
                Long.toString(batch.revision()));
        access.audit(
                channel.tenant(),
                "sp1",
                batch.type(),
                request,
                first.fact_digest(),
                Map.of("revision", batch.revision(), "received", affected));
    }

    private void block(Channel channel, long epoch, Batch batch, String reason) {
        db.sp1.write(
                new Sp1Store.Sp1Block(
                        reason,
                        channel.tenant(),
                        channel.source(),
                        epoch,
                        batch.external(),
                        batch.revision()));
        if (batch.external().isEmpty()) freeze(channel.tenant(), reason);
        else mark(channel.tenant(), batch.external(), reason);
    }

    private void drain(Channel channel, long epoch) {
        var queue = pending(channel, epoch);
        String tenant = channel.tenant();
        if (queue.stream().anyMatch(Batch::conflict)) {
            freeze(tenant, "conflict");
            return;
        }
        var waiting = new HashSet<String>();
        for (var batch : queue) {
            if (batch.external().isEmpty()) continue;
            if (waiting.contains(batch.external()) || !apply(channel, batch)) {
                waiting.add(batch.external());
                block(channel, epoch, batch, "revision");
                continue;
            }
            finish(channel, epoch, batch);
            mark(tenant, batch.external(), null);
        }
        for (var batch : queue) {
            if (!batch.external().isEmpty()) continue;
            var data = payload(access, batch.parts().getFirst());
            long until = validUntil(channel, data);
            var st = db.access.read(new AccessStore.SpaceSettings(tenant));
            if (batch.revision() <= st.checkpoint_seq()) {
                finish(channel, epoch, batch);
                continue;
            }
            if (!waiting.isEmpty() || until <= System.currentTimeMillis() || !coverage(channel, data)) {
                block(channel, epoch, batch, "checkpoint");
                continue;
            }
            changed(
                    db.sp1.write(
                            new Sp1Store.Sp1Checkpoint(
                                    until, batch.revision(), tenant, epoch, batch.revision())));
            finish(channel, epoch, batch);
        }
    }

    long validUntil(Channel channel, JsonNode payload) {
        return Math.min(Db03Delivery.time(payload, "validUntil"),
                Math.addExact(Db03Delivery.time(payload, "asOf"), channel.maxAge()));
    }

    boolean coverage(Channel channel, JsonNode payload) {
        String tenant = channel.tenant();
        var items = payload.path("spaces");
        if (!integrity(payload, items)
                || items.size() != db.sp1.list(new Sp1Store.Sp1Spaces(tenant)).size()) return false;
        for (var item : items) {
            var space =
                    db.sp1.read(
                            new Sp1Store.Sp1ByExternal(
                                    tenant, item.path("externalSpaceId").textValue()));
            if (space == null
                    || space.source_gap() != null
                    || !space.space_id().equals(item.get("spaceId").textValue())
                    || !space.name().equals(item.get("name").textValue())
                    || "disabled".equals(space.state())
                            != "disabled".equals(item.get("state").textValue())
                    || space.source_rev() != item.get("revision").longValue()) return false;
            var people = DomainInput.object().putArray("members");
            for (var member : db.sp1.list(new Sp1Store.Sp1People(tenant, space.space_id())))
                people.addObject()
                        .put("issuer", member.issuer_key())
                        .put("subject", member.subject_key());
            if (!Secrets.digest(people).equals(item.get("digest").textValue())) return false;
        }
        return true;
    }

    String resolve(String tenant, JsonNode subject) {
        var current =
                db.access.read(
                        new AccessStore.IdentitySubject(
                                tenant,
                                subject.path("issuer").textValue(),
                                subject.path("subject").textValue()));
        return current == null
                        || current.active() != 1
                        || !access.knownHuman(tenant, current.member_id())
                ? null
                : current.member_id();
    }

    void reconcile(String tenant, String space, Set<String> desired) {
        var before = db.sp1.list(new Sp1Store.Sp1People(tenant, space));
        var remaining = new HashSet<>(desired);
        for (var row : before) {
            String id = row.member_id();
            if (!remaining.remove(id))
                changed(db.access.write(new AccessStore.SpaceRemove(tenant, space, id)));
        }
        for (String member : remaining)
            changed(db.access.write(new AccessStore.SpaceAdd(tenant, space, member)));
    }

    private boolean apply(Channel channel, Batch batch) {
        String tenant = channel.tenant();
        var current = db.sp1.read(new Sp1Store.Sp1ByExternal(tenant, batch.external()));
        var data = payload(access, batch.parts().getFirst());
        if (current == null && CREATE.equals(batch.type()) && batch.revision() == 1) {
            changed(
                    db.sp1.write(
                            new Sp1Store.Sp1Create(
                                    tenant,
                                    Database.id(),
                                    data.path("name").textValue(),
                                    batch.external())));
            return true;
        }
        if (current == null
                || current.source_rev() + 1 != batch.revision()
                || "disabled".equals(current.state())) return false;
        String id = current.space_id();
        String name = current.name();
        String state = current.state();
        if (ADD.equals(batch.type()) || MEMBERS_SNAPSHOT.equals(batch.type())) db.requireRecovery();
        switch (batch.type()) {
            case ADD, REMOVE -> {
                String member = resolve(tenant, data);
                if (member == null && ADD.equals(batch.type())) return false;
                if (member != null)
                    if (ADD.equals(batch.type()))
                        db.access.write(new AccessStore.SpaceAdd(tenant, id, member));
                    else db.access.write(new AccessStore.SpaceRemove(tenant, id, member));
            }
            case MEMBERS_SNAPSHOT -> {
                var people = snapshot(access, batch);
                if (people == null || people.isEmpty()) return false;
                var desired = new HashSet<String>();
                for (var subject : people) {
                    String member = resolve(tenant, subject);
                    if (member == null || !desired.add(member)) return false;
                }
                if (desired.size() * 2 < db.sp1.list(new Sp1Store.Sp1People(tenant, id)).size())
                    return false;
                reconcile(tenant, id, desired);
            }
            case UPDATE -> name = data.path("name").textValue();
            case DISABLE -> state = "disabled";
            default -> { return false; }
        }
        if ("active".equals(state)
                && db.access.read(new AccessStore.SpaceGet(tenant, id)).owner() == null)
            state = "unclaimed";
        changed(
                db.sp1.write(
                        new Sp1Store.Sp1Advance(
                                name, state, batch.revision(), tenant, id, current.source_rev())));
        return true;
    }
}
