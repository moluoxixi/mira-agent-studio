package io.mira.platform.knowledge;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.Failure;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;

public record DocumentPage(List<Map<String, Object>> items, long page, boolean more) {
    private static final int SIZE = 12;
    private static final String ID = "[a-zA-Z0-9_-]{1,96}";

    static String path(String provider, String dataset, long page, String doc) {
        if (!List.of("ragflow", "dify").contains(provider)) throw Failure.unavailable();
        if (!dataset.matches(ID) || page < 1 || page > 10000 || (doc != null && !doc.matches(ID)))
            throw Failure.invalid();
        boolean rag = "ragflow".equals(provider);
        return (rag ? "/api/v1" : "/v1") + "/datasets/" + dataset + "/documents"
                + (doc == null ? "" : "/" + doc + (rag ? "/chunks" : "/segments"))
                + "?page=" + page + (rag ? "&page_size=" : "&limit=") + SIZE;
    }

    public boolean contains(String doc) {
        return items.stream().anyMatch(item -> doc.equals(item.get("id"))
                && Boolean.TRUE.equals(item.get("ready")));
    }

    private static String clip(String value, int limit) {
        return value.codePointCount(0, value.length()) > limit
                ? value.substring(0, value.offsetByCodePoints(0, limit)) : value;
    }
    private static boolean count(JsonNode n) {
        return n.isNumber() && n.canConvertToExactIntegral() && n.doubleValue() >= 0
                && n.doubleValue() <= 9_007_199_254_740_991L;
    }
    private static boolean yes(JsonNode n) {
        return n.isBoolean() && n.booleanValue();
    }
    private static boolean disabled(JsonNode row) {
        return !yes(row.path("enabled"))
                || (row.has("disabled_at") && !row.get("disabled_at").isNull());
    }

    static DocumentPage read(String provider, String dataset, long page, String doc, JsonNode value) {
        boolean rag = "ragflow".equals(provider);
        Provider.checkAdditionalScope(value, dataset);
        if (rag) Provider.checkCode(value, 0);
        else if (value.has("code")) Provider.checkCode(value, 0, 200);
        JsonNode body = rag ? value.path("data") : value;
        Provider.checkAdditionalScope(body, dataset);
        JsonNode rows = body.path(rag ? doc == null ? "docs" : "chunks" : "data");
        JsonNode total = body.path("total");
        if (!rows.isArray() || rows.size() > SIZE || !count(total) || total.longValue() < rows.size())
            throw Failure.malformed();
        if (body.has("page") && (!count(body.get("page")) || body.get("page").longValue() != page))
            throw Failure.mismatch();
        if (doc != null && rag) {
            var meta = body.path("doc");
            if (!meta.isObject()) throw Failure.malformed();
            Provider.checkAdditionalScope(meta, dataset);
            Provider.checkDataset(meta.path("dataset_id"), dataset);
            if (!doc.equals(meta.path("id").textValue()) || !"1".equals(meta.path("status").textValue()))
                throw Failure.mismatch();
        }
        var seen = new HashSet<String>();
        var items = new ArrayList<Map<String, Object>>();
        for (JsonNode row : rows) {
            if (!row.isObject()) throw Failure.malformed();
            Provider.checkAdditionalScope(row, dataset);
            String id = Provider.required(row.path("id"));
            if (!seen.add(id) || id.codePointCount(0, id.length()) > 160) throw Failure.malformed();
            if (rag) Provider.checkDataset(row.path("dataset_id"), dataset);
            if (doc == null) {
                if (!id.matches(ID)) throw Failure.malformed();
                if (rag ? !"1".equals(row.path("status").textValue())
                        : disabled(row) || yes(row.path("archived"))) continue;
                boolean ready = rag
                        ? count(row.path("chunk_count")) && row.path("chunk_count").longValue() > 0
                        : "completed".equals(row.path("indexing_status").textValue());
                items.add(Map.of("id", id, "title", clip(Provider.required(row.path("name")), 200),
                        "ready", ready));
            } else {
                if (!doc.equals(row.path("document_id").textValue())) throw Failure.mismatch();
                if (rag) {
                    if ((row.path("available").isBoolean() && !row.path("available").booleanValue())
                            || (row.path("available_int").isNumber()
                            && row.path("available_int").doubleValue() == 0)) continue;
                    if (!yes(row.path("available"))) throw Failure.mismatch();
                } else if (disabled(row) || !"completed".equals(row.path("status").textValue())) continue;
                String raw = rag ? Provider.required(row.path("content"))
                        : Provider.answer(row.path("content"), row.path("answer"));
                String text = clip(raw, 4000);
                items.add(Map.of("id", id, "text", text, "truncated", !raw.equals(text)));
            }
        }
        return new DocumentPage(List.copyOf(items), page, page * SIZE < total.longValue());
    }
}
