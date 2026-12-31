package io.mira.platform.creation;

import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.Fields.list;
import static io.mira.platform.protocol.Fields.only;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;
import static io.mira.platform.protocol.Fields.string;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.assets.PlainText;
import io.mira.platform.assets.SkillPackage;
import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.content.Content;
import io.mira.platform.core.Secrets;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** Converts the supplier's text into inert, individually selectable edits to an author's own package. */
final class SkillProposal {
    private SkillProposal() {}

    private static final String MAIN = "SKILL.md";
    private static final String REQUIREMENTS = SkillRequirements.FILE;
    static final String INSTRUCTION =
            "仅返回技能提案 JSON，可含 manifest（含 name 和 description 的 SKILL.md 全文）、requirements（schemaVersion=1、vocabularyRevision=1、confirmed=false、items 数组）、files 数组。文件项为 {name,text}、{name,remove:true} 或 {name,from}，仅限 references、assets、examples、tests 下的 md、txt、csv。写明参考、示例、正常和缺失输入的合成用例及禁止动作，不生成执行命令或外部链接。\n";
    private static final Pattern UNSAFE =
            Pattern.compile(
                    "(?:https?|ftp|file|javascript|data):|</?(?:script|iframe|object|embed)\\b|\\$\\("
                            + "|(?:^|\\n)\\s*(?:#!|(?:curl|wget|sudo|bash|powershell|sh)\\s+)"
                            + "|(?:\\x60{3}|~~~)\\s*(?:shell|bash|sh|powershell)\\b",
                    Pattern.CASE_INSENSITIVE);

    static ObjectNode pin(JsonNode input) {
        var draft = input.path("skillDraft");
        shape(draft, "id", "revision", "digest");
        String sum = string(draft, "digest");
        if (!sum.matches("[a-f0-9]{64}")) throw Failure.invalid();
        return object().put("id", Fields.id(draft, "id"))
                .put("revision", positive(draft, "revision"))
                .put("digest", sum);
    }

    static boolean outdated(JsonNode state, Content.SkillDraft base) {
        var draft = state.path("skillDraft");
        return positive(draft, "revision") != base.revision()
                || !string(draft, "digest").equals(base.digest())
                || !"draft".equals(base.document().path("state").asText());
    }

    static void check(JsonNode input, Content.SkillDraft base) {
        if (positive(input, "draftRevision") != base.revision()
                || !string(input, "draftDigest").equals(base.digest())
                || !"draft".equals(base.document().path("state").asText())) throw conflict();
    }

    private static Map<String, JsonNode> tree(Content.SkillDraft base) {
        var files = new LinkedHashMap<String, JsonNode>();
        files.put(MAIN, base.document().path("manifest"));
        files.put(REQUIREMENTS, base.document().path("requirements"));
        for (var file : base.document().path("files")) files.put(string(file, "name"), file);
        return files;
    }

    static void remember(ObjectNode state, Content.SkillDraft base, Set<String> accepted) {
        var stamp = object();
        tree(base).forEach((path, value) -> stamp.put(path, Secrets.digest(value)));
        var kept = new LinkedHashSet<String>();
        state.path("preserved").forEach(path -> kept.add(path.asText()));
        kept.addAll(accepted);
        if (accepted.isEmpty() && state.has("skillStamp")) {
            var old = state.path("skillStamp");
            var paths = new LinkedHashSet<String>();
            old.fieldNames().forEachRemaining(paths::add);
            stamp.fieldNames().forEachRemaining(paths::add);
            for (String path : paths) if (!old.path(path).equals(stamp.path(path))) kept.add(path);
        }
        if (kept.size() > 256) throw conflict();
        kept.forEach(state.putArray("preserved")::add);
        state.set("skillStamp", stamp);
        state.putObject("skillDraft")
                .put("id", base.id())
                .put("revision", base.revision())
                .put("digest", base.digest());
    }

    private static String safe(String value, int limit) {
        PlainText.require(value, limit);
        if (UNSAFE.matcher(value).find()) throw Failure.invalid();
        return value;
    }

    private static String path(JsonNode file, String key) {
        String name = SkillPackage.name(string(file, key));
        if (!name.matches("(references|assets|examples|tests)/.+\\.(md|txt|csv)"))
            throw Failure.invalid();
        return safe(name, 200);
    }

    private final Set<String> seen = new LinkedHashSet<>();
    private final Set<String> blocked = new LinkedHashSet<>();
    private final ArrayNode result = JsonNodeFactory.instance.arrayNode();

    private boolean claim(String name) {
        if (!seen.add(name)) throw Failure.invalid();
        return !blocked.contains(name);
    }

    private ObjectNode edit(String path, String action, JsonNode old) {
        var item = result.addObject().put("path", path).put("action", action);
        if (old != null) item.put("beforeDigest", Secrets.digest(old));
        return item;
    }

    static ArrayNode changes(ObjectNode answer, ObjectNode state, Content.SkillDraft base) {
        return new SkillProposal().parse(answer, state, tree(base));
    }

