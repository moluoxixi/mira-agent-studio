package io.mira.platform.protocol;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

public final class Fields {
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{1,96}");
    private static final Pattern SECRET_NAME = Pattern.compile("[A-Z_][A-Z0-9_]{0,95}");
    private static final Pattern TOKEN = Pattern.compile("[!-~]+");

    private Fields() {}

    public static void only(JsonNode input, String... names) {
        if (!input.isObject()) throw Failure.invalid();
        var allowed = Set.of(names);
        input.fieldNames()
                .forEachRemaining(
                        key -> {
                            if (!allowed.contains(key) || input.path(key).isNull())
                                throw Failure.invalid();
                        });
    }

    public static long expected(JsonNode input) {
        return expected(input, "expectedRevision");
    }

    public static long expected(JsonNode input, String name) {
        var value = input.path(name);
        if (value.isIntegralNumber() && value.canConvertToLong() && value.longValue() == 0)
            return 0;
        return positive(input, name);
    }

    public static String choice(JsonNode input, String field, String... allowed) {
        String result = string(input, field);
        if (!Set.of(allowed).contains(result)) throw Failure.invalid();
        return result;
    }

    public static List<JsonNode> list(JsonNode input, String field, int max) {
        var values = input.path(field);
        if (!values.isArray() || values.size() > max) throw Failure.invalid();
        var result = new ArrayList<JsonNode>(values.size());
        values.forEach(result::add);
        return result;
    }

    public static void shape(JsonNode node, String... fields) {
        if (!node.isObject() || node.size() != fields.length) throw Failure.invalid();
        for (String key : fields) if (!node.hasNonNull(key)) throw Failure.invalid();
    }

    public static String string(JsonNode node, String key) {
        String text = node.path(key).textValue();
        if (text == null
                || text.indexOf(0) >= 0
                || text.codePoints().anyMatch(c -> c >= 0xd800 && c <= 0xdfff))
            throw Failure.invalid();
        return text;
    }

    public static String id(JsonNode node, String key) {
        String value = string(node, key);
        if (!ID.matcher(value).matches()) throw Failure.invalid();
        return value;
    }

    public static String envName(JsonNode node, String key) {
        String value = string(node, key);
        if (!SECRET_NAME.matcher(value).matches()) throw Failure.invalid();
        return value;
    }

    public static boolean token(String secret) {
        return secret != null && TOKEN.matcher(secret).matches();
    }

    public static boolean bool(JsonNode node, String key) {
        JsonNode value = node.path(key);
        if (!value.isBoolean()) throw Failure.invalid();
        return value.booleanValue();
    }

    public static long nonNegativeInteger(JsonNode input, String field) {
        var value = input.path(field);
        if (!value.isIntegralNumber()
                || !value.canConvertToLong()
                || value.longValue() < 0
                || value.longValue() > 9_007_199_254_740_991L) throw Failure.invalid();
        return value.longValue();
    }

    public static long positive(JsonNode node, String key) {
        JsonNode value = node.path(key);
        if (!value.isNumber()
                || !value.canConvertToExactIntegral()
                || !value.canConvertToLong()
                || value.longValue() < 1
                || value.longValue() > 9_007_199_254_740_991L) throw Failure.invalid();
        return value.longValue();
    }

    // Match the ECMAScript trim set used by the other backend, including NBSP and BOM.
    public static boolean white(char c) {
        return c == '\ufeff' || (c >= '\t' && c <= '\r') || Character.isSpaceChar(c);
    }

    public static String query(JsonNode node) {
        String query = string(node, "query");
        int from = 0, to = query.length();
        while (from < to && white(query.charAt(from))) from++;
        while (from < to && white(query.charAt(to - 1))) to--;
        if (from == to || query.codePointCount(from, to) > 5000) throw Failure.invalid();
        return query.substring(from, to);
    }
}
