package io.mira.platform.model;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.net.httpserver.HttpServer;

import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicInteger;

final class OpenAiChatTest {
    @Test
    void slowSnapshotWriterDoesNotTurnBufferedDeltasIntoADeliveryTimeout() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 1);
        var calls = new AtomicInteger();
        var target = new ModelTarget("local", "http://127.0.0.1:" + server.getAddress().getPort(),
                "fixture-secret", 5000, 1);
        String answer = "逐轮保存".repeat(10);
        var body = new StringBuilder();
        for (char part : answer.toCharArray())
            body.append("data: {\"model\":\"local\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"")
                    .append(part).append("\"}}]}\n\n");
        body.append("""
                data: {"model":"local","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

                data: {"model":"local","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":40,"total_tokens":43}}

                data: [DONE]

                """);
        byte[] frames = body.toString().getBytes(StandardCharsets.UTF_8);
        server.createContext("/v1/chat/completions", exchange -> {
            try (exchange) {
                calls.incrementAndGet();
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "text/event-stream");
                exchange.sendResponseHeaders(200, frames.length);
                exchange.getResponseBody().write(frames);
            }
        });
        server.start();
        try {
            var partials = new ArrayList<String>();
            var result = OpenAiChat.generate(target, "turn-2", "local", "继续", 64, text -> {
                partials.add(text);
                try {
                    Thread.sleep(200);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    throw new AssertionError(interrupted);
                }
            });
            assertEquals(1, calls.get());
            assertFalse(partials.isEmpty());
            assertTrue(partials.stream().allMatch(answer::startsWith));
            assertEquals(new OpenAiChat.Result(answer, 43, true), result);
        } finally {
            server.stop(0);
        }
    }
}
