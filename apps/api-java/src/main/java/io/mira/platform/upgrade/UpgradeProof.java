package io.mira.platform.upgrade;

import static io.mira.platform.core.Secrets.digest;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.Fields.id;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.agents.ToolBinding;
import io.mira.platform.capabilities.Capabilities;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.release.Agents;
import io.mira.platform.upgrade.UpgradeStore.UpgradeOptionsView;

import java.util.Map;
import java.util.Set;

/** Proofs are valid only for this check, never as a substitute for later authorization. */
record UpgradeProof(Map<String, ObjectNode> descriptions, Map<String, JsonNode> services) {
    static ObjectNode key(UpgradeOptionsView row) {
        String stamp =
                digest(
                        JsonNodeFactory.instance
                                .arrayNode()
                                .add(row.event_id())
                                .add(row.agent_id())
                                .add(row.version())
                                .add(row.source_id())
                                .add(row.target_id())
                                .add(row.digest())
                                .add(row.next_version())
                                .add(row.edits())
                                .add(row.modified()));
        return object().put("eventId", row.event_id())
                .put("agentId", row.agent_id())
                .put("version", row.version())
                .put("sourceId", row.source_id())
                .put("targetId", row.target_id())
                .put("stamp", stamp);
    }

    static ObjectNode ref(UpgradeOptionsView row, boolean target) {
        var result =
                object().put("kind", row.kind())
                        .put("id", row.resource_id())
                        .put("version", target ? row.target_version() : row.source_version());
        if ("tool".equals(row.kind()))
            result.put("serviceId", row.reference_id())
                    .put("serviceVersion", target ? row.target_ref() : row.source_ref());
        return result;
    }

    private record Tool(JsonNode service, JsonNode item) {}

    private record Change(Tool before, Tool after, String difference) {}

    private static boolean matchesVersion(JsonNode actual, long expected) {
        return Fields.isSafeInteger(actual) && actual.longValue() == expected;
    }

    private Tool read(UpgradeOptionsView row, boolean target) {
        long version = target ? row.target_ref() : row.source_ref();
        var service = found(services.get(row.reference_id() + "/" + version));
        if (!"published".equals(service.path("state").asText())
                || !matchesVersion(service.path("version"), version)
                || !service.path("canBind").asBoolean()) throw Failure.invisible();
        var description = found(descriptions.get(target ? row.target_id() : row.source_id()));
        for (var item : service.path("tools")) {
            if (!row.resource_id().equals(item.path("name").asText())
                    || !(target ? row.target_digest() : row.source_digest())
                            .equals(item.path("definitionDigest").asText())) continue;
            if (!description.path("access").path("bind").asBoolean()
                    || !description
                            .path("definition")
                            .path("digest")
                            .equals(item.path("definitionDigest"))
                    || !matchesVersion(item.path("toolVersion"),
                            target ? row.target_version() : row.source_version()))
                throw Failure.invisible();
            return new Tool(service, item);
        }
        throw Failure.invisible();
    }

    private static JsonNode terms(JsonNode tool, JsonNode baseline) {
        if (!(tool.path("business") instanceof ObjectNode evidence))
            return JsonNodeFactory.instance.nullNode();
        var result = evidence.deepCopy();
        var outputs = result.putArray("outputs");
        for (var row : evidence.path("outputs")) {
            for (var allowed : baseline.path("fields"))
                if (allowed.path("name").equals(row.path("name"))) outputs.add(row);
        }
        return result;
    }

    private Change change(UpgradeOptionsView row) {
        var before = read(row, false);
        var after = read(row, true);
        var prev = before.item;
        var next = after.item;
        if (!prev.path("approvalRevision").equals(next.path("approvalRevision"))
                || !prev.path("grantRevision").equals(next.path("grantRevision"))
                || !prev.path("installation").equals(next.path("installation"))
                || !before.service.path("connectionId").equals(after.service.path("connectionId"))
                || row.source_version() > row.target_version()
                || row.source_ref() >= row.target_ref()
                || !row.asset_id()
                        .equals(
                                before.service.path("digest").asText()
                                        + "-"
                                        + prev.path("definitionDigest").asText()))
            throw Failure.invisible();
        long oldRoute = Fields.positive(prev, "routeRevision");
        long newRoute = Fields.positive(next, "routeRevision");
        if (!prev.path("operation").equals(next.path("operation"))
                || oldRoute > newRoute
                || oldRoute == newRoute
                        && !prev.path("routeDigest").equals(next.path("routeDigest")))
            return new Change(before, after, "route");
        for (String field : Set.of("policy", "evidence", "action", "effect", "quantityLimit"))
            if (!prev.path(field).equals(next.path(field)))
                return new Change(before, after, "policy");
        if (!prev.path("parameters").equals(next.path("parameters")))
            return new Change(before, after, "fields");
        for (var field : prev.path("fields")) {
            boolean present = false;
            for (var other : next.path("fields"))
                if (other.path("name").equals(field.path("name"))
                        && other.path("type").equals(field.path("type"))) present = true;
            if (!present) return new Change(before, after, "fields");
        }
        if (!terms(prev, prev).equals(terms(next, prev)))
            return new Change(before, after, "definition");
        return new Change(before, after, "compatible");
    }

