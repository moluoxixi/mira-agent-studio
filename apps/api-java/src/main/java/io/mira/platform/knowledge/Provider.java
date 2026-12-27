package io.mira.platform.knowledge;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * One read-only protocol per package. Dedicated indexes also validate the complete response before
 * clipping.
 */
interface Provider {
    record Query(String url, Map<String, Object> body) {}

    String id();

    Query request(String url, String dataset, String question);

    JsonNode items(JsonNode response);

    Hit parse(JsonNode item, String dataset);

    default List<Hit> decode(JsonNode response, String dataset) {
        checkAdditionalScope(response, dataset);
        JsonNode rows = items(response);
        if (response.has("data")) checkAdditionalScope(response.path("data"), dataset);
        if (!rows.isArray()) throw Failure.malformed();
        List<Hit> result = new ArrayList<>(4);
        // Any out-of-scope result invalidates the response, including beyond the display limit.
        for (JsonNode row : rows) {
            if (!row.isObject()) throw Failure.malformed();
            checkAdditionalScope(row, dataset);
            Hit hit = parse(row, dataset);
            if (result.size() < 4) result.add(hit);
        }
        return List.copyOf(result);
    }

    static String api(String base, String path) {
        int end = base.length();
        while (end > 0 && base.charAt(end - 1) == '/') end--;
        return base.substring(0, end) + path;
    }

    static void checkCode(JsonNode response, int... allowed) {
        JsonNode code = response.path("code");
        if (!code.isNumber()
                || !code.canConvertToExactIntegral()
                || Math.abs(code.doubleValue()) > 9_007_199_254_740_991L) throw Failure.malformed();
        if (!code.canConvertToInt()) throw Failure.unavailable();
        for (int n : allowed) if (code.intValue() == n) return;
        throw Failure.fromUpstream(code.intValue());
    }

    static void checkDataset(JsonNode actual, String dataset) {
        if (!dataset.equals(actual.textValue())) throw Failure.mismatch();
    }

    static void checkAdditionalScope(JsonNode value, String dataset) {
        checkDatasetFields(value, dataset);
        if (value.has("scope")) checkDatasetFields(value.get("scope"), dataset);
    }

    private static void checkDatasetFields(JsonNode value, String dataset) {
        if (value.has("dataset_id")) checkDataset(value.get("dataset_id"), dataset);
        if (value.has("datasetId")) checkDataset(value.get("datasetId"), dataset);
        for (String key : List.of("dataset_ids", "datasetIds")) {
            if (!value.has(key)) continue;
            var ids = value.get(key);
            if (!ids.isArray() || ids.size() != 1) throw Failure.mismatch();
            checkDataset(ids.get(0), dataset);
        }
    }

    static String required(JsonNode field) {
        String value = field.textValue();
        if (value == null
                || value.chars()
                        .allMatch(
                                c ->
                                        c == '\ufeff'
                                                || (c >= '\t' && c <= '\r')
                                                || Character.isSpaceChar(c))
                || value.indexOf(0) >= 0
                || value.codePoints().anyMatch(c -> c >= 0xd800 && c <= 0xdfff))
            throw Failure.malformed();
        return value;
    }

    static String label(JsonNode value, String fallback) {
        return value.isMissingNode() ? fallback : required(value);
    }

    static String answer(JsonNode primary, JsonNode extra) {
        String text = required(primary);
        if (extra.isMissingNode() || extra.isNull() || "".equals(extra.textValue())) return text;
        return text + "\n" + required(extra);
    }

    static double score(JsonNode number) {
        if (number.isMissingNode()) return 0;
        if (!number.isNumber() || !Double.isFinite(number.doubleValue())) throw Failure.malformed();
        return number.doubleValue();
    }
}
