package io.mira.platform.content;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.assets.SkillPackage;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/** Check the same relative paths the package viewer follows. Code examples and external links are inert. */
final class SkillLinks {
    private static final Pattern LINK =
            Pattern.compile("!?\\[[^\\]\\n]{0,256}\\]\\(([^)\\n]{1,512})\\)");
    private static final Pattern FENCE = Pattern.compile("^(`{3,}|~{3,})");
    private static final Pattern CODE = Pattern.compile("`[^`]*`");

    private SkillLinks() {}

    static void validate(JsonNode data) {
        var names = new HashSet<String>();
        names.add("SKILL.md");
        for (var file : data.path("files")) names.add(Fields.string(file, "name"));
        check(names, "SKILL.md", Fields.string(data, "manifest"));
        for (var file : data.path("files")) {
            String path = Fields.string(file, "name");
            if (file.has("text") && path.matches("(?i).+\\.(md|txt)"))
                check(names, path, Fields.string(file, "text"));
        }
    }

    private static void check(Set<String> names, String from, String content) {
        String fence = null;
        for (String line : content.split("\\r?\\n")) {
            var boundary = FENCE.matcher(line.strip());
            if (boundary.find()) {
                if (fence == null) fence = boundary.group();
                else if (boundary.group().startsWith(fence)) fence = null;
                continue;
            }
            if (fence != null || line.startsWith("    ") || line.startsWith("\t")) continue;
            var matches = LINK.matcher(CODE.matcher(line).replaceAll(""));
            while (matches.find()) {
                String target = resolve(from, matches.group(1));
                if (target != null && !names.contains(target)) throw Failure.invalid();
            }
        }
    }

    private static String resolve(String from, String link) {
        String raw = link.split("[?#]", 2)[0].strip();
        if (raw.isEmpty() || raw.startsWith("/") || raw.matches("(?i)[a-z][a-z0-9+.-]*:.*"))
            return null;
        try {
            String decoded = URLDecoder.decode(raw.replace("+", "%2B"), StandardCharsets.UTF_8);
            var parts = new ArrayList<>(List.of(from.split("/")));
            parts.remove(parts.size() - 1);
            for (String part : decoded.split("/", -1)) {
                if (".".equals(part)) continue;
                if ("..".equals(part)) {
                    if (parts.isEmpty()) return null;
                    parts.remove(parts.size() - 1);
                } else parts.add(part);
            }
            String path = String.join("/", parts);
            return "SKILL.md".equals(path) ? path : SkillPackage.name(path);
        } catch (IllegalArgumentException | Failure ignored) {
            return null;
        }
    }
}
