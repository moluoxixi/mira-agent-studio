package io.mira.platform.knowledge;

import static io.mira.platform.knowledge.Provider.*;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.Failure;

import java.util.List;
import java.util.Map;

final class FastGpt implements Provider {
    public String id() {
        return "fastgpt";
    }

    public Query request(String url, String dataset, String question) {
        return new Query(
                api(url, "/api/core/dataset/search"),
                Map.of(
                        "scope",
                        Map.of("datasetIds", List.of(dataset)),
                        "query",
                        Map.of("text", question)));
    }

    public JsonNode items(JsonNode response) {
        checkCode(response, 200);
        return response.path("data").path("list");
    }

    public Hit parse(JsonNode row, String dataset) {
        checkDataset(row.path("datasetId"), dataset);
        if (row.has("indexStatus") && !"indexed".equals(row.get("indexStatus").textValue()))
            throw Failure.mismatch();
        String doc = required(row.path("collectionId"));
        String text = answer(row.path("q"), row.path("a"));
        JsonNode scores = row.path("score");
        if (!scores.isArray() && !scores.isMissingNode()) throw Failure.malformed();
        double first = 0;
        int i = 0;
        for (JsonNode entry : scores) {
            if (!entry.has("value")) throw Failure.malformed();
            double value = score(entry.get("value"));
            if (i++ == 0) first = value;
        }
        return new Hit(
                doc, required(row.path("id")), label(row.path("sourceName"), doc), text, first);
    }
}
