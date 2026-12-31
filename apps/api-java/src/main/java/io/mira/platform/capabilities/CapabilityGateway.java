package io.mira.platform.capabilities;

import static io.mira.platform.capabilities.CapabilityEvents.Fact;
import static io.mira.platform.capabilities.CapabilityEvents.Source;
import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.list;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.enterprise.EnterpriseGateway;
import io.mira.platform.onboarding.Onboarding;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Only the installed gateway can supply this stream. Its projection never authorizes a user. */
final class CapabilityGateway {
    private final Database db;
    private final Access access;
    private final Enterprise enterprise;
    private final CapabilitiesStore store;

    CapabilityGateway(Database db, Access access, Enterprise enterprise) {
        this.db = db;
        this.access = access;
        this.enterprise = enterprise;
        this.store = new CapabilitiesStore(db);
    }

    private static final int EVENT_PAGE_SIZE = 50;
    private static final int LOOKUP_BATCH_SIZE = 50;

    private String installation(EnterpriseGateway endpoint) {
        return Secrets.hash(
                "gateway", access.config().installationId(), endpoint.origin(), endpoint.client());
    }

    private long guard(Actor a) {
        access.require(a, "capabilities.describe");
        access.require(a, "enterprise.read");
        access.require(a, "onboarding.readResult");
        return access.member(a, space(a));
    }

    private static String token(JsonNode node, String field) {
        String result = Fields.id(node, field);
        if (result.length() != 43) throw Failure.malformed();
        return result;
    }

    private static Fact fact(
            Source source, String service, long revision, JsonNode tool, String digest) {
        String id = tool == null ? service : Fields.id(tool, "name");
        long version = tool == null ? revision : Fields.positive(tool, "toolVersion");
        return new Fact(
                source,
                tool == null ? "service" : "tool",
                id,
                version,
                source.space(),
                "gateway",
                service,
                revision,
                tool == null ? id : DomainInput.text(tool, "title", 256),
                digest);
    }

    private void deliver(Source origin, String client, long expected, JsonNode event) {
        Fields.shape(
                event,
                "tenant",
                "installation",
                "space",
                "sourceEpoch",
                "sequence",
                "eventId",
                "serviceId",
                "version",
                "digest",
                "state",
                "occurredAt",
                "tools");
        if (!origin.tenant().equals(Fields.id(event, "tenant"))
                || !client.equals(Fields.id(event, "installation"))
                || !origin.space().equals(Fields.id(event, "space"))
                || !origin.epoch().equals(token(event, "sourceEpoch"))
                || Fields.positive(event, "sequence") != expected) throw Failure.mismatch();
        String eventId = token(event, "eventId");
        String digest = Secrets.digest(event);
        var prior =
                store.read(
                        new CapabilitiesStore.CapabilityReceipt(
                                origin.tenant(), origin.installation(), origin.space(), expected));
        if (prior != null) {
            if (!origin.epoch().equals(prior.source_epoch())
                    || !prior.event_id().equals(eventId)
                    || !prior.digest().equals(digest)) throw Failure.mismatch();
            return;
        }
        String service = Fields.id(event, "serviceId");
        long version = Fields.positive(event, "version");
        long occurred = Fields.positive(event, "occurredAt");
        boolean active = "published".equals(choice(event, "state", "published", "retired"));
        fact(origin, service, version, null, token(event, "digest"))
                .write(db, active, false, occurred);
        var names = new HashSet<String>();
        for (var tool : list(event, "tools", 8)) {
            Fields.shape(tool, "name", "title", "toolVersion", "definitionDigest");
            if (!names.add(Fields.id(tool, "name"))) throw Failure.mismatch();
            fact(origin, service, version, tool, token(tool, "definitionDigest"))
                    .write(db, active, false, occurred);
        }
        if (names.isEmpty()) throw Failure.malformed();
        changed(
                store.write(
                        new CapabilitiesStore.CapabilityReceive(
                                origin.tenant(),
                                origin.installation(),
                                origin.space(),
                                origin.epoch(),
                                expected,
                                eventId,
                                digest)));
    }

    boolean sync(Actor a) {
        var endpoint = enterprise.requireEndpoint(a.tenant());
        String issuer = installation(endpoint);
        var request =
                db.transaction(
                        () -> {
                            long epoch = guard(a);
                            var head =
                                    store.read(
                                            new CapabilitiesStore.CapabilityHead(
                                                    a.tenant(), issuer, a.space()));
                            var context =
                                    endpoint.context(a)
                                            .put("op", "events")
                                            .put("identityEpoch", a.identityEpoch())
                                            .put("membershipEpoch", epoch);
                            var input =
                                    context.putObject("input")
                                            .put("after", head == null ? 0 : head.sequence());
                            if (head != null) input.put("sourceEpoch", head.source_epoch());
                            return context;
                        });
        var page = endpoint.post("onboarding", Json.bytes(request));
        return db.transaction(
                () -> {
                    if (guard(a) != request.path("membershipEpoch").longValue())
                        throw Failure.forbidden();
                    Fields.shape(page, "sourceEpoch", "events", "more");
                    String epoch = token(page, "sourceEpoch");
                    var input = request.path("input");
                    if (input.has("sourceEpoch")
                            && !epoch.equals(input.path("sourceEpoch").asText()))
                        throw Failure.mismatch();
                    var source = new Source(a.tenant(), issuer, epoch, a.space());
                    long after = input.path("after").longValue();
                    var events = list(page, "events", EVENT_PAGE_SIZE);
                    boolean more = Fields.bool(page, "more");
                    if (more && events.size() != EVENT_PAGE_SIZE) throw Failure.mismatch();
                    for (var event : events) {
                        after++;
                        deliver(source, endpoint.client(), after, event);
                    }
                    return more;
                });
    }