    private ArrayNode parse(ObjectNode data, ObjectNode state, Map<String, JsonNode> old) {
        only(data, "manifest", "requirements", "files");
        state.path("preserved").forEach(path -> blocked.add(path.asText()));
        state.path("skipped").forEach(path -> blocked.add(path.asText()));
        if (data.has("manifest")) {
            String value = safe(text(data, "manifest", 65536), 65536);
            SkillPackage.validateFiles(object().put("manifest", value));
            if (claim(MAIN) && !value.equals(old.get(MAIN).asText()))
                edit(MAIN, "replace", old.get(MAIN)).put("text", value);
        }
        if (data.has("requirements")) {
            var declaration = data.path("requirements");
            safe(declaration.toString(), 32768);
            var requirements = SkillRequirements.read(declaration);
            if (requirements.confirmed()
                    || !new SkillRequirements(
                                    requirements.vocabularyRevision(), true, requirements.items())
                            .issues()
                            .isEmpty()) throw Failure.invalid();
            if (claim(REQUIREMENTS) && !declaration.equals(old.get(REQUIREMENTS)))
                edit(REQUIREMENTS, "replace", old.get(REQUIREMENTS))
                        .set("requirements", declaration);
        }
        if (data.has("files"))
            for (var file : list(data, "files", 64)) {
                String name = path(file, "name");
                boolean available = claim(name);
                if (file.has("from")) {
                    shape(file, "name", "from");
                    String from = path(file, "from");
                    if (!claim(from) || !available) continue;
                    if (old.containsKey(name)
                            || !old.containsKey(from)
                            || !old.get(from).has("text")) throw Failure.invalid();
                    edit(name, "rename", old.get(from)).put("from", from);
                } else if (file.has("remove")) {
                    shape(file, "name", "remove");
                    if (!Fields.bool(file, "remove")) throw Failure.invalid();
                    if (!available) continue;
                    if (!old.containsKey(name) || !old.get(name).has("text"))
                        throw Failure.invalid();
                    edit(name, "delete", old.get(name));
                } else {
                    shape(file, "name", "text");
                    String value = safe(text(file, "text", 12000), 12000);
                    if (!available) continue;
                    var prior = old.get(name);
                    if (prior == null || !value.equals(string(prior, "text")))
                        edit(name, prior == null ? "add" : "replace", prior).put("text", value);
                }
            }
        if (seen.isEmpty()) throw Failure.invalid();
        return result;
    }

    private static List<String> paths(
            JsonNode input, String key, Map<String, JsonNode> available, Set<String> chosen) {
        return list(input, key, 66).stream()
                .map(
                        value -> {
                            String path = value.textValue();
                            if (path == null || !available.containsKey(path) || !chosen.add(path))
                                throw Failure.invalid();
                            return path;
                        })
                .toList();
    }

    static boolean apply(
            Actor actor,
            Content content,
            JsonNode input,
            ObjectNode state,
            Content.SkillDraft base,
            ArrayNode proposals) {
        var available = new LinkedHashMap<String, JsonNode>();
        proposals.forEach(item -> available.put(string(item, "path"), item));
        var chosen = new LinkedHashSet<String>();
        var accepted = paths(input, "accepted", available, chosen);
        var rejected = paths(input, "rejected", available, chosen);
        if (chosen.isEmpty()) throw Failure.invalid();
        if (!accepted.isEmpty()) {
            var old = tree(base);
            var save =
                    object().put("id", base.id())
                            .put("expectedRevision", base.revision())
                            .put("requestId", Fields.id(input, "requestId"))
                            .put("title", string(base.document(), "title"));
            var files = save.putArray("files");
            var deleted = save.putArray("deleted");
            var kept = new LinkedHashSet<>(accepted);
            var requirements = old.get(REQUIREMENTS);
            var main = old.get(MAIN);
            for (String name : accepted) {
                var item = available.get(name);
                if (REQUIREMENTS.equals(name)) requirements = item.path("requirements");
                else if (MAIN.equals(name)) main = item.path("text");
                else
                    switch (string(item, "action")) {
                        case "delete" -> deleted.add(name);
                        case "rename" -> {
                            String from = string(item, "from");
                            deleted.add(from);
                            kept.add(from);
                            files.addObject()
                                    .put("name", name)
                                    .put("text", string(old.get(from), "text"));
                        }
                        default ->
                                files.addObject()
                                        .put("name", name)
                                        .put("text", string(item, "text"));
                    }
            }
            save.set("manifest", main);
            save.set(
                    "requirements", ((ObjectNode) requirements.deepCopy()).put("confirmed", false));
            remember(state, content.saveCreation(actor, save), kept);
        }
        var skipped =
                state.has("skipped")
                        ? (ArrayNode) state.path("skipped")
                        : state.putArray("skipped");
        rejected.forEach(skipped::add);
        return chosen.size() == available.size();
    }
}
