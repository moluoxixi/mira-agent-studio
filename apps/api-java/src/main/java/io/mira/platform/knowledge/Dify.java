package io.mira.platform.knowledge;

import static io.mira.platform.knowledge.Provider.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.BooleanNode;

import io.mira.platform.Failure;

import java.util.Map;

final class Dify implements Provider {
    public String id() {
        return "dify";
    }

    public Query request(String url, String dataset, String question) {
        return new Query(
                api(url, "/v1/datasets/" + dataset + "/retrieve"), Map.of("query", question));
    }

    public JsonNode items(JsonNode response) {
        if (response.has("code")) checkCode(response, 0, 200);
        return response.path("records");
    }

    public Hit parse(JsonNode row, String dataset) {
        JsonNode segment = row.path("segment");
        if (!segment.isObject()) throw Failure.malformed();
        checkAdditionalScope(segment, dataset);
        JsonNode metadata = segment.path("document");
        if (!metadata.isMissingNode() && !metadata.isObject()) throw Failure.malformed();
        checkAdditionalScope(metadata, dataset);
        String doc = required(segment.path("document_id"));
        if (metadata.has("id") && !doc.equals(metadata.path("id").textValue()))
            throw Failure.mismatch();
        if (segment.has("enabled") && !BooleanNode.TRUE.equals(segment.get("enabled")))
            throw Failure.mismatch();
        if (segment.hasNonNull("disabled_at")) throw Failure.mismatch();
        String content = answer(segment.path("content"), segment.path("answer"));
        return new Hit(
                doc,
                required(segment.path("id")),
                label(metadata.path("name"), doc),
                content,
                score(row.path("score")));
    }
}