    ObjectNode describe(Actor a, JsonNode ref, boolean lookupOnly) {
        boolean tool = "tool".equals(ref.path("kind").asText());
        String service = Fields.id(ref, tool ? "serviceId" : "id");
        long revision = Fields.positive(ref, tool ? "serviceVersion" : "version");
        String issuer = installation(enterprise.requireEndpoint(a.tenant()));
        long epoch = db.transaction(() -> guard(a));
        if (!lookupOnly) {
            try {
                sync(a);
            } catch (Failure e) {
                // Delayed delivery does not block an exact read from G. Never trust an old projection
                // on its own.
                if (e.status != 503 && e.status != 504) throw e;
            }
        }
        var input = object().put("serviceId", service).put("version", revision);
        var response =
                (JsonNode)
                        new Onboarding(db, access, enterprise)
                                .handle(a, "onboarding.readResult", input);
        return db.transaction(
                () -> {
                    if (guard(a) != epoch) throw Failure.forbidden();
                    return result(a, ref, response, source(a, issuer));
                });
    }

    private Source source(Actor a, String issuer) {
        var head = store.read(new CapabilitiesStore.CapabilityHead(a.tenant(), issuer, a.space()));
        return new Source(
                a.tenant(), issuer, head == null ? "pending" : head.source_epoch(), a.space());
    }

    private ObjectNode result(Actor a, JsonNode ref, JsonNode response, Source source) {
        boolean tool = "tool".equals(ref.path("kind").asText());
        String service = Fields.id(ref, tool ? "serviceId" : "id");
        long revision = Fields.positive(ref, tool ? "serviceVersion" : "version");
        if (!"published".equals(Fields.string(response, "state"))
                || !service.equals(Fields.id(response, "serviceId"))
                || revision != Fields.positive(response, "version")) throw Failure.mismatch();
        var root = fact(source, service, revision, null, token(response, "digest"));
        if (!tool) return root.summary(db, ref, "gateway", false, false, false);
        for (var item : list(response, "tools", 8)) {
            if (!Fields.id(item, "name").equals(Fields.id(ref, "id"))
                    || Fields.positive(item, "toolVersion") != Fields.positive(ref, "version"))
                continue;
            var fact = fact(source, service, revision, item, token(item, "definitionDigest"));
            boolean bind =
                    Fields.bool(response, "canBind")
                            && access.config().capabilities().contains("release")
                            && access.permissions(a).contains("agents.save");
            var result = fact.summary(db, ref, "gateway", bind, !bind, false);
            String title = DomainInput.text(item, "title", 256);
            var definition = (ObjectNode) result.path("definition");
            definition
                    .put("title", title)
                    .put("action", DomainInput.text(item, "action", 96))
                    .put("effect", choice(item, "effect", "read", "write"));
            var fields = definition.putArray("fields");
            var names = new HashSet<String>();
            for (var field : list(item, "fields", 24)) {
                String name = Fields.id(field, "name");
                if (!names.add(name)) throw Failure.malformed();
                fields.add(name);
            }
            if (names.isEmpty()) throw Failure.malformed();
            ((ObjectNode) result.path("description")).put("title", title);
            return result;
        }
        throw Failure.invisible();
    }

    private record Address(String serviceId, long version) {
        static Address of(JsonNode value) {
            return new Address(Fields.id(value, "serviceId"), Fields.positive(value, "version"));
        }
    }

    Map<String, ObjectNode> lookup(Actor a, List<ObjectNode> refs) {
        var endpoint = enterprise.requireEndpoint(a.tenant());
        var groups = new LinkedHashMap<Address, List<ObjectNode>>();
        for (var ref : refs) {
            var key =
                    switch (Fields.string(ref, "kind")) {
                        case "service" ->
                                new Address(Fields.id(ref, "id"), Fields.positive(ref, "version"));
                        case "tool" ->
                                new Address(
                                        Fields.id(ref, "serviceId"),
                                        Fields.positive(ref, "serviceVersion"));
                        default -> throw Failure.invalid();
                    };
            groups.computeIfAbsent(key, k -> new ArrayList<>()).add(ref);
        }
        var results = new HashMap<String, ObjectNode>();
        long epoch = db.transaction(() -> guard(a));
        var keys = List.copyOf(groups.keySet());
        for (int i = 0; i < keys.size(); i += LOOKUP_BATCH_SIZE) {
            var batch = keys.subList(i, Math.min(keys.size(), i + LOOKUP_BATCH_SIZE));
            var request =
                    endpoint.context(a)
                            .put("op", "lookup")
                            .put("identityEpoch", a.identityEpoch())
                            .put("membershipEpoch", epoch);
            var references = request.putObject("input").putArray("references");
            for (var key : batch)
                references
                        .addObject()
                        .put("serviceId", key.serviceId())
                        .put("version", key.version());
            var response = endpoint.post("onboarding", Json.bytes(request));
            db.transaction(
                    () -> {
                        if (guard(a) != epoch) throw Failure.forbidden();
                        Fields.shape(response, "items");
                        var pending = new HashSet<>(batch);
                        var source = source(a, installation(endpoint));
                        for (var item : list(response, "items", batch.size())) {
                            var key = Address.of(item);
                            if (!pending.remove(key)) throw Failure.mismatch();
                            for (var ref : groups.get(key)) {
                                var view = result(a, ref, item, source);
                                results.put(Fields.id(view, "capabilityId"), view);
                            }
                        }
                        return null;
                    });
        }
        return results;
    }
}
