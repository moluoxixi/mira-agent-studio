package io.mira.platform.agents;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.assets.PlainText;
import io.mira.platform.protocol.Failure;

import java.util.HashSet;
import java.util.Set;

/** Drafts may be incomplete. An executable snapshot always has a pinned model and an explicit mode. */
public final class AgentSpec {
    private static final Set<String> FIELDS =
            Set.of(
                    "prompt",
                    "soul",
                    "execution",
                    "delivery",
                    "environmentId",
                    "brief",
                    "model",
                    "skills",
                    "tools",
                    "collaborators",
                    "knowledgeRevision");
    private static final Set<String> MODES = Set.of("answer", "auto", "flow");
    private AgentSpec() {}

    public static void validate(JsonNode config, boolean complete) {
        if (!config.isObject() || config.has("soul") && config.has("prompt")) throw Failure.invalid();
        config.fieldNames().forEachRemaining(key -> {
            if (!FIELDS.contains(key) || config.path(key).isNull()) throw Failure.invalid();
        });
        AgentBrief.validate(config, complete);
        if (complete && (!config.has("model") || !config.has("environmentId") || !config.has("execution")
                || !config.has("delivery") || !config.has("soul") && config.path("prompt").asText().isBlank()))
            throw new Failure(409, "INCOMPLETE_DRAFT");
        if (config.has("prompt")) PlainText.require(config.path("prompt").textValue(), 6000);
        if (config.has("model")) binding(config.get("model"));
        if (config.has("soul")) binding(config.get("soul"));
        if (config.has("environmentId")) id(config, "environmentId");
        if (config.has("execution") && !MODES.contains(config.path("execution").asText())) throw Failure.invalid();
        if (config.has("delivery") && !Set.of("whole", "stream").contains(config.path("delivery").asText())) throw Failure.invalid();
        if (config.has("knowledgeRevision")) positive(config.path("knowledgeRevision"));
        ToolBinding.validateAll(config.path("tools"));
        for (String field : Set.of("skills", "collaborators")) {
            if (!config.has(field)) continue;
            var items = config.path(field);
            if (!items.isArray() || items.size() > (field.equals("collaborators") ? 2 : 32)) throw Failure.invalid();
            var seen = new HashSet<String>();
            for (var item : items) {
                String name;
                if (field.equals("skills")) {
                    binding(item);
                    name = id(item, "id");
                } else {
                    if (!item.isObject() || item.size() != (item.has("inventory") ? 5 : 4)
                            || item.has("inventory") && !item.path("inventory").isBoolean()) throw Failure.invalid();
                    name = id(item, "agentId");
                    id(item, "basisId");
                    positive(item.path("version"));
                    if (!item.path("required").isBoolean()) throw Failure.invalid();
                }
                if (!seen.add(name)) throw Failure.invalid();
            }
        }
    }

    private static void binding(JsonNode value) {
        if (!value.isObject() || value.size() != 2) throw Failure.invalid();
        id(value, "id");
        positive(value.path("version"));
    }

    private static void positive(JsonNode node) {
        if (!node.isIntegralNumber() || !node.canConvertToLong() || node.longValue() < 1
                || node.longValue() > 9007199254740991L) throw Failure.invalid();
    }

    private static String id(JsonNode node, String field) {
        String value = node.path(field).textValue();
        if (value == null || !value.matches("[a-zA-Z0-9_-]{1,96}")) throw Failure.invalid();
        return value;
    }
}