    public ObjectNode inspect(
            Actor a,
            UpgradeOptionsView row,
            Capabilities capabilities,
            Agents agents,
            Map<String, ObjectNode> cache) {
        var result =
                object().put("title", row.title())
                        .put("kind", row.kind())
                        .put("resourceId", row.resource_id())
                        .put("from", row.source_version())
                        .put("to", row.target_version());
        result.set("key", key(row));
        if ("tool".equals(row.kind())) {
            var change = change(row);
            var service =
                    result.putObject("service")
                            .put("id", row.reference_id())
                            .put("from", row.source_ref())
                            .put("to", row.target_ref())
                            .put("effect", change.after.item.path("effect").asText());
            var fields = service.putArray("fields");
            for (var field : change.before.item.path("fields")) fields.add(field.path("name"));
            return result.put("difference", change.difference);
        }
        if (!Set.of("skill", "soul", "knowledge").contains(row.kind())) throw Failure.invisible();
        for (boolean target : new boolean[] {false, true}) {
            String key = target ? row.target_id() : row.source_id();
            var summary = cache.computeIfAbsent(key, id -> capabilities.local(a, ref(row, target)));
            if (!summary.path("access").path("bind").asBoolean()
                    || !key.equals(summary.path("capabilityId").asText())
                    || !(target ? row.target_digest() : row.source_digest())
                            .equals(summary.path("definition").path("digest").asText()))
                throw Failure.invisible();
        }
        if ("skill".equals(row.kind())) {
            var pin = object().put("id", row.resource_id());
            var old = agents.dependencySkill(a, pin.put("version", row.source_version()));
            if (!old.equals(agents.dependencySkill(a, pin.put("version", row.target_version()))))
                return result.put("difference", "definition");
        }
        return result.put("difference", "compatible");
    }

    // Preserve the original field and input limits, purpose, evidence requirements and
    // prohibitions.
    ObjectNode replace(Actor a, UpgradeOptionsView row, ObjectNode config) {
        if ("tool".equals(row.kind())) {
            var change = change(row);
            if (!"compatible".equals(change.difference)
                    || !(config.path("tools") instanceof ArrayNode tools)) throw conflict();
            ToolBinding.validateAll(tools);
            if (!(ToolBinding.find(config, row.asset_id()) instanceof ObjectNode old))
                throw conflict();
            var prev = change.before.item;
            var next = change.after.item;
            if (!old.path("installation").equals(prev.path("installation"))
                    || !space(a).equals(old.path("scope").asText())
                    || !row.reference_id().equals(id(old, "serviceId"))
                    || !row.resource_id().equals(id(old, "name"))
                    || !matchesVersion(next.path("grantRevision"), old.path("grantRevision").longValue())
                    || !old.path("routeDigest").equals(prev.path("routeDigest"))
                    || !matchesVersion(old.path("version"), row.source_ref())
                    || !matchesVersion(old.path("toolVersion"), row.source_version())
                    || !matchesVersion(prev.path("routeRevision"), old.path("routeRevision").longValue())
                    || !matchesVersion(prev.path("policy").path("revision"),
                            old.path("policy").path("revision").longValue())
                    || !old.path("policy").path("action").equals(prev.path("action")))
                throw conflict();
            old.put("version", row.target_ref());
            old.set("serviceDigest", change.after.service.path("digest"));
            for (String field :
                    Set.of("toolVersion", "definitionDigest", "routeRevision", "routeDigest"))
                old.set(field, next.path(field));
            ToolBinding.validateAll(tools);
        } else if ("knowledge".equals(row.kind())) {
            if (!matchesVersion(config.path("knowledgeRevision"), row.source_version())) throw conflict();
            config.put("knowledgeRevision", row.target_version());
        } else {
            var candidates =
                    "soul".equals(row.kind())
                            ? JsonNodeFactory.instance.arrayNode().add(config.path("soul"))
                            : config.path("skills");
            int matches = 0;
            for (var pin : candidates) {
                if (pin instanceof ObjectNode found
                        && row.resource_id().equals(id(pin, "id"))
                        && matchesVersion(pin.path("version"), row.source_version())) {
                    found.put("version", row.target_version());
                    matches++;
                }
            }
            if (matches != 1) throw conflict();
        }
        return config;
    }
}
