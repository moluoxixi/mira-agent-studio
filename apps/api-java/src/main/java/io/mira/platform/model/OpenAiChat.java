package io.mira.platform.model;

import com.fasterxml.jackson.databind.json.JsonMapper;

import io.mira.platform.protocol.Failure;

import org.springframework.ai.openai.api.OpenAiApi;
import org.springframework.ai.openai.api.OpenAiApi.ChatCompletionMessage;
import org.springframework.ai.openai.api.OpenAiApi.ChatCompletionRequest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.client.ClientHttpResponse;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.http.client.reactive.JdkClientHttpConnector;
import org.springframework.web.client.RestClient;
import org.springframework.web.reactive.function.client.WebClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** One text completion. No chat memory, tool manager, implicit failover or SDK retry policy. */
public final class OpenAiChat {
    private static final JsonMapper MAPPER = JsonMapper.builder().build();
    private static final int LIMIT = 1_048_576;

    private OpenAiChat() {}

    public record Result(String answer, int tokens, boolean complete) {
        @Override
        public String toString() {
            return "Result[tokens=" + tokens + ",complete=" + complete + "]";
        }
    }

    public static Result generate(ModelTarget target, String origin, String model, String prompt, int maxOutput,
            Consumer<String> stream) {
        var timeout = Duration.ofMillis(target.timeoutMs());
        try (var client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
                .connectTimeout(timeout).followRedirects(HttpClient.Redirect.NEVER).build()) {
            if (stream != null) {
                var web = WebClient.builder().defaultHeader("X-Mira-Origin", origin)
                        .clientConnector(new JdkClientHttpConnector(client))
                        .codecs(codecs -> codecs.defaultCodecs().maxInMemorySize(LIMIT));
                var api = OpenAiApi.builder().baseUrl(target.baseUrl()).apiKey(target.token()).webClientBuilder(web).build();
                var request = MAPPER.convertValue(Map.of("model", model,
                        "messages", List.of(new ChatCompletionMessage(prompt, ChatCompletionMessage.Role.USER)),
                        "max_tokens", maxOutput, "n", 1, "stream", true,
                        "stream_options", Map.of("include_usage", true)), ChatCompletionRequest.class);
                var output = new StreamingOutput(target.token(), model, stream);
                api.chatCompletionStream(request).doOnNext(output::accept).blockLast(timeout);
                return output.finish(maxOutput);
            }
            var factory = new JdkClientHttpRequestFactory(client);
            factory.setReadTimeout(timeout);
            var rest = RestClient.builder().requestFactory(factory)
                    .requestInterceptor((request, bytes, next) -> {
                        request.getHeaders().set("X-Mira-Origin", origin);
                        try (var response = next.execute(request, bytes)) {
                            var status = response.getStatusCode();
                            if (!status.is2xxSuccessful()) throw Failure.fromUpstream(status.value());
                            byte[] body = read(response.getBody(), target.timeoutMs());
                            if (body.length > LIMIT) throw Failure.malformed();
                            return new Reply(status, response.getHeaders(), body);
                        }
                    });
            var api = OpenAiApi.builder().baseUrl(target.baseUrl()).apiKey(target.token())
                    .restClientBuilder(rest).build();
            var request = MAPPER.convertValue(Map.of(
                    "model", model, "messages", List.of(new ChatCompletionMessage(prompt, ChatCompletionMessage.Role.USER)),
                    "max_tokens", maxOutput, "n", 1, "stream", false), ChatCompletionRequest.class);
            var response = api.chatCompletionEntity(request).getBody();
            if (response == null || !model.equals(response.model())) throw Failure.malformed();
            var usage = requireUsage(response.usage());
            if (response.choices() == null || response.choices().size() != 1
                    || usage.completionTokens() > maxOutput) return new Result("", usage.totalTokens(), false);
            var choice = response.choices().getFirst();
            var message = choice.message();
            if (message == null || choice.finishReason() != OpenAiApi.ChatCompletionFinishReason.STOP
                    || message.role() != ChatCompletionMessage.Role.ASSISTANT || message.refusal() != null
                    || (message.toolCalls() != null && !message.toolCalls().isEmpty())
                    || !(message.rawContent() instanceof String text) || text.isBlank()
                    || text.length() > 131072 || text.contains(target.token())) return new Result("", usage.totalTokens(), false);
            return new Result(text, usage.totalTokens(), true);
        } catch (Failure failure) {
            throw failure;
        } catch (RuntimeException ex) {
            throw Failure.unavailable();
        }
    }

