package io.mira.platform.a2a;

import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.text;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.assets.PlainText;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.model.ModelTarget;
import io.mira.platform.protocol.BoundedJson;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.time.Duration;
import java.util.Set;

final class A2aProtocol {
    private static final HttpClient HTTP = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build();
    private static final String VERSION = "1.0";

    record Outcome(String state, String task, String context, String text) {}
    record Card(String name, String version, String digest, ObjectNode document) {}

    private A2aProtocol() {}

    private static HttpRequest.Builder request(ModelTarget target, String path) {
        if (!"a2a".equals(target.kind())) throw Failure.forbidden();
        return HttpRequest.newBuilder(URI.create(target.baseUrl() + path))
                .timeout(Duration.ofMillis(target.timeoutMs())).header("Authorization", "Bearer " + target.token())
                .header("A2A-Version", VERSION).header("Accept", "application/json");
    }

    static Card inspect(ModelTarget target) {
        var card = BoundedJson.send(HTTP, request(target, "/.well-known/agent-card.json").GET().build(), target.timeoutMs());
        String name = PlainText.require(text(card, "name", 120), 120);
        String version = PlainText.require(text(card, "version", 60), 60);
        var interfaces = Fields.list(card, "supportedInterfaces", 12);
        boolean found = false;
        for (var item : interfaces) {
            if (!"JSONRPC".equals(item.path("protocolBinding").textValue())
                    || !VERSION.equals(item.path("protocolVersion").textValue())) continue;
            if (found || !(target.baseUrl() + "/rpc").equals(item.path("url").textValue()))
                throw new Failure(409, "A2A_CARD_CHANGED");
            found = true;
        }
        if (!found || !plain(card, "defaultInputModes") || !plain(card, "defaultOutputModes")) throw Failure.malformed();
        return new Card(name, version, Secrets.digest(card), card);
    }

    private static boolean plain(JsonNode node, String name) {
        return Fields.list(node, name, 20).stream().anyMatch(item -> "text/plain".equals(item.textValue()));
    }

    static String message(JsonNode node) {
        StringBuilder result = new StringBuilder();
        for (var part : Fields.list(node, "parts", 16)) {
            Fields.shape(part, "text");
            if (!result.isEmpty()) result.append('\n');
            result.append(text(part, "text", 10000));
        }
        return PlainText.require(result.toString(), 10000);
    }

    static Outcome task(JsonNode task) {
        String id = Fields.id(task, "id");
        String context = Fields.id(task, "contextId");
        String state = switch (Fields.string(task.path("status"), "state")) {
            case "TASK_STATE_SUBMITTED", "TASK_STATE_WORKING" -> "working";
            case "TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED" -> "waiting";
            case "TASK_STATE_CANCELED" -> "cancelled";
            case "TASK_STATE_REJECTED", "TASK_STATE_FAILED" -> "failed";
            case "TASK_STATE_COMPLETED" -> "done";
            default -> throw Failure.malformed();
        };
        String output = null;
        if ("done".equals(state)) {
            if (task.has("artifacts") && !task.path("artifacts").isEmpty()) {
                var parts = Fields.list(task, "artifacts", 16).stream().map(A2aProtocol::message).toList();
                output = PlainText.require(String.join("\n", parts), 10000);
            } else {
                output = message(task.path("status").path("message"));
            }
        }
        return new Outcome(state, id, context, output);
    }

    static Outcome call(ModelTarget target, String method, String identity, String content) {
        var query = object().put("id", Database.id()).put("method", method).put("jsonrpc", "2.0");
        var params = query.putObject("params");
        boolean sending = "SendMessage".equals(method);
        if (sending) {
            params.putObject("message").put("messageId", identity).put("role", "ROLE_USER")
                    .putArray("parts").addObject().put("text", content);
        } else {
            if (!Set.of("GetTask", "CancelTask").contains(method)) throw Failure.invalid();
            params.put("id", identity);
        }
        var req = request(target, "/rpc").header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(Json.bytes(query))).build();
        var result = BoundedJson.send(HTTP, req, target.timeoutMs());
        if (!"2.0".equals(result.path("jsonrpc").textValue()) || !result.path("id").equals(query.get("id"))
                || result.has("error")) throw Failure.malformed();
        var body = result.path("result");
        if (!sending) return task(body);
        if (body.has("task") == body.has("message")) throw Failure.malformed();
        if (body.has("task")) return task(body.path("task"));
        var message = body.path("message");
        Fields.id(message, "messageId");
        if (!"ROLE_AGENT".equals(message.path("role").textValue())) throw Failure.malformed();
        return new Outcome("done", null, null, message(message));
    }
}
