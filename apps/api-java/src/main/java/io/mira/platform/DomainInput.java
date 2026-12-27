package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Contract checks common to DB03 resource commands. The actor and space are never client fields. */
final class DomainInput {
    private DomainInput() {}

    static String space(Db03Actor actor) {
        if (actor.space() == null || actor.space().isBlank()) throw Failure.forbidden();
        return actor.space();
    }

    static void only(JsonNode input, String... names) {
        if (!input.isObject()) throw Failure.invalid();
        var allowed = Set.of(names);
        input.fieldNames().forEachRemaining(key -> {
            if (!allowed.contains(key) || input.path(key).isNull()) throw Failure.invalid();
        });
    }

    static void write(JsonNode input, String... names) {
        Fields.id(input, "requestId");
        var allowed = new HashSet<>(List.of(names));
        allowed.add("requestId");
        allowed.add("expectedRevision");
        only(input, allowed.toArray(String[]::new));
        expected(input);
    }

    static long expected(JsonNode input) {
        return expected(input, "expectedRevision");
    }

    static long expected(JsonNode input, String name) {
        var value = input.path(name);
        if (value.isIntegralNumber() && value.canConvertToLong() && value.longValue() == 0) return 0;
        return Fields.positive(input, name);
    }

    static long revision(JsonNode input, long actual) {
        if (actual != expected(input)) throw conflict();
        return actual + 1;
    }

    static Failure conflict() {
        return new Failure(409, "REVISION_CONFLICT");
    }

    static void changed(int affected) {
        if (affected != 1) throw conflict();
    }

    static Database.Row found(Database.Row row) {
        if (row == null) throw Failure.invisible();
        return row;
    }

    static String text(JsonNode input, String field, int max) {
        String result = Fields.string(input, field);
        if (result.isBlank() || result.length() > max) throw Failure.invalid();
        return result;
    }

    static String choice(JsonNode input, String field, String... allowed) {
        String result = Fields.string(input, field);
        if (!Set.of(allowed).contains(result)) throw Failure.invalid();
        return result;
    }

    static List<JsonNode> list(JsonNode input, String field, int max) {
        var values = input.path(field);
        if (!values.isArray() || values.size() > max) throw Failure.invalid();
        var result = new ArrayList<JsonNode>(values.size());
        values.forEach(result::add);
        return result;
    }

    static List<String> ids(JsonNode input, String key, int max) {
        var ids = new ArrayList<String>();
        var seen = new HashSet<String>();
        for (var value : list(input, key, max)) {
            var id = Fields.id(object().set("id", value), "id");
            if (!seen.add(id)) throw Failure.invalid();
            ids.add(id);
        }
        return ids;
    }

    static ObjectNode object() {
        return JsonNodeFactory.instance.objectNode();
    }
}
