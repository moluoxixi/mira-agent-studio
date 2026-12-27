package io.mira.platform.assets;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Failure;

import org.yaml.snakeyaml.LoaderOptions;
import org.yaml.snakeyaml.Yaml;
import org.yaml.snakeyaml.constructor.SafeConstructor;
import org.yaml.snakeyaml.error.YAMLException;
import org.yaml.snakeyaml.events.Event;

import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.Base64;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Pattern;

/** The package is immutable after publishing. Only direct reference text enters a run. */
public final class SkillPackage {
    private static final Pattern CREDENTIAL = Pattern.compile(
            "-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\\beyJ[\\w-]{6,}\\.[\\w-]+\\.[\\w-]+"
                    + "|\\bbearer\\s+[\\w.~/+-]{12,}|\\bsk-[\\w-]{16,}"
                    + "|\\b(?:api[_-]?key|access[_-]?token|client[_-]?secret)[\"']?\\s*[:=]\\s*[\"']?[\\w.~/+-]{10,}",
            Pattern.CASE_INSENSITIVE);
    private static final Set<String> RESERVED = Set.of("__macosx", "node_modules", "__pycache__", "skill.md");
    private static final Pattern REFERENCE = Pattern.compile("(?i)(references|assets)/[^/]+\\.(txt|md|csv)");

    private SkillPackage() {}

    public record Published(String slug, String description, String context) {}

    public static String plain(String value, int limit) {
        if (value == null || value.length() > limit || value.indexOf(0) >= 0
                || value.codePoints().anyMatch(c -> c >= 0xd800 && c <= 0xdfff)
                || CREDENTIAL.matcher(value).find()) throw Failure.invalid();
        return value;
    }

    private static String name(String value) {
        plain(value, 200);
        String[] path = value.split("/", -1);
        if (path.length > 12 || value.matches("(?s).*[\\\\:\\x00-\\x1f\\x7f].*")) throw Failure.invalid();
        for (String part : path) {
            if (part.isBlank() || !part.equals(part.strip()) || part.startsWith(".") || part.endsWith(".")
                    || RESERVED.contains(part.toLowerCase(Locale.ROOT))) throw Failure.invalid();
        }
        return value;
    }

    public static byte[] bytes(JsonNode file) {
        if (!file.isObject() || !file.has("name")) throw Failure.invalid();
        if (file.size() == 2 && !file.has("encoding")) {
            return plain(file.path("text").textValue(), 262144).getBytes(StandardCharsets.UTF_8);
        }
        String data = file.path("data").textValue();
        if (file.size() != 3 || !"base64".equals(file.path("encoding").textValue())
                || data == null || data.length() > 349528) throw Failure.invalid();
        try {
            byte[] decoded = Base64.getDecoder().decode(data);
            if (!data.equals(Base64.getEncoder().encodeToString(decoded))
                    || CREDENTIAL.matcher(new String(decoded, StandardCharsets.UTF_8)).find()) throw Failure.invalid();
            return decoded;
        } catch (IllegalArgumentException ex) {
            throw Failure.invalid();
        }
    }

    public static ObjectNode merge(
            JsonNode before, String manifest, List<? extends JsonNode> updates, List<String> deletes) {
        if (plain(manifest, 65536).getBytes(StandardCharsets.UTF_8).length > 65536
                || updates.size() > 64 || deletes.size() > 64) throw Failure.invalid();
        var files = new TreeMap<String, JsonNode>();
        if (before != null) for (var file : before.path("files")) files.put(name(file.path("name").textValue()), file);
        var touched = new HashSet<String>();
        for (String path : deletes) {
            if (!touched.add(name(path)) || files.remove(path) == null) throw Failure.invalid();
        }
        for (var file : updates) {
            String path = name(file.path("name").textValue());
            if (!touched.add(path)) throw Failure.invalid();
            files.put(path, file);
        }
        if (files.size() > 64) throw Failure.invalid();
        var paths = new HashSet<String>();
        for (String path : files.keySet()) {
            if (!paths.add(Normalizer.normalize(path, Normalizer.Form.NFC).toLowerCase(Locale.ROOT))) throw Failure.invalid();
        }
        for (String path : paths) {
            for (int i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
                if (paths.contains(path.substring(0, i))) throw Failure.invalid();
            }
        }
        var result = JsonNodeFactory.instance.objectNode().put("manifest", manifest);
        var list = result.putArray("files");
        int size = 0;
        for (var file : files.values()) {
            int length = bytes(file).length;
            size += length;
            if (length > 262144 || size > 393216) throw Failure.invalid();
            list.add(file.deepCopy());
        }
        return result;
    }

    public static Published publish(JsonNode draft) {
        String raw = draft.path("manifest").asText().strip().replace("\r\n", "\n");
        int split = raw.indexOf("\n---\n", 4);
        if (!raw.startsWith("---\n") || split < 5 || split - 4 > 8192) throw Failure.invalid();
        String body = raw.substring(split + 5).strip();
        if (body.isBlank() || body.length() > 8000) throw Failure.invalid();
        var header = metadata(raw.substring(4, split));
        if (!(header.get("name") instanceof String slug) || slug.strip().length() > 64
                || !slug.strip().matches("[a-z0-9]+(-[a-z0-9]+)*")
                || !(header.get("description") instanceof String description) || description.isBlank()
                || description.strip().length() > 1024) throw Failure.invalid();
        var context = new StringBuilder(body);
        int count = 0, total = 0;
        for (var file : draft.path("files")) {
            String path = file.path("name").asText();
            if (file.has("encoding") || !REFERENCE.matcher(path).matches()) continue;
            String text = file.path("text").asText();
            total += text.length();
            if (++count > 12 || path.length() > 140 || text.isBlank() || text.length() > 12000 || total > 16000)
                throw Failure.invalid();
            context.append("\n\n").append(path).append('\n').append(text);
        }
        return new Published(slug.strip(), description.strip(), context.toString());
    }

    private static Map<?, ?> metadata(String raw) {
        var options = new LoaderOptions();
        options.setAllowDuplicateKeys(false);
        options.setMaxAliasesForCollections(0);
        options.setNestingDepthLimit(16);
        options.setCodePointLimit(8192);
        var yaml = new Yaml(new SafeConstructor(options));
        try {
            for (var event : yaml.parse(new StringReader(raw))) {
                if (event.is(Event.ID.Alias)) throw Failure.invalid();
            }
            if (!(yaml.load(raw) instanceof Map<?, ?> header)) throw Failure.invalid();
            return header;
        } catch (YAMLException ex) {
            throw Failure.invalid();
        }
    }
}
