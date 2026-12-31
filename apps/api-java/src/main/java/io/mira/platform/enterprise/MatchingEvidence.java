package io.mira.platform.enterprise;

import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.Fields.expected;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.list;
import static io.mira.platform.protocol.Fields.positive;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.SequencedSet;

/** Accept only the authorized service projection, never a draft's claim about what a tool provides. */
public final class MatchingEvidence {
    private MatchingEvidence() {}

    private static SequencedSet<String> names(JsonNode tool, String key, int limit) {
        var names = new LinkedHashSet<String>();
        for (var row : list(tool, key, limit))
            if (!names.add(id(row, "name"))) throw Failure.mismatch();
        if (names.isEmpty()) throw Failure.mismatch();
        return names;
    }

    public static SkillRequirements.Evidence read(
            String space, String installation, String serviceId, JsonNode tool) {
        if (!tool.has("business")
                || !installation.equals(tool.path("installation").asText())
                || !"stock.read".equals(tool.path("action").asText())
                || !"read".equals(tool.path("effect").asText())) return null;
        var data = tool.path("business");
        Fields.only(
                data,
                "object",
                "grain",
                "vocabularyRevision",
                "ageSeconds",
                "count",
                "pageSize",
                "complete",
                "costE8",
                "basis",
                "outputs",
                "productId",
                "conversions");
        if (!Fields.bool(data, "complete")) return null;
        var fields = names(tool, "fields", 24);
        var outputs = new ArrayList<SkillRequirements.Output>();
        for (var item : list(data, "outputs", 24)) {
            Fields.shape(item, "name", "meaning", "unit");
            String name = id(item, "name");
            if (!fields.remove(name)) throw Failure.mismatch();
            outputs.add(
                    new SkillRequirements.Output(
                            name, text(item, "unit", 96), text(item, "meaning", 96)));
        }
        long count = positive(data, "count");
        if (outputs.isEmpty()
                || count > 100000
                || positive(data, "pageSize") > 100
                || expected(data, "costE8") > 1_000_000_000) throw Failure.mismatch();
        String product = data.has("productId") ? id(data, "productId") : null;
        var conversions = new ArrayList<SkillRequirements.Conversion>();
        if (data.has("conversions"))
            for (var row : list(data, "conversions", 24)) {
                Fields.shape(
                        row,
                        "field",
                        "productId",
                        "from",
                        "to",
                        "approvalId",
                        "revision",
                        "numerator",
                        "denominator");
                String field = id(row, "field");
                String from = text(row, "from", 96);
                String to = text(row, "to", 96);
                if (product == null
                        || !product.equals(id(row, "productId"))
                        || from.equals(to)
                        || outputs.stream()
                                .noneMatch(
                                        out -> field.equals(out.name()) && from.equals(out.unit())))
                    throw Failure.mismatch();
                conversions.add(
                        new SkillRequirements.Conversion(
                                field,
                                product,
                                from,
                                to,
                                id(row, "approvalId"),
                                positive(row, "revision"),
                                positive(row, "numerator"),
                                positive(row, "denominator")));
            }
        return new SkillRequirements.Evidence(
                new SkillRequirements.Source(installation, serviceId),
                "stock.read",
                "read",
                false,
                space,
                positive(data, "vocabularyRevision"),
                text(data, "object", 96),
                text(data, "grain", 96),
                expected(data, "ageSeconds"),
                count,
                List.copyOf(names(tool, "parameters", 12)),
                List.copyOf(outputs),
                product,
                List.copyOf(conversions));
    }
}
