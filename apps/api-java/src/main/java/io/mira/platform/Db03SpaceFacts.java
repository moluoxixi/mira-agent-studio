package io.mira.platform;

import static io.mira.platform.DomainInput.text;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.list;
import static io.mira.platform.protocol.Fields.only;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;

/** SP-1 carries explicit space facts only. It has no authority to set a local role. */
final class Db03SpaceFacts {
    static final String CHECKPOINT = "space.checkpoint";
    static final String SNAPSHOT = "space.members.snapshot";
    static final String ADD = "space.member.added";
    static final String REMOVE = "space.member.removed";
    static final String CREATE = "space.created";
    static final String DISABLE = "space.disabled";
    static final String UPDATE = "space.updated";

    record Event(String tenant, String source, long epoch, String id, String type,
            String external, long revision, long part, String digest, String fact, JsonNode body) {}

    record Batch(String external, long revision, String type, List<Sp1Store.Sp1ReceiptView> parts) {
        boolean conflict() {
            return parts.stream().anyMatch(row -> row.status().equals("conflict"));
        }
    }

    private Db03SpaceFacts() {}

    static Event validate(Db03Delivery.Proof proof, JsonNode body) {
        only(body, "contractVersion", "source", "tenantId", "modeEpoch", "eventId", "type",
                "externalSpaceId", "revision", "occurredAt", "payload");
        String type = choice(body, "type", CREATE, UPDATE, DISABLE, ADD, REMOVE, SNAPSHOT, CHECKPOINT);
        if (!"space/1".equals(Fields.string(body, "contractVersion"))
                || !proof.source().equals(Fields.string(body, "source"))
                || !proof.tenant().equals(Fields.id(body, "tenantId"))
                || Db03Delivery.time(body, "occurredAt") > System.currentTimeMillis() + 30_000)
            throw Failure.forbidden();
        String external = CHECKPOINT.equals(type) ? "" : Fields.id(body, "externalSpaceId");
        long revision = Fields.positive(body, "revision");
        var payload = body.path("payload");
        long part = 1;
        switch (type) {
            case CREATE, UPDATE -> {
                Fields.shape(payload, "name");
                text(payload, "name", 120);
                if (CREATE.equals(type) && revision != 1) throw Failure.invalid();
            }
            case DISABLE -> Fields.shape(payload);
            case ADD, REMOVE -> person(payload);
            case SNAPSHOT -> {
                Fields.shape(payload, "snapshotId", "throughRevision", "part", "parts", "count", "digest", "members");
                Fields.id(payload, "snapshotId");
                part = Fields.positive(payload, "part");
                long parts = Fields.positive(payload, "parts");
                if (part > parts || parts > 100 || Fields.positive(payload, "throughRevision") != revision)
                    throw Failure.invalid();
                for (var member : list(payload, "members", 5_000)) person(member);
                count(payload);
            }
            case CHECKPOINT -> {
                if (body.has("externalSpaceId")) throw Failure.invalid();
                only(payload, "asOf", "validUntil", "count", "digest", "spaces", "handover");
                if (payload.has("handover")) choice(payload, "handover", "push", "manual");
                long asOf = Db03Delivery.time(payload, "asOf");
                if (asOf > System.currentTimeMillis() + 30_000 || Db03Delivery.time(payload, "validUntil") <= asOf)
                    throw Failure.forbidden();
                var ids = new HashSet<String>();
                String previous = "";
                for (var item : list(payload, "spaces", 10_000)) {
                    Fields.shape(item, "externalSpaceId", "spaceId", "state", "name", "revision", "digest");
                    String key = Fields.id(item, "externalSpaceId");
                    if (previous.compareTo(key) >= 0 || !ids.add(Fields.id(item, "spaceId"))) throw Failure.invalid();
                    previous = key;
                    text(item, "name", 120);
                    choice(item, "state", "active", "disabled");
                    Fields.positive(item, "revision");
                    hash(item);
                }
                count(payload);
            }
            default -> throw Failure.invalid();
        }
        return new Event(proof.tenant(), proof.source(), Fields.positive(body, "modeEpoch"),
                Fields.id(body, "eventId"), type, external, revision, part, Secrets.digest(body),
                Secrets.hash(type, Secrets.digest(payload)), body);
    }

    private static void hash(JsonNode value) {
        if (!Fields.string(value, "digest").matches("[0-9a-f]{64}")) throw Failure.invalid();
    }

    private static void count(JsonNode value) {
        if (!value.path("count").isIntegralNumber() || !value.path("count").canConvertToInt()
                || value.path("count").intValue() < 0 || value.path("count").intValue() > 100_000)
            throw Failure.invalid();
        hash(value);
    }

    private static void person(JsonNode member) {
        Fields.shape(member, "issuer", "subject");
        text(member, "issuer", 512);
        text(member, "subject", 255);
    }

    static List<Batch> batches(List<Sp1Store.Sp1ReceiptView> rows) {
        var result = new ArrayList<Batch>();
        for (var row : rows) {
            String external = row.external_id();
            long revision = row.revision();
            if (result.isEmpty() || !external.equals(result.getLast().external())
                    || result.getLast().revision() != revision) {
                result.add(new Batch(external, revision, row.event_type(), new ArrayList<>()));
            }
            result.getLast().parts().add(row);
        }
        return result;
    }

    static boolean integrity(JsonNode payload, JsonNode entries) {
        return entries.size() == payload.get("count").intValue()
                && Secrets.digest(entries).equals(payload.get("digest").textValue());
    }

    static ObjectNode payload(Db03Access access, Sp1Store.Sp1ReceiptView row) {
        var event = access.load(row.tenant_id(), "sp1.event", row.content_id());
        if (!Secrets.digest(event).equals(row.digest())) throw Failure.unavailable();
        return (ObjectNode) event.get("payload");
    }

    static JsonNode snapshot(Db03Access access, Batch batch) {
        var joined = DomainInput.object().putArray("members");
        var seen = new HashSet<String>();
        var metadata = payload(access, batch.parts().getFirst());
        var expected = metadata.deepCopy().without(List.of("part", "members"));
        long previous = 0;
        for (var item : batch.parts()) {
            if (!item.event_type().equals(SNAPSHOT)) return null;
            long part = item.part();
            if (previous == part) continue;
            if (previous + 1 != part) return null;
            previous = part;
            var next = payload(access, item);
            if (!next.deepCopy().without(List.of("part", "members")).equals(expected)) return null;
            for (var member : next.get("members")) {
                if (!seen.add(Secrets.digest(member)) || seen.size() > metadata.get("count").intValue()) return null;
                joined.add(member);
            }
        }
        return previous == metadata.get("parts").longValue() && integrity(metadata, joined) ? joined : null;
    }
}
