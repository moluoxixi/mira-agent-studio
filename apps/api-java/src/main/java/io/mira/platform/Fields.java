package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.regex.Pattern;

final class Fields {
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{1,96}");
    private static final Pattern LOCAL = Pattern.compile("[a-z0-9_-]{1,64}");
    private static final Pattern SECRET_NAME = Pattern.compile("[A-Z_][A-Z0-9_]{0,95}");
    private static final Pattern TOKEN = Pattern.compile("[!-~]+");

    private Fields() {}

    static void shape(JsonNode node, String... fields) {
        if (!node.isObject() || node.size() != fields.length) throw Failure.invalid();
        for (String key : fields) if (!node.hasNonNull(key)) throw Failure.invalid();
    }

    static String string(JsonNode node, String key) {
        String text = node.path(key).textValue();
        if (text == null
                || text.indexOf(0) >= 0
                || text.codePoints().anyMatch(c -> c >= 0xd800 && c <= 0xdfff))
            throw Failure.invalid();
        return text;
    }

    static String id(JsonNode node, String key) {
        String value = string(node, key);
        if (!ID.matcher(value).matches()) throw Failure.invalid();
        return value;
    }

    static String local(JsonNode node, String key) {
        String value = string(node, key);
        if (!LOCAL.matcher(value).matches()) throw Failure.invalid();
        return value;
    }

    static String envName(JsonNode node, String key) {
        String value = string(node, key);
        if (!SECRET_NAME.matcher(value).matches()) throw Failure.invalid();
        return value;
    }

    static boolean token(String secret) {
        return secret != null && TOKEN.matcher(secret).matches();
    }

    static boolean bool(JsonNode node, String key) {
        JsonNode value = node.path(key);
        if (!value.isBoolean()) throw Failure.invalid();
        return value.booleanValue();
    }

    static long positive(JsonNode node, String key) {
        JsonNode value = node.path(key);
        if (!value.isNumber()
                || !value.canConvertToExactIntegral()
                || !value.canConvertToLong()
                || value.longValue() < 1
                || value.longValue() > 9_007_199_254_740_991L) throw Failure.invalid();
        return value.longValue();
    }

    // Match the ECMAScript trim set used by the other backend, including NBSP and BOM.
    static boolean white(char c) {
        return c == '\ufeff' || (c >= '\t' && c <= '\r') || Character.isSpaceChar(c);
    }

    static String query(JsonNode node) {
        String query = string(node, "query");
        int from = 0, to = query.length();
        while (from < to && white(query.charAt(from))) from++;
        while (from < to && white(query.charAt(to - 1))) to--;
        if (from == to || query.codePointCount(from, to) > 5000) throw Failure.invalid();
        return query.substring(from, to);
    }
}
