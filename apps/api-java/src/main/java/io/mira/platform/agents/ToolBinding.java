package io.mira.platform.agents;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.tools.Db03ToolPolicy;

import java.util.HashSet;
import java.util.Set;

/** Shape validation is deliberately separate from the gateway's current authority check. */
public final class ToolBinding {
    private static final Set<String> BUILTINS =
            Set.of(
                    "stock_lookup",
                    "stock_availability",
                    "submit_outbound",
                    "cancel_outbound",
                    "get_outbound",
                    "purchase_fulfillment");
    private static final Set<String> WRITES =
            Set.of("stock.submit", "stock.cancel", "procurement.fulfill");
    private static final String ID = "[a-zA-Z0-9_-]{1,96}";
    private static final String FIELD = "[a-zA-Z][a-zA-Z0-9_]{0,47}";

    private ToolBinding() {}

    public static boolean builtin(JsonNode b) {
        return Set.of("stock", "procurement").contains(b.path("serviceId").asText());
    }

    public static String key(JsonNode b) {
        return builtin(b)
                ? b.path("name").asText()
                : b.path("serviceDigest").asText() + "-" + b.path("definitionDigest").asText();
    }

    public static JsonNode find(JsonNode config, String key) {
        for (var item : config.path("tools")) if (key(item).equals(key)) return item;
        return null;
    }

    public static void validateAll(JsonNode tools) {
        if (!tools.isArray() || tools.size() > 32) throw Failure.invalid();
        var seen = new HashSet<String>();
        var forbidden = new HashSet<String>();
        for (var item : tools) {
            validate(item);
            if (!seen.add(key(item))) throw Failure.invalid();
            item.path("forbidden").forEach(action -> forbidden.add(action.asText()));
        }
        for (var item : tools)
            if (forbidden.contains(item.path("policy").path("action").asText()))
                throw Failure.invalid();
    }

    public static void validate(JsonNode b) {
        if (!b.isObject() || b.size() != 17) throw Failure.invalid();
        text(b, "installation", ID);
        text(b, "scope", ID);
        String service = text(b, "serviceId", "[a-z][a-z0-9_-]{1,47}");
        String name = text(b, "name", "[a-z][a-z0-9_]{1,55}");
        String purpose = text(b, "purpose", "[^\\x00-\\x1f]{1,200}");
        if (purpose.isBlank() || !purpose.strip().equals(purpose)) throw Failure.invalid();
        for (String field : Set.of("serviceDigest", "definitionDigest", "routeDigest"))
            text(b, field, "[a-zA-Z0-9_-]{43}");
        for (String field : Set.of("version", "toolVersion", "routeRevision", "grantRevision"))
            positive(b.path(field));
        values(b.path("fields"), 1, 24, FIELD);
        values(b.path("required"), 1, 16, ID);
        var denied =
                values(
                        b.path("forbidden"),
                        0,
                        3,
                        "stock\\.submit|stock\\.cancel|procurement\\.fulfill");
        if (!WRITES.containsAll(denied)) throw Failure.invalid();
        var parameters = b.path("parameters");
        if (!parameters.isArray() || parameters.isEmpty() || parameters.size() > 12)
            throw Failure.invalid();
        var seen = new HashSet<String>();
        for (var param : parameters) {
            if (!param.isObject() || param.size() != 2 || !seen.add(text(param, "name", FIELD)))
                throw Failure.invalid();
            values(param.path("choices"), builtin(b) ? 0 : 1, 24, ID);
        }
        var policy = b.path("policy");
        if (!policy.isObject() || policy.size() != 8) throw Failure.invalid();
        String action = text(policy, "action", "[a-z]+\\.[a-z]+");
        var minimum = Db03ToolPolicy.forAction(action);
        positive(policy.path("revision"));
        long votes = positive(policy.path("reviews"));
        if (denied.contains(action)
                || votes < minimum.reviews()
                || votes > 2
                || !text(policy, "effect", "read|write").equals(minimum.effect())
                || !text(policy, "idempotency", "none|operationId")
                        .equals(minimum.lookup() ? "operationId" : "none")) throw Failure.invalid();
        flag(policy, "enterprise", minimum.enterprise());
        flag(policy, "intent", minimum.intent());
        flag(policy, "lookup", minimum.lookup());
        if (builtin(b)) {
            if (!Db03ToolPolicy.warehouse(name).action().equals(action)
                    || service.equals("procurement") != action.equals("procurement.fulfill"))
                throw Failure.invalid();
        } else if (BUILTINS.contains(name)
                || !Set.of("stock.read", "stock.submit").contains(action)) throw Failure.invalid();
    }

    private static void flag(JsonNode value, String name, boolean expected) {
        if (!value.path(name).isBoolean() || value.path(name).booleanValue() != expected)
            throw Failure.invalid();
    }

    private static String text(JsonNode node, String key, String pattern) {
        var value = node.path(key).textValue();
        if (value == null || !value.matches(pattern)) throw Failure.invalid();
        return value;
    }

    private static long positive(JsonNode value) {
        if (!value.isIntegralNumber()
                || !value.canConvertToLong()
                || value.longValue() <= 0
                || value.longValue() > 9007199254740991L) throw Failure.invalid();
        return value.longValue();
    }

    private static Set<String> values(JsonNode array, int min, int max, String pattern) {
        if (!array.isArray() || array.size() < min || array.size() > max) throw Failure.invalid();
        var seen = new HashSet<String>();
        for (var item : array)
            if (!item.isTextual() || !item.asText().matches(pattern) || !seen.add(item.asText()))
                throw Failure.invalid();
        return seen;
    }
}
