package io.mira.platform.knowledge;

import static io.mira.platform.knowledge.Provider.checkCode;
import static io.mira.platform.knowledge.Provider.checkDataset;
import static io.mira.platform.knowledge.Provider.label;
import static io.mira.platform.knowledge.Provider.required;
import static io.mira.platform.knowledge.Provider.score;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;

import java.util.Map;

final class KnowledgeApi implements Provider {
    @Override
    public String id() {
        return "knowledge-api";
    }

    @Override
    public Query request(String url, String dataset, String question) {
        return new Query(url, Map.of("version", 1, "query", question, "limit", 4));
    }

    @Override
    public JsonNode items(JsonNode response) {
        if (response.has("code")) checkCode(response, 0, 200);
        JsonNode version = response.path("version");
        if (!version.isNumber() || version.doubleValue() != 1) throw Failure.malformed();
        return response.path("items");
    }

    @Override
    public Hit parse(JsonNode row, String dataset) {
        if (row.has("datasetId")) checkDataset(row.path("datasetId"), dataset);
        String doc = required(row.path("documentId"));
        return new Hit(
                doc,
                required(row.path("chunkId")),
                label(row.path("title"), doc),
                required(row.path("text")),
                score(row.path("score")));
    }
}
