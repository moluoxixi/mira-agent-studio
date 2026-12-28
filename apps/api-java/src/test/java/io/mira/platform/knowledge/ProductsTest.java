package io.mira.platform.knowledge;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.net.httpserver.HttpServer;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

class ProductsTest {
    private static final String DOCUMENT =
            """
            {"documentId":"doc","chunkId":"p","title":"标题","text":"正文","score":0.8}
            """;
    private static final String EXTERNAL = "{\"version\":1,\"items\":[" + DOCUMENT + "]}";
    private static final String TOKEN = "local-provider-fixture";
    private static final Map<String, String> CHUNK =
            Map.of("id", "p", "document_id", "doc", "dataset_id", "dataset", "content", "正文");
    private final Products registry = new Products();
    private final AtomicInteger requests = new AtomicInteger();
    private final CountDownLatch release = new CountDownLatch(1);
    private HttpServer server;
    private String base;
    private volatile String path;
    private volatile byte[] payload;
    private volatile String authorization;
    private volatile byte[] response;
    private volatile int status = 200;
    private volatile boolean stall;

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 8);
        server.createContext(
                "/",
                exchange -> {
                    try (exchange) {
                        requests.incrementAndGet();
                        authorization = exchange.getRequestHeaders().getFirst("Authorization");
                        path = exchange.getRequestURI().toString();
                        payload = exchange.getRequestBody().readAllBytes();
                        if (status == 307)
                            exchange.getResponseHeaders().set("Location", base + "other");
                        byte[] reply = response;
                        exchange.sendResponseHeaders(status, reply.length);
                        if (stall) {
                            try {
                                release.await(3, TimeUnit.SECONDS);
                            } catch (InterruptedException e) {
                                Thread.currentThread().interrupt();
                            }
                        }
                        exchange.getResponseBody().write(reply);
                    }
                });
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort() + "/prefix/";
    }

    @AfterEach
    void stop() {
        release.countDown();
        registry.close();
        server.stop(0);
    }

    private List<Hit> query(String provider, String body) {
        response = body.getBytes(StandardCharsets.UTF_8);
        return run(provider, 3000);
    }

    private List<Hit> run(String provider, int timeout) {
        return registry.retrieve(provider, base, "dataset", TOKEN, timeout, "问题");
    }

    private void verify(String product, String suffix, String request, String body)
            throws Exception {
        var result = query(product, body);
        assertEquals(List.of(new Hit("doc", "p", "标题", "正文", 0.8)), result);
        assertEquals("/prefix/" + suffix, path);
        assertEquals("Bearer " + TOKEN, authorization);
        assertEquals(Json.object(request.getBytes(StandardCharsets.UTF_8)), Json.object(payload));
    }

    @Test
    void productSpecificBodiesAndCommonResult() throws Exception {
        assertEquals(List.of("ragflow", "dify", "fastgpt"), registry.installed());
        verify(
                "ragflow",
                "api/v1/retrieval",
                """
                {"question":"问题","dataset_ids":["dataset"],"page_size":4,"page":1,"highlight":false}
                """,
                """
                {"code":0,"data":{"chunks":[{"dataset_id":"dataset","document_id":"doc","id":"p",
                   "document_keyword":"标题","content":"正文","similarity":0.8}]}}
                """);
        verify(
                "dify",
                "v1/datasets/dataset/retrieve",
                """
                {"query":"问题"}
                """,
                """
{"records":[{"score":0.8,"segment":{"id":"p","dataset_id":"dataset","document_id":"doc",
   "document":{"id":"doc","name":"标题"},"content":"正文","enabled":true,"disabled_at":null}}]}
""");
        verify(
                "fastgpt",
                "api/core/dataset/search",
                """
                {"scope":{"datasetIds":["dataset"]},"query":{"text":"问题"}}
                """,
                """
{"code":200,"data":{"list":[{"id":"p","datasetId":"dataset","collectionId":"doc",
   "sourceName":"标题","q":"正文","indexStatus":"indexed","score":[{"value":0.8},{"value":1.0}]}]}}
""");
        verify(
                "knowledge-api",
                "",
                """
                {"version":1,"query":"问题","limit":4}
                """,
                EXTERNAL);
        assertEquals(4, requests.get());
    }

    @Test
    void verifyEchoedScopesAndAggregationsEvenWhenNoRowsMatch() {
        assertTrue(
                query(
                                "ragflow",
                                """
{"code":0,"data":{"chunks":[],"dataset_ids":["dataset"],"doc_aggs":[{"dataset_id":"dataset"}]}}
""")
                        .isEmpty());
        for (var data :
                List.of(
                        Map.of("chunks", List.of(), "dataset_ids", List.of("dataset", "foreign")),
                        Map.of(
                                "chunks",
                                List.of(),
                                "doc_aggs",
                                List.of(Map.of("dataset_id", "foreign"))))) {
            response = Json.bytes(Map.of("code", 0, "data", data));
            assertEquals(
                    "SOURCE_MISMATCH",
                    assertThrows(Failure.class, () -> run("ragflow", 3000)).code);
        }
        String mixed =
                """
                {"code":200,"data":{"list":[],"scope":{"datasetIds":["foreign"]}}}
                """;
        assertEquals(
                "SOURCE_MISMATCH", assertThrows(Failure.class, () -> query("fastgpt", mixed)).code);
        assertEquals(4, requests.get());
    }

    private List<Hit> indexed(List<String> ids) {
        return registry.retrieveDocuments("ragflow", base, "dataset", TOKEN, 3000, "问题", ids);
    }

    @Test
    void documentScopeIsMandatoryAndBounded() {
        List<String> ids = new ArrayList<>(List.of("doc"));
        for (int i = 0; i < 100; i++) ids.add("key_" + i);
        for (List<String> invalid :
                Arrays.asList(
                        ids,
                        List.<String>of(),
                        List.of("doc", "doc"),
                        List.of(""),
                        List.of(" "),
                        List.of("d/0"),
                        List.of("d".repeat(97)),
                        Arrays.asList("doc", null),
                        null)) {
            assertEquals(
                    "CAPABILITY_UNAVAILABLE",
                    assertThrows(Failure.class, () -> indexed(invalid)).code);
        }
        for (String other : List.of("dify", "fastgpt", "knowledge-api", "missing")) {
            assertEquals(
                    "CAPABILITY_UNAVAILABLE",
                    assertThrows(
                                    Failure.class,
                                    () ->
                                            registry.retrieveDocuments(
                                                    other,
                                                    base,
                                                    "dataset",
                                                    TOKEN,
                                                    3000,
                                                    "问题",
                                                    List.of("doc")))
                            .code);
        }
        for (String bad : Arrays.asList("a,b", "", null)) {
            assertEquals(
                    "CAPABILITY_UNAVAILABLE",
                    assertThrows(
                                    Failure.class,
                                    () ->
                                            registry.retrieveDocuments(
                                                    "ragflow",
                                                    base,
                                                    bad,
                                                    TOKEN,
                                                    3000,
                                                    "问题",
                                                    List.of("doc")))
                            .code);
        }
        assertEquals(0, requests.get());
    }

    @Test
    void documentScopeIsPinnedInASingleRequestAndDoesNotChangeTheDirectConnector()
            throws Exception {
        List<String> ids = new ArrayList<>(List.of("doc"));
        for (int i = 0; i < 99; i++) ids.add("key_" + i);
        response =
                Json.bytes(
                        Map.of(
                                "code",
                                0,
                                "data",
                                Map.of(
                                        "chunks",
                                        List.of(CHUNK),
                                        "doc_aggs",
                                        List.of(Map.of("doc_id", "doc", "count", 1)))));
        assertEquals(List.of(new Hit("doc", "p", "doc", "正文", 0)), indexed(ids));
        assertEquals("/prefix/api/v1/retrieval", path);
        assertEquals("Bearer " + TOKEN, authorization);
        assertEquals(
                Json.object(
                        Json.bytes(
                                Map.of(
                                        "question",
                                        "问题",
                                        "dataset_ids",
                                        List.of("dataset"),
                                        "document_ids",
                                        ids,
                                        "page",
                                        1,
                                        "page_size",
                                        4,
                                        "highlight",
                                        false,
                                        "include_knowledge_compilation",
                                        false))),
                Json.object(payload));
        var current = new Ragflow(ids);
        ids.clear();
        assertEquals(
                100,
                ((List<?>) current.request(base, "dataset", "问题").body().get("document_ids"))
                        .size());
        response = Json.bytes(Map.of("code", 0, "data", Map.of("chunks", List.of())));
        assertTrue(indexed(List.of("doc")).isEmpty());
        assertTrue(run("ragflow", 3000).isEmpty());
        assertFalse(Json.object(payload).has("document_ids"));
        assertFalse(Json.object(payload).has("include_knowledge_compilation"));
        assertEquals(3, requests.get());
    }

    @Test
    void checkAllDocumentsAndAggregationsBeforeSizeLimits() {
        var other =
                Map.of(
                        "id",
                        "hidden",
                        "document_id",
                        "unlisted",
                        "dataset_id",
                        "dataset",
                        "content",
                        "额外文档");
        var foreign =
                Map.of(
                        "id",
                        "hidden",
                        "document_id",
                        "doc",
                        "dataset_id",
                        "another",
                        "content",
                        "另一库");
        var bad =
                List.of(
                        Map.of("chunks", List.of(other, CHUNK)),
                        Map.of("chunks", List.of(CHUNK, CHUNK, CHUNK, CHUNK, other)),
                        Map.of("chunks", List.of(CHUNK, CHUNK, CHUNK, CHUNK, CHUNK, foreign)),
                        Map.of("chunks", List.of(Map.of("document_id", "doc"))),
                        Map.of("chunks", List.of(Map.of("dataset_id", "dataset"))),
                        Map.of(
                                "chunks",
                                List.of(CHUNK),
                                "doc_aggs",
                                List.of(Map.of("doc_id", "doc"), Map.of("doc_id", "other"))),
                        Map.of(
                                "chunks",
                                List.of(CHUNK),
                                "doc_aggs",
                                List.of(Map.of("doc_id", "doc", "dataset_id", "other"))),
                        Map.of(
                                "chunks",
                                List.of(Map.of("source_doc_ids", List.of("doc", "other")))),
                        Map.of("chunks", List.of(CHUNK), "document_ids", List.of("doc", "other")),
                        Map.of(
                                "chunks",
                                List.of(CHUNK),
                                "dataset_ids",
                                List.of("dataset", "other")));
        for (var data : bad) {
            response = Json.bytes(Map.of("code", 0, "data", data));
            assertEquals(
                    "SOURCE_MISMATCH",
                    assertThrows(Failure.class, () -> indexed(List.of("doc"))).code);
        }
        assertEquals(bad.size(), requests.get());
    }

    @Test
    void neverCropIndexedContentBeforeLocalAuthorization() {
        var exact = "📚".repeat(800);
        var row =
                Map.of("id", "p", "document_id", "doc", "dataset_id", "dataset", "content", exact);
        response =
                Json.bytes(
                        Map.of("code", 0, "data", Map.of("chunks", List.of(row, row, row, row))));
        assertEquals(exact, indexed(List.of("doc")).getLast().text());
        response =
                Json.bytes(
                        Map.of(
                                "code",
                                0,
                                "data",
                                Map.of("chunks", List.of(row, row, row, row, row))));
        assertEquals(
                "UPSTREAM_INVALID",
                assertThrows(Failure.class, () -> indexed(List.of("doc"))).code);
        var longer =
                Map.of(
                        "id",
                        "p",
                        "document_id",
                        "doc",
                        "dataset_id",
                        "dataset",
                        "content",
                        exact + "x");
        response = Json.bytes(Map.of("code", 0, "data", Map.of("chunks", List.of(longer))));
        assertEquals(
                "UPSTREAM_INVALID",
                assertThrows(Failure.class, () -> indexed(List.of("doc"))).code);
        assertEquals(exact, run("ragflow", 3000).getFirst().text());
        assertEquals(4, requests.get());
    }

    @Test
    void rejectExplicitlyDisabledOrStaleItemsAndUnsupportedProtocol() {
        String disabled =
                """
{"records":[{"score":0.8,"segment":{"id":"p","document_id":"doc",
   "document":{"id":"doc","name":"标题"},"content":"正文","enabled":true,"disabled_at":1724950290}}]}
""";
        String rebuilding =
                """
{"code":200,"data":{"list":[{"id":"p","datasetId":"dataset","collectionId":"doc",
   "sourceName":"标题","q":"正文","indexStatus":"rebuildIndexFailed","score":[{"value":0.8}]}]}}
""";
        String unsupported =
                """
                {"version":2,"items":[],"data":{"datasetId":"other"}}
                """;
        String missingId =
                """
                {"records":[{"segment":{"id":"p","document":{"id":"doc"},"content":"正文"}}]}
                """;
        assertEquals(
                "UPSTREAM_INVALID",
                assertThrows(Failure.class, () -> query("dify", missingId)).code);
        assertEquals(
                "SOURCE_MISMATCH", assertThrows(Failure.class, () -> query("dify", disabled)).code);
        assertEquals(
                "SOURCE_MISMATCH",
                assertThrows(Failure.class, () -> query("fastgpt", rebuilding)).code);
        assertEquals(
                "UPSTREAM_INVALID",
                assertThrows(Failure.class, () -> query("knowledge-api", unsupported)).code);
    }

    @Test
    void noFallbackOrSilentFilter() {
        assertThrows(Failure.class, () -> run("unknown", 1000));
        assertThrows(
                Failure.class, () -> registry.retrieve("dify", base, "../test", TOKEN, 1000, "x"));
        assertEquals(0, requests.get());
        String five = "{\"version\":1,\"items\":[" + (DOCUMENT + ",").repeat(4) + DOCUMENT + "]}";
        assertEquals(4, query("knowledge-api", five).size());
        String hidden = five.substring(0, five.lastIndexOf('{')) + "{\"datasetId\":\"other\"}]}";
        assertEquals(
                "SOURCE_MISMATCH",
                assertThrows(Failure.class, () -> query("knowledge-api", hidden)).code);
        assertEquals(2, requests.get());
    }

    @Test
    void everySupplierMustRespectItsRegisteredScope() {
        String[] examples = {
            "ragflow", "{\"code\":0,\"data\":{\"chunks\":[{\"id\":\"p\"}]}}",
            "fastgpt", "{\"code\":200,\"data\":{\"list\":[{\"datasetId\":\"other\"}]}}",
            "dify",
                    "{\"records\":[{\"segment\":{\"document_id\":\"x\",\"document\":{\"id\":\"y\"}}}]}",
            "knowledge-api", "{\"datasetId\":\"other\",\"version\":1,\"items\":[]}"
        };
        for (int i = 0; i < examples.length; i += 2) {
            String provider = examples[i], body = examples[i + 1];
            assertEquals(
                    "SOURCE_MISMATCH",
                    assertThrows(Failure.class, () -> query(provider, body)).code);
        }
    }

    @ParameterizedTest
    @CsvSource({
        "429,RATE_LIMITED",
        "408,UPSTREAM_TIMEOUT",
        "504,UPSTREAM_TIMEOUT",
        "503,CAPABILITY_UNAVAILABLE",
        "307,CAPABILITY_UNAVAILABLE"
    })
    void noRedirectsNoProviderErrorLeaks(int upstream, String expected) {
        status = upstream;
        Failure failure = assertThrows(Failure.class, () -> query("knowledge-api", TOKEN));
        assertEquals(expected, failure.code);
        assertEquals(expected, failure.getMessage());
        assertEquals(1, requests.get());
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "[]",
                "{}",
                "{\"version\":1,\"items\":null}",
                "{\"version\":1,\"items\":[{}]}",
                "{\"version\":2,\"vers\\u0069on\":1,\"items\":[]}",
                "{\"version\":1,\"items\":[]}{}"
            })
    void malformedIsDistinctFromEmpty(String body) {
        assertEquals(
                "UPSTREAM_INVALID",
                assertThrows(Failure.class, () -> query("knowledge-api", body)).code);
        assertEquals(List.of(), query("knowledge-api", "{\"version\":1,\"items\":[]}"));
    }

    @Test
    void boundedBytesUtf8AndCodePoints() {
        String text = EXTERNAL.replace("正文", "📚".repeat(803)).replace("标题", "𠮷".repeat(160));
        var hit = query("knowledge-api", text).getFirst();
        assertEquals("📚".repeat(800), hit.text());
        assertEquals("𠮷".repeat(120), hit.title());

        byte[] body = EXTERNAL.getBytes(StandardCharsets.UTF_8);
        response = Arrays.copyOf(body, 1 << 20);
        Arrays.fill(response, body.length, response.length, (byte) ' ');
        assertEquals(1, run("knowledge-api", 3000).size());
        response = Arrays.copyOf(response, response.length + 1);
        response[response.length - 1] = ' ';
        assertEquals(
                "UPSTREAM_INVALID",
                assertThrows(Failure.class, () -> run("knowledge-api", 3000)).code);
        body[EXTERNAL.indexOf("标题")] = (byte) 0xff;
        response = body;
        assertEquals(
                "UPSTREAM_INVALID",
                assertThrows(Failure.class, () -> run("knowledge-api", 3000)).code);
    }

    @Test
    void rejectingAnErrorBodyReleasesTheConnectionForTheNextRequest() {
        status = 429;
        response = new byte[4 << 20];
        assertEquals("RATE_LIMITED",
                assertThrows(Failure.class, () -> run("knowledge-api", 3000)).code);
        status = 200;
        assertEquals(1, query("knowledge-api", EXTERNAL).size());
        assertEquals(2, requests.get());
    }

    @Test
    void timeoutAppliesAfterHeaders() {
        stall = true;
        response = EXTERNAL.getBytes(StandardCharsets.UTF_8);
        assertEquals(
                "UPSTREAM_TIMEOUT",
                assertThrows(Failure.class, () -> run("knowledge-api", 300)).code);
    }
}
