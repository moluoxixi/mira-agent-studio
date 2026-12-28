package io.mira.platform.assets;

import static io.mira.platform.protocol.Fields.bool;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.expected;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.list;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;
import static io.mira.platform.protocol.Fields.string;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;
import io.mira.platform.tools.Db03ToolPolicy;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Declared conditions and server-proven supplies are independent. Never deserialize evidence from a
 * draft.
 */
public record SkillRequirements(
        long vocabularyRevision, boolean confirmed, List<Requirement> items) {
    public static final String FILE = "MIRA-REQUIREMENTS.json";

    public record Source(String installation, String serviceId) {}

    public record Input(String name, String source, String requirementId, String output) {}

    public record Output(String name, String unit, String meaning) {}

    public record Requirement(
            String id,
            long version,
            String action,
            String effect,
            String object,
            String grain,
            String scope,
            long freshnessSeconds,
            long count,
            boolean required,
            boolean allowManual,
            List<Input> inputs,
            List<Output> outputs,
            Set<String> forbidden,
            Source requiredSource) {}

    public record Issue(String id, boolean required, String code, String field) {
        Issue(Requirement row, String code) {
            this(row.id(), row.required(), code, null);
        }
    }

    public record Conversion(
            String field,
            String productId,
            String from,
            String to,
            String approvalId,
            long revision,
            long numerator,
            long denominator) {}

    public record Evidence(
            Source tool,
            String action,
            String effect,
            boolean manualConfirmed,
            String scope,
            long vocabularyRevision,
            String object,
            String grain,
            long ageSeconds,
            long count,
            List<String> inputs,
            List<Output> outputs,
            String productId,
            List<Conversion> conversions) {}

    private static String label(JsonNode node, String field) {
        String value = string(node, field);
        if (value.length() > 96
                || !value.isEmpty()
                        && (Fields.white(value.charAt(0))
                                || Fields.white(value.charAt(value.length() - 1)))
                || value.chars().anyMatch(c -> c < 32 || c == 127)) throw Failure.invalid();
        return value;
    }

    private static String field(JsonNode node, String key) {
        String value = string(node, key);
        if (!value.matches("[A-Za-z][A-Za-z0-9_]{0,47}")) throw Failure.invalid();
        return value;
    }

    private static Requirement parse(JsonNode row) {
        String[] names = {
            "id",
            "version",
            "action",
            "effect",
            "object",
            "grain",
            "scope",
            "freshnessSeconds",
            "count",
            "required",
            "allowManual",
            "inputs",
            "outputs",
            "forbidden"
        };
        Source pinned = null;
        if (row.has("requiredSource")) {
            names = java.util.Arrays.copyOf(names, names.length + 1);
            names[names.length - 1] = "requiredSource";
            var pin = row.path("requiredSource");
            shape(pin, "installation", "serviceId");
            pinned = new Source(id(pin, "installation"), id(pin, "serviceId"));
            if (!pinned.serviceId().matches("[a-z][a-z0-9_-]{1,47}")) throw Failure.invalid();
        }
        shape(row, names);
        var policy = Db03ToolPolicy.forAction(string(row, "action"));
        String effect = choice(row, "effect", "read", "write");
        long freshness = expected(row, "freshnessSeconds");
        long count = positive(row, "count");
        if (!policy.effect().equals(effect) || freshness > 31_536_000 || count > 1_000_000)
            throw Failure.invalid();
        var inputs = new ArrayList<Input>();
        var outputs = new ArrayList<Output>();
        var fields = new HashSet<String>();
        for (var input : list(row, "inputs", 12)) {
            String name = field(input, "name");
            if (!fields.add(name)) throw Failure.invalid();
            String source = choice(input, "source", "user", "context", "requirement");
            if ("requirement".equals(source)) {
                shape(input, "name", "source", "requirementId", "output");
                inputs.add(
                        new Input(
                                name, source, id(input, "requirementId"), field(input, "output")));
            } else {
                shape(input, "name", "source");
                inputs.add(new Input(name, source, null, null));
            }
        }
        fields.clear();
        for (var output : list(row, "outputs", 24)) {
            shape(output, "name", "unit", "meaning");
            String name = field(output, "name");
            if (!fields.add(name)) throw Failure.invalid();
            outputs.add(new Output(name, label(output, "unit"), label(output, "meaning")));
        }
        var forbidden = new HashSet<String>();
        for (var value : list(row, "forbidden", 3)) {
            if (!value.isTextual()
                    || !"write".equals(Db03ToolPolicy.forAction(value.asText()).effect())
                    || !forbidden.add(value.asText())) throw Failure.invalid();
        }
        return new Requirement(
                id(row, "id"),
                positive(row, "version"),
                policy.action(),
                effect,
                label(row, "object"),
                label(row, "grain"),
                id(row, "scope"),
                freshness,
                count,
                bool(row, "required"),
                bool(row, "allowManual"),
                List.copyOf(inputs),
                List.copyOf(outputs),
                Set.copyOf(forbidden),
                pinned);
    }

    public static SkillRequirements read(JsonNode node) {
        shape(node, "schemaVersion", "vocabularyRevision", "confirmed", "items");
        byte[] bytes = Json.bytes(node);
        if (positive(node, "schemaVersion") != 1 || bytes.length > 32768) throw Failure.invalid();
        PlainText.require(new String(bytes, StandardCharsets.UTF_8), 32768);
        var items = new ArrayList<Requirement>();
        var ids = new HashSet<String>();
        for (var data : list(node, "items", 16)) {
            var row = parse(data);
            if (!ids.add(row.id())) throw Failure.invalid();
            items.add(row);
        }
        return new SkillRequirements(
                positive(node, "vocabularyRevision"), bool(node, "confirmed"), List.copyOf(items));
    }

    public List<Issue> issues() {
        var issues = new ArrayList<Issue>();
        if (!confirmed) issues.add(new Issue("", true, "unconfirmed", null));
        var byId = new HashMap<String, Requirement>();
        var forbidden = new HashSet<String>();
        for (var item : items) {
            byId.put(item.id(), item);
            forbidden.addAll(item.forbidden());
        }
        var walking = new HashSet<String>();
        var done = new HashSet<String>();
        for (var item : items) check(item, byId, forbidden, walking, done, issues);
        return List.copyOf(issues);
    }

    private static void check(
            Requirement row,
            Map<String, Requirement> byId,
            Set<String> banned,
            Set<String> walking,
            Set<String> done,
            List<Issue> issues) {
        if (done.contains(row.id())) return;
        if (!walking.add(row.id())) {
            issues.add(new Issue(row, "cycle"));
            return;
        }
        if (row.object().isEmpty()
                || row.grain().isEmpty()
                || row.outputs().isEmpty()
                || row.outputs().stream()
                        .anyMatch(o -> o.unit().isEmpty() || o.meaning().isEmpty()))
            issues.add(new Issue(row, "definition"));
        if (banned.contains(row.action())) issues.add(new Issue(row, "forbidden"));
        if (row.allowManual()
                && (row.freshnessSeconds() == 0
                        || "write".equals(row.effect())
                        || row.requiredSource() != null)) issues.add(new Issue(row, "manual"));
        if (row.inputs().isEmpty()) issues.add(new Issue(row, "input"));
        for (var input : row.inputs()) {
            if (!"requirement".equals(input.source())) continue;
            var upstream = byId.get(input.requirementId());
            if (upstream == null
                    || row.required() && !upstream.required()
                    || upstream.outputs().stream().noneMatch(o -> o.name().equals(input.output())))
                issues.add(new Issue(row.id(), row.required(), "input", input.name()));
            else check(upstream, byId, banned, walking, done, issues);
        }
        walking.remove(row.id());
        done.add(row.id());
    }

    private static boolean converted(Evidence source, String field, String from, String to) {
        if (source.productId() == null || source.productId().isEmpty()) return false;
        var matches =
                source.conversions().stream()
                        .filter(
                                c ->
                                        field.equals(c.field())
                                                && source.productId().equals(c.productId())
                                                && from.equals(c.from())
                                                && to.equals(c.to()))
                        .toList();
        if (matches.size() != 1) return false;
        var c = matches.getFirst();
        return c.approvalId() != null
                && !c.approvalId().isEmpty()
                && c.revision() > 0
                && c.numerator() > 0
                && c.denominator() > 0;
    }

    public String mismatch(Requirement row, String space, Evidence source) {
        if (source == null) return "missing";
        if (!space.equals(source.scope())
                || !"current".equals(row.scope()) && !row.scope().equals(space)) return "scope";
        if (source.vocabularyRevision() != vocabularyRevision) return "vocabulary";
        if (source.tool() == null) {
            if (!row.allowManual()
                    || !source.manualConfirmed()
                    || row.freshnessSeconds() == 0
                    || !"read".equals(row.effect())
                    || row.requiredSource() != null) return "manual";
        } else {
            if (row.requiredSource() != null && !row.requiredSource().equals(source.tool()))
                return "source";
            if (!row.action().equals(source.action()) || !row.effect().equals(source.effect()))
                return "action";
        }
        if (!row.object().equals(source.object()) || !row.grain().equals(source.grain()))
            return "grain";
        if (source.ageSeconds() < 0 || source.ageSeconds() > row.freshnessSeconds())
            return "freshness";
        if (source.count() < row.count()) return "count";
        if (source.inputs().size() != row.inputs().size()
                || !new HashSet<>(source.inputs())
                        .containsAll(row.inputs().stream().map(Input::name).toList()))
            return "input";
        for (var output : row.outputs()) {
            var fields =
                    source.outputs().stream().filter(f -> f.name().equals(output.name())).toList();
            if (fields.size() != 1) return "output";
            var field = fields.getFirst();
            if (!output.meaning().equals(field.meaning())) return "meaning";
            if (!output.unit().equals(field.unit())
                    && !converted(source, field.name(), field.unit(), output.unit())) return "unit";
        }
        return null;
    }

    public List<Issue> match(String space, Map<String, Evidence> sources) {
        var result = new ArrayList<>(issues());
        for (var row : items) {
            String code = mismatch(row, space, sources.get(row.id()));
            if (code != null) result.add(new Issue(row, code));
        }
        return List.copyOf(result);
    }
}
