package io.mira.platform.knowledge;

import static io.mira.platform.knowledge.Provider.answer;
import static io.mira.platform.knowledge.Provider.api;
import static io.mira.platform.knowledge.Provider.checkCode;
import static io.mira.platform.knowledge.Provider.checkDataset;
import static io.mira.platform.knowledge.Provider.label;
import static io.mira.platform.knowledge.Provider.required;
import static io.mira.platform.knowledge.Provider.score;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;

import java.util.List;
import java.util.Map;

final class FastGpt implements Provider {
    @Override
    public String id() {
        return "fastgpt";
    }

    @Override
    public Query request(String url, String dataset, String question) {
        return new Query(
                api(url, "/api/core/dataset/search"),
                Map.of(
                        "scope",
                        Map.of("datasetIds", List.of(dataset)),
                        "query",
                        Map.of("text", question)));
    }

    @Override
    public JsonNode items(JsonNode response) {
        checkCode(response, 200);
        return response.path("data").path("list");
    }

    @Override
    public Hit parse(JsonNode row, String dataset) {
        checkDataset(row.path("datasetId"), dataset);
        if (row.has("indexStatus") && !"indexed".equals(row.get("indexStatus").textValue()))
            throw Failure.mismatch();
        String doc = required(row.path("collectionId"));
        String text = answer(row.path("q"), row.path("a"));
        JsonNode scores = row.path("score");
        if (!scores.isArray() && !scores.isMissingNode()) throw Failure.malformed();
        double first = 0;
        for (int i = 0; i < scores.size(); i++) {
            JsonNode entry = scores.get(i);
            if (!entry.has("value")) throw Failure.malformed();
            double value = score(entry.get("value"));
            if (i == 0) first = value;
        }
        return new Hit(
                doc, required(row.path("id")), label(row.path("sourceName"), doc), text, first);
    }
}
