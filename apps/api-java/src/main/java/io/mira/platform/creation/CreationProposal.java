package io.mira.platform.creation;

import static io.mira.platform.protocol.DomainInput.ids;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.expected;
import static io.mira.platform.protocol.Fields.only;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.agents.AgentBrief;
import io.mira.platform.assets.PlainText;
import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.core.Secrets;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;
import io.mira.platform.release.Agents;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.List;

final class CreationProposal {
    private CreationProposal() {}

    static final List<String> FIELDS = List.of("title", "prompt", "instructions");

    static ObjectNode goal(JsonNode in) {
        return object().put("goal", PlainText.require(text(in, "goal", 4096), 4096))
                .put("forbidden", PlainText.require(Fields.string(in, "forbidden"), 1024));
    }

    static ObjectNode initial(JsonNode in) {
        String kind = choice(in, "kind", "agent", "skill", "mcp");
        var state = goal(in).put("kind", kind);
        if ("mcp".equals(kind)) McpProposal.checkGoal(state);
        state.putArray("confirmed");
        state.putArray("rejected");
        if ("agent".equals(kind)) {
            Fields.shape(in, "requestId", "creationId", "kind", "goal", "forbidden", "draft");
            var draft = in.path("draft");
            Fields.shape(draft, "agentId", "draftId", "revision");
            state.putObject("draft")
                    .put("agentId", Fields.id(draft, "agentId"))
                    .put("draftId", Fields.id(draft, "draftId"))
                    .put("revision", expected(draft, "revision"));
        } else if ("skill".equals(kind) && in.has("skillDraft")) {
            Fields.shape(in, "requestId", "creationId", "kind", "goal", "forbidden", "skillDraft");
            state.set("skillDraft", SkillProposal.pin(in));
        } else Fields.shape(in, "requestId", "creationId", "kind", "goal", "forbidden");
        return state;
    }

    static ObjectNode stamp(Agents.CreationDraft base) {
        var config = base.config();
        String instruction =
                config.has("soul")
                        ? Secrets.digest(config.path("soul"))
                        : Secrets.hash(config.path("prompt").asText(""));
        return object().put("title", Secrets.hash(base.title()))
                .put("prompt", instruction)
                .put(
                        "instructions",
                        Secrets.hash(config.path("brief").path("instructions").asText()));
    }

    static String prompt(JsonNode state) {
        // The draft and earlier answers never leave the installation.
        if ("mcp".equals(state.path("kind").asText())) {
            McpProposal.checkGoal(state);
            return McpProposal.INSTRUCTION + goal(state);
        }
        return (state.has("skillDraft")
                        ? SkillProposal.INSTRUCTION
                        : state.has("focus")
                                ? "只返回含 instructions（交付说明）字符串的 JSON 对象。遵守禁止操作，不执行任务、不发送。\n"
                                : "仅返回 JSON，title 助手名称、prompt 职责和 instructions 交付说明均为字符串。未明确范围、时间、时区和口径放入 questions 字符串数组。"
                                        + "可选 samples [{question,contains}]、resources [{kind:skill|tool|soul|agent|knowledge,query,reason}] 与未确认的 requirements。"
                                        + "纯文本不推荐工具。禁止执行、发送、调度或提供资源编号。\n")
                + goal(state);
    }

    static ObjectNode parse(String answer) {
        try {
            return Json.object(answer.getBytes(StandardCharsets.UTF_8));
        } catch (IOException invalid) {
            throw Failure.invalid();
        }
    }

    record Suggestions(ObjectNode values, ObjectNode support) {}

    static Suggestions suggestions(ObjectNode data, ObjectNode state, Agents.CreationDraft base) {
        only(
                data,
                "title",
                "prompt",
                "instructions",
                "questions",
                "samples",
                "requirements",
                "resources");
        if (FIELDS.stream().noneMatch(data::has) || state.has("focus") && !data.has("instructions"))
            throw Failure.invalid();
        var support = data.deepCopy().remove(FIELDS);
        PlainText.require(support.toString(), 65536);
        if (support.has("questions")) {
            var questions = new HashSet<String>();
            for (var question : Fields.list(support, "questions", 12))
                if (!questions.add(AgentBrief.question(question))) throw Failure.invalid();
        }
        if (support.has("samples")) {
            for (var sample : Fields.list(support, "samples", 10)) {
                Fields.shape(sample, "question", "contains");
                PlainText.require(text(sample, "question", 5000), 5000);
                PlainText.require(text(sample, "contains", 500), 500);
            }
        }
        if (support.has("resources")) {
            for (var item : Fields.list(support, "resources", 10)) {
                Fields.shape(item, "kind", "query", "reason");
                choice(item, "kind", "agent", "soul", "skill", "tool", "knowledge");
                PlainText.require(text(item, "query", 200), 200);
                PlainText.require(text(item, "reason", 300), 300);
            }
        }
        if (support.has("requirements")) {
            var requirements = SkillRequirements.read(support.path("requirements"));
            if (requirements.confirmed()
                    || requirements.items().stream()
                            .anyMatch(
                                    item ->
                                            item.requiredSource() != null
                                                    || !"current".equals(item.scope())))
                throw Failure.invalid();
        }
        var result = object();
        for (String field : FIELDS) {
            if (!data.has(field)) continue;
            int limit = "title".equals(field) ? 100 : "instructions".equals(field) ? 2000 : 6000;
            String value = PlainText.require(text(data, field, limit), limit);
            if (ids(state, "rejected", 3).contains(field)) continue;
            if (state.has("focus")
                    ? !field.equals(state.path("focus").asText())
                    : ids(state, "confirmed", 3).contains(field)) continue;
            if ("prompt".equals(field) && base.config().has("soul")) continue;
            String before =
                    switch (field) {
                        case "title" -> base.title();
                        case "instructions" ->
                                base.config().path("brief").path("instructions").asText();
                        default -> base.config().path("prompt").asText();
                    };
            if (!value.equals(before)) result.put(field, value);
        }
        return new Suggestions(result, state.has("focus") ? object() : support);
    }

    record Decision(List<String> accepted, List<String> rejected) {
        boolean finished(JsonNode values) {
            return accepted.size() + rejected.size() == values.size();
        }
    }

    static Decision decision(JsonNode in, JsonNode values) {
        var accepted = ids(in, "accepted", 3);
        var rejected = ids(in, "rejected", 3);
        if (accepted.isEmpty() && rejected.isEmpty()) throw Failure.invalid();
        for (var key : accepted)
            if (rejected.contains(key) || !values.has(key)) throw Failure.invalid();
        for (var key : rejected) if (!values.has(key)) throw Failure.invalid();
        return new Decision(accepted, rejected);
    }
}
