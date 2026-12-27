package io.mira.platform.knowledge;

import static io.mira.platform.knowledge.Provider.api;
import static io.mira.platform.knowledge.Provider.checkAdditionalScope;
import static io.mira.platform.knowledge.Provider.checkCode;
import static io.mira.platform.knowledge.Provider.checkDataset;
import static io.mira.platform.knowledge.Provider.label;
import static io.mira.platform.knowledge.Provider.required;
import static io.mira.platform.knowledge.Provider.score;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;

import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class Ragflow implements Provider {
    private final Set<String> allowed;

    Ragflow() {
        allowed = null;
    }

    Ragflow(List<String> documentIds) {
        if (documentIds == null || documentIds.isEmpty() || documentIds.size() > 100)
            throw Failure.unavailable();
        allowed = new LinkedHashSet<>();
        for (Object id : documentIds) {
            if (!(id instanceof String s) || !s.matches("[a-zA-Z0-9_-]{1,96}") || !allowed.add(s))
                throw Failure.unavailable();
        }
    }

    @Override
    public String id() {
        return "ragflow";
    }

    @Override
    public Query request(String url, String dataset, String question) {
        var body =
                new LinkedHashMap<String, Object>(
                        Map.of(
                                "dataset_ids",
                                List.of(dataset),
                                "question",
                                question,
                                "page_size",
                                4,
                                "page",
                                1,
                                "highlight",
                                false));
        if (allowed != null) {
            body.put("document_ids", List.copyOf(allowed));
            body.put("include_knowledge_compilation", false);
        }
        return new Query(api(url, "/api/v1/retrieval"), body);
    }

    private void checkDocument(JsonNode id) {
        if (!allowed.contains(id.textValue())) throw Failure.mismatch();
    }

    private void checkScope(JsonNode value, String dataset) {
        if (value.isObject()) {
            checkAdditionalScope(value, dataset);
            for (String key : List.of("document_id", "documentId", "doc_id", "docId"))
                if (value.has(key)) checkDocument(value.get(key));
            for (String key : List.of("source_doc_ids", "document_ids", "documentIds", "doc_ids")) {
                if (!value.has(key)) continue;
                var ids = value.get(key);
                if (!ids.isArray()) throw Failure.malformed();
                for (var id : ids) checkDocument(id);
            }
        }
        for (var child : value) checkScope(child, dataset);
    }

    @Override
    public List<Hit> decode(JsonNode response, String dataset) {
        if (allowed != null) {
            checkAdditionalScope(response, dataset);
            JsonNode chunks = items(response);
            checkScope(response, dataset);
            var documents = response.path("data").path("doc_aggs");
            if (!documents.isMissingNode()) {
                if (!documents.isArray()) throw Failure.malformed();
                for (var doc : documents)
                    if (!doc.path("doc_id").isTextual()) throw Failure.malformed();
            }
            if (!chunks.isArray()) throw Failure.malformed();
            for (var chunk : chunks) {
                if (!chunk.isObject()) throw Failure.malformed();
                checkDataset(chunk.path("dataset_id"), dataset);
                checkDocument(chunk.path("document_id"));
            }
            // Scan all provenance first, including beyond the display limit.
            // Local authorization must compare complete, never truncated, text.
            if (chunks.size() > 4) throw Failure.malformed();
            for (var chunk : chunks) {
                var text = required(chunk.path("content"));
                if (text.codePointCount(0, text.length()) > 800) throw Failure.malformed();
            }
        }
        var hits = Provider.super.decode(response, dataset);
        var documents = response.path("data").path("doc_aggs");
        if (allowed == null && documents.isArray()) {
            for (var doc : documents) {
                if (!doc.isObject()) throw Failure.malformed();
                checkAdditionalScope(doc, dataset);
            }
        }
        return hits;
    }

    @Override
    public JsonNode items(JsonNode response) {
        checkCode(response, 0);
        return response.path("data").path("chunks");
    }

    @Override
    public Hit parse(JsonNode row, String dataset) {
        checkDataset(row.path("dataset_id"), dataset);
        String doc = required(row.path("document_id"));
        String title =
                row.hasNonNull("document_keyword")
                        ? required(row.path("document_keyword"))
                        : label(row.path("document_name"), doc);
        return new Hit(
                doc,
                required(row.path("id")),
                title,
                required(row.path("content")),
                score(row.path("similarity")));
    }
}
