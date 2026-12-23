package io.mira.platform.knowledge;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Failure;
import io.mira.platform.Json;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** Transport and product registry. Callers must establish authorization before sending. */
public final class Products implements AutoCloseable {
    public static final String PROBE = "mira-connectivity-probe";
    private static final int MAX_BYTES = 1_048_576;
    private final Map<String, Provider> providers = new LinkedHashMap<>();
    private final HttpClient client =
            HttpClient.newBuilder()
                    .version(HttpClient.Version.HTTP_1_1)
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();

    public Products() {
        this(List.of(new Ragflow(), new Dify(), new FastGpt(), new KnowledgeApi()));
    }

    Products(List<Provider> packages) {
        for (Provider provider : packages) {
            if (providers.putIfAbsent(provider.id(), provider) != null)
                throw new IllegalArgumentException("Duplicate provider id");
        }
    }

    public List<String> installed() {
        return providers.keySet().stream().filter(id -> !id.equals("knowledge-api")).toList();
    }

    public boolean available(String id) {
        return providers.containsKey(id);
    }

    public List<Class<?>> components(String id) {
        return List.of(Products.class, Provider.class, Hit.class, DocumentPage.class, providers.get(id).getClass());
    }

    public List<Hit> retrieve(
            String product,
            String url,
            String dataset,
            String token,
            int timeoutMs,
            String question) {
        return retrieve(providers.get(product), url, dataset, token, timeoutMs, question);
    }

    /**
     * Managed indexes never fall back to an unfiltered search, even for a missing document list.
     */
    public List<Hit> retrieveDocuments(
            String product,
            String url,
            String dataset,
            String token,
            int timeoutMs,
            String question,
            List<String> documentIds) {
        if (!(providers.get(product) instanceof Ragflow)) throw Failure.unavailable();
        return retrieve(new Ragflow(documentIds), url, dataset, token, timeoutMs, question);
    }

    private List<Hit> retrieve(
            Provider provider,
            String url,
            String dataset,
            String token,
            int timeoutMs,
            String question) {
        if (provider == null || dataset == null || !dataset.matches("[a-zA-Z0-9_-]{1,96}"))
            throw Failure.unavailable();
        Provider.Query query = provider.request(url, dataset, question);
        HttpRequest request =
                HttpRequest.newBuilder(URI.create(query.url()))
                        .timeout(Duration.ofMillis(timeoutMs))
                        .header("Content-Type", "application/json")
                        .header("Accept-Encoding", "identity")
                        .header("Authorization", "Bearer " + token)
                        .POST(HttpRequest.BodyPublishers.ofByteArray(Json.bytes(query.body())))
                        .build();
        return provider.decode(send(request, timeoutMs), dataset);
    }

    public DocumentPage browse(
            String product, String url, String dataset, String token, int timeoutMs,
            long page, String doc) {
        String path = DocumentPage.path(product, dataset, page, doc);
        HttpRequest request =
                HttpRequest.newBuilder(URI.create(Provider.api(url, path)))
                        .timeout(Duration.ofMillis(timeoutMs))
                        .header("Accept-Encoding", "identity")
                        .header("Authorization", "Bearer " + token)
                        .GET()
                        .build();
        return DocumentPage.read(product, dataset, page, doc, send(request, timeoutMs));
    }

    private ObjectNode send(HttpRequest request, int timeoutMs) {
        var pending =
                client.sendAsync(
                        request,
                        info -> {
                            int code = info.statusCode();
                            if (code < 200 || code >= 300) throw Failure.fromUpstream(code);
                            return new LimitedBody();
                        });
        try {
            // The deadline covers both receipt of headers and the entire response body.
            byte[] bytes = pending.get(timeoutMs, TimeUnit.MILLISECONDS).body();
            return Json.object(bytes);
        } catch (TimeoutException e) {
            pending.cancel(true);
            throw Failure.fromUpstream(504);
        } catch (InterruptedException e) {
            pending.cancel(true);
            Thread.currentThread().interrupt();
            throw Failure.unavailable();
        } catch (ExecutionException e) {
            for (Throwable cause = e.getCause(); cause != null; cause = cause.getCause()) {
                if (cause instanceof Failure failure) throw failure;
                if (cause instanceof HttpTimeoutException) throw Failure.fromUpstream(504);
            }
            throw Failure.unavailable();
        } catch (IOException e) {
            throw Failure.malformed();
        }
    }

    @Override
    public void close() {
        client.shutdownNow();
    }

    private static final class LimitedBody implements HttpResponse.BodySubscriber<byte[]> {
        private final HttpResponse.BodySubscriber<byte[]> downstream =
                HttpResponse.BodySubscribers.ofByteArray();
        private int remaining = MAX_BYTES;
        private Flow.Subscription subscription;

        public void onSubscribe(Flow.Subscription subscription) {
            this.subscription = subscription;
            downstream.onSubscribe(subscription);
        }

        public void onNext(List<ByteBuffer> buffers) {
            for (ByteBuffer buffer : buffers) {
                remaining -= buffer.remaining();
                if (remaining < 0) {
                    downstream.onError(Failure.malformed());
                    subscription.cancel();
                    return;
                }
            }
            downstream.onNext(buffers);
        }

        public CompletionStage<byte[]> getBody() {
            return downstream.getBody();
        }

        public void onError(Throwable error) {
            downstream.onError(error);
        }

        public void onComplete() {
            downstream.onComplete();
        }
    }
}
