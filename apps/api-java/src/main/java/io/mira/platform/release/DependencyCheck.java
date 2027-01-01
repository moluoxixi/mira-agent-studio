package io.mira.platform.release;

import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.space;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.agents.ToolBinding;
import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.core.Secrets;
import io.mira.platform.enterprise.MatchingEvidence;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

/** A ticket discloses the selected business contract, never the original goal or input values. */
public final class DependencyCheck {
    private DependencyCheck() {}

    public static boolean eligible(JsonNode gap) {
        return gap.path("requestable").asBoolean()
                && Set.of("skill", "tool", "service").contains(gap.path("expectedKind").asText());
    }

    public static JsonNode matched(JsonNode plan, String key, String kind) {
        for (var gap : plan.path("gaps")) {
            if (!eligible(gap)
                    || !key.equals(gap.path("requirementId").asText())
                    || !kind.equals(gap.path("expectedKind").asText())) continue;
            for (var row : plan.path("requirements").path("items"))
                if (key.equals(row.path("id").asText())) return row;
        }
        throw conflict();
    }

    public static ObjectNode projection(JsonNode row) {
        var result = object();
        for (String field :
                new String[] {
                    "action",
                    "effect",
                    "scope",
                    "object",
                    "grain",
                    "count",
                    "freshnessSeconds",
                    "outputs",
                    "forbidden",
                    "requiredSource"
                }) if (row.has(field)) result.set(field, row.path(field));
        var inputs = result.putArray("inputs");
        var example = result.putObject("example");
        for (var parameter : row.path("inputs")) {
            String name = parameter.path("name").asText();
            inputs.add(name);
            example.put(name, "sample_" + inputs.size());
        }
        return result;
    }

    public static String scopeDigest(JsonNode plan, JsonNode item) {
        return Secrets.digest(
                JsonNodeFactory.instance
                        .arrayNode()
                        .add(plan.path("requirementRevision"))
                        .add(plan.path("requirements").path("vocabularyRevision"))
                        .add(item));
    }

    public static JsonNode reference(JsonNode ref, String kind) {
        Fields.id(ref, "id");
        Fields.positive(ref, "version");
        if ("skill".equals(kind)) {
            Fields.shape(ref, "kind", "id", "version");
            if (!"skill".equals(ref.path("kind").asText())) throw Failure.invalid();
        } else {
            Fields.shape(ref, "kind", "id", "version", "serviceId", "serviceVersion");
            if (!"tool".equals(ref.path("kind").asText())) throw Failure.invalid();
            Fields.id(ref, "serviceId");
            Fields.positive(ref, "serviceVersion");
        }
        return ref;
    }

    public record Review(JsonNode ref, ObjectNode description, ObjectNode service, JsonNode tool) {
        public ObjectNode key() {
            var result = object();
            result.set("ref", ref);
            result.set("digest", description.path("definition").path("digest"));
            if (service != null) result.set("serviceDigest", service.path("digest"));
            return result;
        }
    }

    public static Review reviewed(JsonNode ref, ObjectNode description, ObjectNode service) {
        if (!"published".equals(service.path("state").asText())
                || !service.path("serviceId").equals(ref.path("serviceId"))
                || service.path("version").asLong() != ref.path("serviceVersion").asLong())
            throw Failure.invisible();
        for (var tool : service.path("tools")) {
            if (tool.path("name").equals(ref.path("id"))
                    && tool.path("toolVersion").asLong() == ref.path("version").asLong()
                    && tool.path("definitionDigest")
                            .equals(description.path("definition").path("digest")))
                return new Review(ref, description, service, tool);
        }
        throw Failure.invisible();
    }

    private static boolean sameRequirement(
            SkillRequirements.Requirement row, SkillRequirements.Requirement expected) {
        return row.action().equals(expected.action())
                && row.effect().equals(expected.effect())
                && row.object().equals(expected.object())
                && row.grain().equals(expected.grain())
                && row.scope().equals(expected.scope())
                && row.freshnessSeconds() == expected.freshnessSeconds()
                && row.count() == expected.count()
                && row.required() == expected.required()
                && row.allowManual() == expected.allowManual()
                && row.inputs().equals(expected.inputs())
                && row.outputs().equals(expected.outputs())
                && row.forbidden().equals(expected.forbidden())
                && java.util.Objects.equals(row.requiredSource(), expected.requiredSource());
    }

    public static void skill(
            SkillRequirements expected, String key, SkillRequirements returned, JsonNode config) {
        if (expected.vocabularyRevision() != returned.vocabularyRevision()
                || returned.issues().stream().anyMatch(SkillRequirements.Issue::required))
            throw conflict();
        var target =
                expected.items().stream()
                        .filter(item -> key.equals(item.id()))
                        .findFirst()
                        .orElseThrow(DomainInput::conflict);
        if (returned.items().stream().noneMatch(item -> sameRequirement(item, target)))
            throw conflict();
        for (var row : returned.items()) {
            if (expected.items().stream().noneMatch(item -> sameRequirement(row, item)))
                throw conflict();
            for (var existing : config.path("tools"))
                if (row.forbidden().contains(existing.path("policy").path("action").asText()))
                    throw conflict();
        }
    }

    public static ObjectNode binding(
            Actor actor, SkillRequirements requirements, JsonNode item, Review proof) {
        if (!proof.service.path("canBind").asBoolean()) throw Failure.invisible();
        String key = item.path("id").asText();
        var tool = proof.tool;
        var service = proof.service;
        var evidence =
                MatchingEvidence.read(
                        space(actor),
                        tool.path("installation").asText(),
                        service.path("serviceId").asText(),
                        tool);
        if (evidence == null
                || requirements.match(space(actor), Map.of(key, evidence)).stream()
                        .anyMatch(issue -> issue.id().isEmpty() || key.equals(issue.id())))
            throw conflict();

        var binding =
                object().put("scope", space(actor))
                        .put(
                                "purpose",
                                item.path("object").asText() + " · " + item.path("grain").asText());
        for (var field :
                new String[] {
                    "name",
                    "installation",
                    "toolVersion",
                    "definitionDigest",
                    "routeRevision",
                    "routeDigest",
                    "grantRevision",
                    "policy",
                    "parameters"
                }) binding.set(field, tool.path(field));
        binding.set("serviceId", service.path("serviceId"));
        binding.set("version", service.path("version"));
        binding.set("serviceDigest", service.path("digest"));
        binding.putArray("required").add(tool.path("evidence"));
        var fields = binding.putArray("fields");
        var approved = new LinkedHashSet<String>();
        for (var field : tool.path("fields")) approved.add(field.path("name").asText());
        var selected = new LinkedHashSet<String>();
        for (var field : item.path("outputs")) selected.add(field.path("name").asText());
        if (!approved.containsAll(selected)
                || "write".equals(item.path("effect").asText())
                        && !selected.containsAll(Set.of("operationId", "status", "revision")))
            throw conflict();
        selected.forEach(fields::add);
        var banned = new LinkedHashSet<String>();
        for (var row : requirements.items()) banned.addAll(row.forbidden());
        banned.forEach(binding.putArray("forbidden")::add);
        try {
            ToolBinding.validate(binding);
        } catch (Failure invalid) {
            throw conflict();
        }
        return binding;
    }
}
