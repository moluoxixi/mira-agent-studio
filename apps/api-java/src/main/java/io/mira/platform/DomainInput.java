package io.mira.platform;

import static io.mira.platform.protocol.Fields.expected;
import static io.mira.platform.protocol.Fields.list;
import static io.mira.platform.protocol.Fields.only;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;

/** Contract checks common to DB03 resource commands. The actor and space are never client fields. */
final class DomainInput {
    private DomainInput() {}

    static String space(Db03Actor actor) {
        if (actor.space() == null || actor.space().isBlank()) throw Failure.forbidden();
        return actor.space();
    }

    static void write(JsonNode input, String... names) {
        Fields.id(input, "requestId");
        var allowed = new HashSet<>(List.of(names));
        allowed.add("requestId");
        allowed.add("expectedRevision");
        only(input, allowed.toArray(String[]::new));
        expected(input);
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

    static <T> T found(T row) {
        if (row == null) throw Failure.invisible();
        return row;
    }

    static String text(JsonNode input, String field, int max) {
        String result = Fields.string(input, field);
        if (result.isBlank() || result.length() > max) throw Failure.invalid();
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
