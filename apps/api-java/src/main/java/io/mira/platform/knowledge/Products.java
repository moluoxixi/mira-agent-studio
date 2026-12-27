package io.mira.platform.knowledge;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.BoundedJson;
import io.mira.platform.Failure;
import io.mira.platform.Json;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Transport and product registry. Callers must establish authorization before sending. */
public final class Products implements AutoCloseable {
    public static final String PROBE = "mira-connectivity-probe";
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
        return BoundedJson.send(client, request, timeoutMs);
    }

    @Override
    public void close() {
        client.shutdownNow();
    }
}
