package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.protocol.Fields;

import java.util.List;

/** Reads a specific draft or release and resolves its bound instructions under the caller's rights. */
record AgentContent(Db03Access access, Db03Content content, Db03Enterprise enterprise) {
    ObjectNode config(Db03Actor a, Projections.AgentContent row) {
        return access.content(a, "agent", row.content_id());
    }

    static Db03Model.Binding binding(String source, String agent, JsonNode config) {
        var model = config.path("model");
        return new Db03Model.Binding(source, agent, Fields.id(model, "id"), Fields.positive(model, "version"));
    }

    String instructions(Db03Actor a, String source, JsonNode config) {
        String soul =
                config.has("soul")
                        ? content.soulContext(a, source, config.path("soul"))
                        : config.path("prompt").asText();
        var prompt = new StringBuilder(soul);
        List<SkillRequirements.Evidence> supplies =
                config.path("skills").isEmpty() || enterprise == null
                        ? List.of()
                        : enterprise.supplies(a, source, config.path("tools"));
        for (var skill : config.path("skills"))
            prompt.append("\n\n").append(content.skillContext(a, source, skill, config, supplies));
        var brief = config.path("brief");
        if (!brief.path("instructions").asText().isEmpty())
            prompt.append("\n\n交付说明：").append(brief.path("instructions").asText());
        if (!brief.path("forbidden").asText().isEmpty())
            prompt.append("\n禁止操作：").append(brief.path("forbidden").asText());
        return prompt.toString();
    }
}