    private static OpenAiApi.Usage requireUsage(OpenAiApi.Usage usage) {
        if (usage == null || usage.totalTokens() == null || usage.promptTokens() == null || usage.promptTokens() < 0
                || usage.completionTokens() == null || usage.completionTokens() < 0
                || usage.totalTokens() != (long) usage.promptTokens() + usage.completionTokens()) throw Failure.malformed();
        return usage;
    }

    private static byte[] read(InputStream input, int timeoutMs) {
        var pending = new FutureTask<>(() -> input.readNBytes(LIMIT + 1));
        Thread.startVirtualThread(pending);
        try {
            return pending.get(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw Failure.unavailable();
        } catch (java.util.concurrent.ExecutionException | java.util.concurrent.TimeoutException failed) {
            throw Failure.unavailable();
        } finally {
            pending.cancel(true);
        }
    }

    private static final class StreamingOutput {
        private final String token;
        private final String model;
        private final Consumer<String> publish;
        private final StringBuilder answer = new StringBuilder();
        private OpenAiApi.Usage usage;
        private boolean stopped;
        private int frames;
        private long next;

        StreamingOutput(String token, String model, Consumer<String> publish) {
            this.token = token;
            this.model = model;
            this.publish = publish;
        }

        void accept(OpenAiApi.ChatCompletionChunk chunk) {
            frames++;
            if (frames > 65536 || !model.equals(chunk.model()) || usage != null || chunk.choices() == null)
                throw Failure.malformed();
            if (chunk.usage() != null) usage = chunk.usage();
            if (chunk.choices().isEmpty() && stopped && usage != null) return;
            if (stopped || chunk.choices().size() != 1) throw Failure.malformed();
            var choice = chunk.choices().getFirst();
            var delta = choice.delta();
            if (choice.index() == null || choice.index() != 0 || delta == null
                    || delta.role() != null && delta.role() != ChatCompletionMessage.Role.ASSISTANT
                    || delta.refusal() != null || delta.toolCalls() != null && !delta.toolCalls().isEmpty())
                throw Failure.malformed();
            if (choice.finishReason() != null) {
                if (choice.finishReason() != OpenAiApi.ChatCompletionFinishReason.STOP) throw Failure.malformed();
                stopped = true;
            }
            if (delta.rawContent() == null) return;
            if (!(delta.rawContent() instanceof String value) || answer.length() + value.length() > 131072) throw Failure.malformed();
            int from = Math.max(0, answer.length() - token.length());
            answer.append(value);
            if (answer.indexOf(token, from) >= 0) throw Failure.malformed();
            if (value.isEmpty() || Character.isHighSurrogate(answer.charAt(answer.length() - 1))) return;
            if (next == 0 || System.nanoTime() >= next) {
                String text = answer.toString();
                // Hold a possible credential split between two network frames.
                int start = text.indexOf(token.charAt(0), Math.max(0, text.length() - token.length() + 1));
                while (start >= 0 && !token.startsWith(text.substring(start))) start = text.indexOf(token.charAt(0), start + 1);
                if (start != 0) publish.accept(start < 0 ? text : text.substring(0, start));
                // A slow snapshot must not make every buffered delta due for another write.
                next = System.nanoTime() + 150_000_000L;
            }
        }

        Result finish(int maxOutput) {
            var verified = requireUsage(usage);
            if (!stopped || answer.toString().isBlank() || verified.completionTokens() > maxOutput)
                return new Result("", verified.totalTokens(), false);
            return new Result(answer.toString(), verified.totalTokens(), true);
        }
    }

    private record Reply(HttpStatusCode status, HttpHeaders headers, byte[] body) implements ClientHttpResponse {
        @Override
        public HttpStatusCode getStatusCode() { return status; }
        @Override
        public String getStatusText() { return ""; }
        @Override
        public HttpHeaders getHeaders() { return headers; }
        @Override
        public InputStream getBody() throws IOException { return new ByteArrayInputStream(body); }
        @Override
        public void close() {}
    }
}
