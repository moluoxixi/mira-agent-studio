package io.mira.platform.http;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.core.Database;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.ControlHttp;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;
import io.mira.platform.release.Releases;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

/** Interactive trials require delivery of the last frame before they can count for a release. */
final class TrialEvents {
    private record Pending(Actor actor, String run, CompletableFuture<Boolean> received) {}
    private final Map<String, Pending> receipts = new ConcurrentHashMap<>();

    Object confirm(Actor actor, JsonNode input) {
        Fields.shape(input, "runId", "receiptId");
        var pending = receipts.get(Fields.id(input, "receiptId"));
        if (pending == null || !actor.equals(pending.actor()) || !Fields.id(input, "runId").equals(pending.run()))
            throw Failure.invisible();
        pending.received().complete(true);
        return Map.of("runId", pending.run(), "received", true);
    }

    Object serve(ControlHttp exchange, String accept, Actor actor, Releases.TrialCall trial) {
        String format = Arrays.stream(accept == null ? new String[0] : accept.split(","))
                .map(item -> item.split(";", 2)[0].trim())
                .filter(item -> "text/event-stream".equals(item) || "application/x-ndjson".equals(item))
                .findFirst().orElse(null);
        if (format == null) return trial.execute(null);
        var writer = new Writer(exchange, actor, format);
        try {
            Object result = trial.execute(writer);
            writer.send("result", Map.of("type", "result", "result", result));
        } catch (RuntimeException failure) {
            if (!writer.started) throw failure;
            writer.send("error", Map.of("type", "error",
                    "code", failure instanceof Failure f ? f.code : "CAPABILITY_UNAVAILABLE"));
        }
        return null;
    }

    private final class Writer implements Releases.Delivery {
        private final ControlHttp exchange;
        private final Actor actor;
        private final String format;
        private String run;
        private boolean started;
        private boolean closed;

        Writer(ControlHttp exchange, Actor actor, String format) {
            this.exchange = exchange;
            this.actor = actor;
            this.format = format;
        }

        private boolean send(String type, Object frame) {
            if (closed) return false;
            try {
                if (!started) {
                    exchange.response.setHeader("Content-Type", format + "; charset=utf-8");
                    exchange.response.setHeader("X-Accel-Buffering", "no");
                    started = true;
                    exchange.response.setStatus(200);
                }
                var output = exchange.response.getOutputStream();
                boolean sse = "text/event-stream".equals(format);
                if (sse) output.write(("event: " + type + "\ndata: ").getBytes(StandardCharsets.US_ASCII));
                output.write(Json.bytes(frame));
                output.write('\n');
                if (sse) output.write('\n');
                output.flush();
                return true;
            } catch (IOException lost) {
                closed = true;
                return false;
            }
        }

        @Override
        public void started(String id, String mode) {
            run = id;
            if (!send("started", Map.of("type", "started", "runId", run, "delivery", mode)))
                throw Failure.unavailable();
        }

        @Override
        public void snapshot(String text) {
            send("snapshot", Map.of("type", "snapshot", "runId", run, "answer", text));
        }

        @Override
        public boolean received(String answer) {
            String key = Database.id();
            var pending = new Pending(actor, run, new CompletableFuture<>());
            receipts.put(key, pending);
            try {
                return send("receipt", Map.of("type", "receipt", "runId", run, "receiptId", key, "answer", answer))
                        && pending.received().completeOnTimeout(false, 8, TimeUnit.SECONDS).join();
            } finally {
                receipts.remove(key);
            }
        }
    }
}
