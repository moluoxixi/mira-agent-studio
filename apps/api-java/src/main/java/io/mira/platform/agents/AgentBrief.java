package io.mira.platform.agents;

import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.list;
import static io.mira.platform.protocol.Fields.only;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.assets.PlainText;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.tools.Db03ToolPolicy;

import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

public final class AgentBrief {
    private AgentBrief() {}

    private static final Pattern LIMIT =
            Pattern.compile(
                    "禁止|不许|不得|不准|不要|不允许|不能|不可|严禁|杜绝|拒绝|勿|不(?:自动|直接|擅自|代为|提交|创建|生成|下单|发货|出库|采购|撤销)");
    private static final Pattern READ =
            Pattern.compile("(?:禁|不|勿|杜绝|拒绝)[^，。；,.!?;\\n]{0,6}(?:查|读取|访问)");
    private static final Pattern SCHEDULE = Pattern.compile("每天|每日|每周|每月|定时|按时|周期");

    public static String limits(String previous, String forbidden, String goal) {
        var lines = new LinkedHashSet<String>();
        for (var source : List.of(previous, forbidden)) {
            for (var line : source.split("\n")) if (!line.isBlank()) lines.add(line.strip());
        }
        for (var line : goal.split("[，。！？；,.!?;\\n]")) {
            var match = LIMIT.matcher(line);
            if (match.find()) lines.add(line.substring(match.start()).strip());
        }
        return PlainText.require(String.join("\n", lines), 1024);
    }

    public static List<String> required(String forbidden) {
        if (forbidden.isBlank()) return List.of();
        return READ.matcher(forbidden).find()
                ? List.of(
                        "stock.submit",
                        "stock.cancel",
                        "procurement.fulfill",
                        "stock.read",
                        "stock.receipt")
                : List.of("stock.submit", "stock.cancel", "procurement.fulfill");
    }

    public static void update(
            ObjectNode config,
            JsonNode state,
            JsonNode support,
            String creationId,
            long batch,
            String instructions) {
        var previous = config.path("brief");
        var before = previous.path("source");
        var goal = state.path("goal").asText();
        var forbidden =
                limits(previous.path("forbidden").asText(), state.path("forbidden").asText(), goal);
        var brief = config.putObject("brief");
        brief.putObject("source").put("creationId", creationId).put("batch", batch);
        brief.put(
                "instructions",
                instructions != null ? instructions : previous.path("instructions").asText());
        brief.put("forbidden", forbidden);
        var restrictions = new LinkedHashSet<String>();
        previous.path("restrictions").forEach(item -> restrictions.add(item.asText()));
        restrictions.addAll(required(forbidden));
        restrictions.forEach(brief.putArray("restrictions")::add);
        brief.put(
                "schedule",
                previous.path("schedule")
                        .asText(SCHEDULE.matcher(goal).find() ? "pending" : "manual"));
        if (previous.has("recipient")) brief.set("recipient", previous.path("recipient"));
        var questions = new LinkedHashSet<String>();
        previous.path("questions").forEach(item -> questions.add(item.asText()));
        if (!creationId.equals(before.path("creationId").asText())
                || batch != before.path("batch").asLong())
            support.path("questions").forEach(item -> questions.add(item.asText()));
        questions.forEach(brief.putArray("questions")::add);
    }

    public static String question(JsonNode value) {
        String line = PlainText.require(value.textValue(), 300);
        if (line.isBlank()) throw Failure.invalid();
        return line;
    }

    public static Set<String> restricted(JsonNode config) {
        var result = new HashSet<String>();
        for (var item : config.path("brief").path("restrictions")) {
            if (!item.isTextual()
                    || !result.add(Db03ToolPolicy.forAction(item.textValue()).action()))
                throw Failure.invalid();
        }
        return result;
    }

    static void validate(JsonNode config, boolean complete) {
        if (!config.has("brief")) return;
        var brief = config.path("brief");
        only(
                brief,
                "source",
                "instructions",
                "forbidden",
                "restrictions",
                "questions",
                "recipient",
                "schedule");
        var source = brief.path("source");
        Fields.shape(source, "creationId", "batch");
        Fields.id(source, "creationId");
        Fields.positive(source, "batch");
        PlainText.require(Fields.string(brief, "instructions"), 2000);
        var forbidden = PlainText.require(Fields.string(brief, "forbidden"), 1024);
        var schedule = choice(brief, "schedule", "pending", "manual");
        var questions = new HashSet<String>();
        for (var item : list(brief, "questions", 12))
            if (!questions.add(question(item))) throw Failure.invalid();
        if (!brief.path("restrictions").isArray()) throw Failure.invalid();
        var blocked = restricted(config);
        if (!blocked.containsAll(required(forbidden))) throw Failure.invalid();
        if (brief.has("recipient")) {
            var recipient = brief.path("recipient");
            Fields.shape(recipient, "actor", "epoch");
            Fields.id(recipient, "actor");
            Fields.positive(recipient, "epoch");
        }
        for (var tool : config.path("tools"))
            if (blocked.contains(tool.path("policy").path("action").asText())) throw restriction();
        if (complete && (!questions.isEmpty() || !"manual".equals(schedule)))
            throw new Failure(409, "CREATION_REVIEW_REQUIRED");
    }

    public static Failure restriction() {
        return new Failure(409, "CREATION_RESTRICTION");
    }

    public static void protect(JsonNode config, JsonNode previous, boolean trusted) {
        var brief = config.path("brief");
        if (previous == null || !previous.has("brief")) {
            if (!trusted && config.has("brief")) throw restriction();
            return;
        }
        var before = previous.path("brief");
        if (!config.has("brief")
                || !restricted(config).containsAll(restricted(previous))
                || !trusted
                        && (!before.path("source").equals(brief.path("source"))
                                || !before.path("forbidden").equals(brief.path("forbidden"))))
            throw restriction();
        var limits = List.of(brief.path("forbidden").asText().split("\n"));
        for (var line : before.path("forbidden").asText().split("\n"))
            if (!line.isEmpty() && !limits.contains(line)) throw restriction();
    }
}
