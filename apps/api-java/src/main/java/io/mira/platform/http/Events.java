package io.mira.platform.http;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.ControlHttp;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.function.Supplier;

/** Paged and streamed events share the same read and its current access checks. */
final class Events {
    private Events() {}

    static long cursor(String query, String last) {
        if (query != null && !query.matches("after_seq=[0-9]{1,16}")) throw Failure.invalid();
        if (last == null && query == null) return 0;
        String value = last != null ? last : query.substring(10);
        if (!value.matches("[0-9]{1,16}")) throw Failure.invalid();
        long number = Long.parseLong(value);
        if (number > Fields.MAX_SAFE_INTEGER) throw Failure.invalid();
        return number;
    }

    private static void write(OutputStream out, String event, long seq, JsonNode data) throws IOException {
        if (!event.matches("[A-Za-z][a-zA-Z0-9_.:-]{0,95}")) throw Failure.invalid();
        out.write(("id: " + seq + "\nevent: " + event + "\ndata: ").getBytes(StandardCharsets.UTF_8));
        out.write(Json.bytes(data));
        out.write('\n');
        out.write('\n');
    }

    static long emit(OutputStream out, JsonNode page, long after) throws IOException {
        if (page.path("reset").asBoolean()) {
            long seq = Fields.nonNegativeInteger(page, "lastSeq");
            if (!page.path("snapshot").isObject()) throw Failure.invalid();
            write(out, "reset", seq, page.get("snapshot"));
            return seq;
        }
        long cursor = after;
        for (var item : page.path("items")) {
            long next = Fields.positive(item, "seq");
            if (next <= cursor) throw Failure.invalid();
            write(out, Fields.string(item, "type"), next, item);
            cursor = next;
        }
        return cursor;
    }

    static Object serve(ControlHttp exchange, String jobId, Supplier<Actor> authentication,
            ControlHttp.Handler handler) throws IOException {
        if (handler == null || !jobId.matches("[A-Za-z0-9_-]{1,96}")) throw Failure.invisible();
        var headers = exchange.headers;
        long after = cursor(exchange.request.getQueryString(), ControlHttp.single(headers, "Last-Event-ID"));
        String accept = ControlHttp.single(headers, "Accept");
        boolean stream = accept != null && Arrays.stream(accept.split(","))
                .anyMatch(value -> "text/event-stream".equalsIgnoreCase(value.split(";", 2)[0].trim()));
        var input = DomainInput.object().put("jobId", jobId);
        if ("state".equals(ControlHttp.single(headers, "X-Mira-Progress"))) input.put("stateOnly", true);
        boolean started = false;
        long lastSnapshot = -1;
        String attempt = "";
        try {
            while (true) {
                var actor = authentication.get();
                if (actor.node()) throw Failure.forbidden();
                var response = handler.handle(actor, "jobs.events", input.put("after_seq", after));
                if (!stream) return response;
                if (!(response instanceof JsonNode page) || !page.isObject()) throw Failure.unavailable();
                if (!started) {
                    exchange.response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
                    exchange.response.setHeader("X-Accel-Buffering", "no");
                    exchange.response.setStatus(200);
                    started = true;
                }
                var out = exchange.response.getOutputStream();
                long next = emit(out, page, after);
                var answer = page.path("answer");
                if (answer.isObject() && (answer.path("updatedMs").asLong() > lastSnapshot
                        || !attempt.equals(answer.path("attemptId").asText()))) {
                    out.write("event: answer\ndata: ".getBytes(StandardCharsets.US_ASCII));
                    out.write(Json.bytes(answer));
                    out.write('\n');
                    out.write('\n');
                    lastSnapshot = answer.path("updatedMs").asLong();
                    attempt = answer.path("attemptId").asText();
                    input.put("seenAttempt", attempt).put("seenUpdatedMs", lastSnapshot);
                } else if (next == after) out.write(": keep-alive\n\n".getBytes(StandardCharsets.US_ASCII));
                out.flush();
                if (page.path("terminal").asBoolean() && next >= page.path("lastSeq").asLong()) break;
                after = next;
                Thread.sleep(500);
            }
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
        } catch (RuntimeException denied) {
            if (!started) throw denied;
        }
        return null;
    }
}
