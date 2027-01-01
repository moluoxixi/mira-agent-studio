package io.mira.platform.enterprise;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpServer;

import io.mira.platform.access.Access;
import io.mira.platform.access.AccessJournal;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.ControlConfig;
import io.mira.platform.core.Database;
import io.mira.platform.core.InstallationTest;
import io.mira.platform.http.BusinessModules;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.math.BigInteger;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

class EnterpriseTest {
    @TempDir Path folder;
    private static final String TOKEN = "b".repeat(64);
    private static final String CALLBACK = "y".repeat(43);
    private static final String CHECK = "/api/gateway/dispatch-authorizations/check";
    private static final String CONSUME = "/api/gateway/dispatch-authorizations/consume";

    private ControlConfig config(int port) throws Exception {
        var gateway = Files.writeString(folder.resolve("enterprise.json"), """
              {"tenant":"north","clientId":"app","gateway":"http://127.0.0.1:%d",
               "gatewayKey":"%s","callbackKey":"%s"}
            """.formatted(port, "x".repeat(43), CALLBACK));
        Files.setPosixFilePermissions(gateway, PosixFilePermissions.fromString("rw-------"));
        return ControlConfig.load(Files.writeString(folder.resolve("profile.json"), """
            {"schemaVersion":"DB03","dialect":"sqlite","installationId":"unit","keyEnv":"DATA",
             "capabilities":["access","budget","enterprise"],"rehearsal":true,
             "tenants":[{"tenant":"north","budgetE8":10,"members":[
             {"actor":"a","tokenEnv":"USER","space":"sales","permissions":[
             "enterprise.read","enterprise.write","enterprise.confirm","enterprise.receipt"]}],
             "spaces":[{"spaceId":"sales","name":"sales","owner":"a","members":["a"]}]}]}
            """), Map.of("DATA","a".repeat(64), "USER", TOKEN, "MIRA_DB03_GATEWAY_CONFIG", gateway.toString()));
    }

    private static ObjectNode json(Object value) throws Exception {
        return Json.object(Json.bytes(value));
    }

    private static final class Job implements EnterpriseJobs {
        private final Database db;
        private final Actor owner;
        private final String id;
        private final String tool;
        private final List<String> events = new ArrayList<>();
        private final ObjectNode state = DomainInput.object();
        private boolean readOnly;

        Job(Database db, Actor owner, String id, String tool) {
            this.db = db;
            this.owner = owner;
            this.id = id;
            this.tool = tool;
        }

        public JsonNode binding(Actor actor, String job, String requested) {
            requireTool(actor, job, requested);
            return bindingOf(requested);
        }

        public void requireTool(Actor actor, String job, String requested) {
            if (readOnly) throw Failure.forbidden();
            requireReceipt(actor, job, requested);
        }

        public void requireReceipt(Actor actor, String job, String requested) {
            assertTrue(Thread.holdsLock(db));
            if (!owner.equals(actor) || !id.equals(job) || !tool.equals(requested))
                throw Failure.forbidden();
        }

        public ObjectNode purchaseState(Actor actor, String job) {
            requireReceipt(actor, job, "purchase_fulfillment");
            return state;
        }

        public void toolResult(Actor actor, String job, String call, String status, String order) {
            requireReceipt(actor, job, tool);
            state.put("callId", call);
            events.add(status);
        }
    }

    private static JsonNode bindingOf(String key) {
        try {
            for (var item :
                    Json.object(
                                    """
                 {
                   "tools": [
                     {
                       "installation": "workbench",
                       "scope": "sales",
                       "serviceId": "stock",
                       "version": 1,
                       "name": "stock_lookup",
                       "toolVersion": 1,
                       "routeRevision": 1,
                       "serviceDigest": "k0Xa3PZUqzYTUgvR0Oy45oTkPW5X81FI2p9dS1r1qfo",
                       "routeDigest": "osSjR1mrB0e10ozsPSWxt1V3-7wZSwWVRyg6v0vexEE",
                       "definitionDigest": "6qFs4S27ORzxDT0T82q0LQopbe6v1lNZpU1yAss1Iic",
                       "grantRevision": 1,
                       "fields": [
                         "sku",
                         "name",
                         "warehouse",
                         "unit",
                         "bin",
                         "available",
                         "updated"
                       ],
                       "parameters": [
                         {
                           "name": "sku",
                           "choices": []
                         }
                       ],
                       "policy": {
                         "action": "stock.read",
                         "revision": 1,
                         "effect": "read",
                         "reviews": 1,
                         "intent": false,
                         "enterprise": false,
                         "lookup": false,
                         "idempotency": "none"
                       },
                       "purpose": "仓储业务",
                       "forbidden": [],
                       "required": [
                         "stock"
                       ]
                     },
                     {
                       "installation": "workbench",
                       "scope": "sales",
                       "serviceId": "stock",
                       "version": 1,
                       "name": "stock_availability",
                       "toolVersion": 1,
                       "routeRevision": 1,
                       "serviceDigest": "k0Xa3PZUqzYTUgvR0Oy45oTkPW5X81FI2p9dS1r1qfo",
                       "routeDigest": "iB1FFD7en2clWxVr7ZfAzpweMOODyJT6oUlzrFxaJDE",
                       "definitionDigest": "vXWNyLnWqg-dW6doteStGmLzij4MsF1im2aBjYwDVno",
                       "grantRevision": 1,
                       "fields": [
                         "sku",
                         "available",
                         "unit"
                       ],
                       "parameters": [
                         {
                           "name": "sku",
                           "choices": []
                         }
                       ],
                       "policy": {
                         "action": "stock.read",
                         "revision": 1,
                         "effect": "read",
                         "reviews": 1,
                         "intent": false,
                         "enterprise": false,
                         "lookup": false,
                         "idempotency": "none"
                       },
                       "purpose": "仓储业务",
                       "forbidden": [],
                       "required": [
                         "stock"
                       ]
                     },
                     {
                       "installation": "workbench",
                       "scope": "sales",
                       "serviceId": "stock",
                       "version": 1,
                       "name": "get_outbound",
                       "toolVersion": 1,
                       "routeRevision": 1,
                       "serviceDigest": "k0Xa3PZUqzYTUgvR0Oy45oTkPW5X81FI2p9dS1r1qfo",
                       "routeDigest": "2_2g94zh_3j7SDjwef3x6F43siMVq3WvZPl-ahGp8Ak",
                       "definitionDigest": "pa1ukZLV-g3ChGcEaKRj0hUAuXApGkFy2lGFj_mVnCs",
                       "grantRevision": 1,
                       "fields": [
                         "operationId",
                         "status",
                         "revision",
                         "intentRevision",
                         "application",
                         "sku",
                         "quantity",
                         "before",
                         "after",
                         "receipt",
                         "original"
                       ],
                       "parameters": [
                         {
                           "name": "operationId",
                           "choices": []
                         }
                       ],
                       "policy": {
                         "action": "stock.receipt",
                         "revision": 1,
                         "effect": "read",
                         "reviews": 1,
                         "intent": false,
                         "enterprise": false,
                         "lookup": false,
                         "idempotency": "none"
                       },
                       "purpose": "仓储业务",
                       "forbidden": [],
                       "required": [
                         "stock"
                       ]
                     },
                     {
                       "installation": "workbench",
                       "scope": "sales",
                       "serviceId": "stock",
                       "version": 1,
                       "name": "submit_outbound",
                       "toolVersion": 1,
                       "routeRevision": 1,
                       "serviceDigest": "k0Xa3PZUqzYTUgvR0Oy45oTkPW5X81FI2p9dS1r1qfo",
                       "routeDigest": "0rI4aIBstNW3MFEIQ1VH5wulBKsWI4ZDds7ZzZIYzJ4",
                       "definitionDigest": "rgh2McTZ5KxKxPxAjAOj4QGbi7M51FV2abEnPzJGfQk",
                       "grantRevision": 1,
                       "fields": [
                         "operationId",
                         "status",
                         "revision",
                         "intentRevision",
                         "application"
                       ],
                       "parameters": [
                         {
                           "name": "sku",
                           "choices": []
                         },
                         {
                           "name": "quantity",
                           "choices": []
                         }
                       ],
                       "policy": {
                         "action": "stock.submit",
                         "revision": 1,
                         "effect": "write",
                         "reviews": 2,
                         "intent": true,
                         "enterprise": true,
                         "lookup": true,
                         "idempotency": "operationId"
                       },
                       "purpose": "仓储业务",
                       "forbidden": [],
                       "required": [
                         "stock"
                       ]
                     }
                   ]
                 }
                 """
                                            .getBytes(StandardCharsets.UTF_8))
                            .path("tools")) if (item.path("name").asText().equals(key)) return item;
        } catch (Exception failure) {
            throw new AssertionError(failure);
        }
        throw new AssertionError(key);
    }

    @Test
    void gatewayReadsBoundedJsonAndPreservesStatusCodes() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var gateway = EnterpriseGateway.load(config(server.getAddress().getPort())).get("north");
        var release = new CountDownLatch(1);
        var expired = new AtomicBoolean();
        var requests = new AtomicInteger();
        int limit = 1_048_576;
        server.createContext("/gateway/v1/", exchange -> {
            try (exchange) {
                requests.incrementAndGet();
                var path = exchange.getRequestURI().getPath();
                var action = path.substring(path.lastIndexOf('/') + 1);
                if (action.startsWith("status-")) {
                    exchange.sendResponseHeaders(Integer.parseInt(action.substring(7)), -1);
                    return;
                }
                exchange.sendResponseHeaders(200, 0);
                var body = exchange.getResponseBody();
                if (action.equals("invalid")) {
                    body.write('[');
                    return;
                }
                body.write(("{}" + " ".repeat(limit - 2)).getBytes(StandardCharsets.UTF_8));
                if (action.equals("overflow")) {
                    body.write(' ');
                    body.flush();
                    // A client that waits for EOF instead of enforcing the limit will fail this check.
                    if (!release.await(10, TimeUnit.SECONDS)) expired.set(true);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        server.start();
        try {
            var input = new byte[0];
            assertTrue(gateway.post("exact", input).isEmpty());
            var statuses = Map.of(400, 400, 403, 403, 404, 404, 409, 409, 429, 429, 504, 504, 201, 503);
            for (var status : statuses.entrySet())
                assertEquals(status.getValue(), assertThrows(Failure.class,
                        () -> gateway.post("status-" + status.getKey(), input)).status);
            assertEquals(502, assertThrows(Failure.class, () -> gateway.post("overflow", input)).status);
            assertTrue(!expired.get(), "gateway waited for EOF after the limit");
            release.countDown();
            assertEquals(502, assertThrows(Failure.class, () -> gateway.post("invalid", input)).status);
            assertEquals(statuses.size() + 3, requests.get());
        } finally {
            release.countDown();
            server.stop(0);
        }
    }

    @Test
    void publicationUsesExactEnabledToolsAndApprovedFieldSnapshot() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var config = config(server.getAddress().getPort());
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("control.db"),
                        config)) {
            var access = new Access(db, config);
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var api =
                    new Enterprise(
                            db,
                            access,
                            new Budget(db, access, BusinessModules.billing(db)),
                            BusinessModules.orders(db));
            var tools = json(Map.of("tools", List.of(bindingOf("stock_lookup")))).path("tools");
            var revision = new AtomicInteger(1);
            server.createContext(
                    "/gateway/v1/onboarding",
                    exchange -> {
                        try (exchange) {
                            var requested = Json.object(exchange.getRequestBody().readAllBytes());
                            assertEquals("checkBindings", requested.path("op").asText());
                            assertEquals(tools, requested.path("input").path("bindings"));
                            byte[] response =
                                    Json.bytes(
                                            Map.of(
                                                    "state",
                                                    "verified",
                                                    "digest",
                                                    "x".repeat(42) + revision.get(),
                                                    "proofs",
                                                    java.util.Collections.singletonList(null)));
                            exchange.sendResponseHeaders(200, response.length);
                            exchange.getResponseBody().write(response);
                        }
                    });
            server.start();
            assertThrows(Failure.class, () -> db.transaction(() -> api.requireTools(actor, tools)));
            api.refreshTools(actor, actor.actor(), tools);
            var first = db.transaction(() -> api.requireTools(actor, tools));
            var other =
                    json(Map.of("tools", List.of(bindingOf("stock_availability")))).path("tools");
            assertThrows(Failure.class, () -> db.transaction(() -> api.requireTools(actor, other)));
            revision.incrementAndGet();
            api.refreshTools(actor, actor.actor(), tools);
            assertTrue(!first.equals(db.transaction(() -> api.requireTools(actor, tools))));
        } finally {
            server.stop(0);
        }
    }

    private static Headers callbackHeaders() {
        var headers = new Headers();
        headers.set("Authorization", "Basic " + Base64.getEncoder().encodeToString(
                ("app:" + CALLBACK).getBytes(StandardCharsets.UTF_8)));
        return headers;
    }

    @Test
    void registeredRowsMatchAllApprovedScalarFieldsBeforeStorage() throws Exception {
        var binding = json(Map.of("fields", List.of("sku", "available", "stocked")));
        var row = json(Map.of("sku", "MILK-01", "available", 120, "stocked", true));
        var page = DomainInput.object();
        var rows = page.putArray("rows");
        for (int i = 0; i < 100; i++) rows.add(row);
        rows.set(0, row.deepCopy().put("sku", "x".repeat(512)).put("available", 10.0));
        assertEquals(rows, EnterpriseOrders.checkedRows(page, binding));
        page.put("extra", "no");
        assertThrows(Failure.class, () -> EnterpriseOrders.checkedRows(page, binding));
        page.remove("extra");
        for (var invalid : List.of(row.deepCopy().putNull("available"),
                row.deepCopy().put("available", 9_007_199_254_740_992L),
                row.deepCopy().put("available", 0.5),
                row.deepCopy().put("sku", "x".repeat(513)),
                row.deepCopy().put("sku", "row\nbreak"),
                row.deepCopy().put("bin", "extra"), row.deepCopy().without("sku"))) {
            rows.set(99, invalid);
            assertEquals("UPSTREAM_INVALID", assertThrows(Failure.class,
                    () -> EnterpriseOrders.checkedRows(page, binding)).code);
        }
        rows.set(99, row);
        rows.add(row);
        assertThrows(Failure.class, () -> EnterpriseOrders.checkedRows(page, binding));
    }

    @Test
    void siteUsesOnlyTheVisitorsLiveGrantAndNarrowProjection() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var config = config(server.getAddress().getPort());
        var headers = callbackHeaders();
        var calls = new AtomicInteger();
        var checks = new AtomicInteger();
        var errors = new AtomicReference<Throwable>();
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("control.db"),
                        config)) {
            var access = new Access(db, config);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var api = new Enterprise(db, access, budget, BusinessModules.orders(db));
            Runnable verify = () -> {
                assertTrue(Thread.holdsLock(db));
                checks.incrementAndGet();
            };
            server.createContext("/gateway/v1/invocations", exchange -> {
                try (exchange) {
                    int attempt = calls.incrementAndGet();
                    byte[] bytes = exchange.getRequestBody().readAllBytes();
                    var body = Json.object(bytes);
                    assertEquals("stock_availability", body.path("tool").asText());
                    var check = body.deepCopy().retain("tenant", "actor", "action", "callId", "permitId")
                            .put("requestHash", EnterpriseGateway.digest(bytes))
                            .put("client", "app").put("dispatchEpoch", "site-send-" + attempt)
                            .put("operationId", "").put("interactionId", "").put("intentRevision", 0);
                    api.gateway(CHECK, headers, check);
                    api.gateway(CONSUME, headers, check);
                    if (attempt == 1)
                        assertEquals("DELIVERY_UNKNOWN", assertThrows(Failure.class,
                                () -> api.siteInventory(actor, "request1", "MILK-01", true, verify)).code);
                    long available = attempt == 1 ? 120 : 9_007_199_254_740_992L;
                    byte[] response = Json.bytes(Map.of("sku","MILK-01","available",available,"unit","盒","bin","private"));
                    exchange.sendResponseHeaders(200, response.length);
                    exchange.getResponseBody().write(response);
                } catch (Throwable failure) {
                    errors.set(failure);
                }
            });
            server.start();
            assertEquals("DELIVERY_UNKNOWN", assertThrows(Failure.class,
                    () -> api.siteInventory(actor, "request1", "MILK-01", true, verify)).code);
            assertEquals(0, calls.get());
            var stock = api.siteInventory(actor, "request1", "MILK-01", false, verify);
            if (errors.get() != null) throw new AssertionError(errors.get());
            assertEquals(json(Map.of("sku","MILK-01","available",120,"unit","盒")), stock);
            assertTrue(checks.get() >= 4);
            for (boolean lookupOnly : new boolean[] {false, true}) {
                assertEquals(stock, api.siteInventory(actor, "request1", "MILK-01", lookupOnly, verify));
                assertEquals(409, assertThrows(Failure.class,
                        () -> api.siteInventory(actor, "request1", "OAT-04", lookupOnly, verify)).status);
                assertEquals(403, assertThrows(Failure.class,
                        () -> api.siteInventory(actor, "request1", "MILK-01", lookupOnly,
                                () -> {throw Failure.forbidden();})).status);
            }
            assertEquals(1, calls.get());
            assertEquals(1L, budget.balance(actor).get("spentE8"));
            var malformed = assertThrows(Failure.class,
                    () -> api.siteInventory(actor, "request2", "MILK-01", false, verify));
            if (errors.get() != null) throw new AssertionError(errors.get());
            assertEquals("UPSTREAM_INVALID", malformed.code);
            assertEquals("DELIVERY_UNKNOWN", assertThrows(Failure.class,
                    () -> api.siteInventory(actor, "request2", "MILK-01", true, verify)).code);
            assertEquals(2, calls.get());
            var site =
                    db.transaction(
                            () ->
                                    new EnterpriseStore(db)
                                            .read(
                                                    new EnterpriseStore.EnterpriseSite(
                                                            actor.tenant(),
                                                            "app",
                                                            actor.space(),
                                                            actor.actor(),
                                                            "request1")));
            api.attach(new Job(db, actor, "lookup", "stock_availability"));
            var receipt = json(Map.of("id", site.call_id()));
            assertEquals(404, assertThrows(Failure.class,
                    () -> api.handle(actor, "enterprise.receipt", receipt)).status);
        } finally {
            server.stop(0);
        }
    }

    @Test
    void lookupCompletesWithTheActualPendingStatusAndCannotClaimExecution() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var config = config(server.getAddress().getPort());
        var headers = callbackHeaders();
        var errors = new AtomicReference<Throwable>();
        var calls = new AtomicInteger();
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("control.db"),
                        config)) {
            var access = new Access(db, config);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var api = new Enterprise(db, access, budget, BusinessModules.orders(db));
            var job = new Job(db, actor, "lookup", "get_outbound");
            api.attach(job);
            server.createContext("/gateway/v1/invocations", exchange -> {
                try (exchange) {
                    calls.incrementAndGet();
                    byte[] bytes = exchange.getRequestBody().readAllBytes();
                    var check = Json.object(bytes).retain("tenant", "actor", "action", "callId", "permitId")
                            .put("requestHash", EnterpriseGateway.digest(bytes)).put("client", "app")
                            .put("dispatchEpoch", "lookup").put("operationId", "original")
                            .put("interactionId", "").put("intentRevision", 1);
                    api.gateway(CHECK, headers, check);
                    api.gateway(CONSUME, headers, check);
                    byte[] response = Json.bytes(Map.of("operationId", "original", "status", "pending",
                            "revision", 2, "privateField", "redacted"));
                    exchange.sendResponseHeaders(200, response.length);
                    exchange.getResponseBody().write(response);
                } catch (Throwable failure) {
                    errors.set(failure);
                }
            });
            disclosure(server, "original");
            server.start();
            var input = json(Map.of("jobId", "lookup", "requestId", "start", "step", "stock", "ordinal", 1,
                    "tool", "get_outbound", "args", Map.of("operationId", "original")));
            var item = json(api.handle(actor, "enterprise.prepare", input));
            String call = item.path("id").asText();
            var send = json(Map.of("id", call, "requestId", "send", "expectedRevision", 1));
            var reply = json(api.handle(actor, "enterprise.dispatch", send));
            if (errors.get() != null) throw new AssertionError(errors.get());
            assertEquals("succeeded", reply.path("status").asText());
            assertEquals("pending", reply.path("businessStatus").asText());
            assertEquals("出库单 original 等待审批。", db.transaction(() -> api.receiptText(actor, call)));
            var snapshot = json(api.handle(actor, "enterprise.receipt", json(Map.of("id", call))));
            assertTrue(!snapshot.toString().contains("redacted"));
            assertEquals("pending", snapshot.path("result").path("status").asText());
            assertEquals(1, calls.get());
            assertEquals(List.of("ready", "succeeded"), job.events);
        } finally {
            server.stop(0);
        }
    }

    @Test
    void purchaseRequiresClaimedExecutionAndOnlyFinalShipmentCanResume() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var config = config(server.getAddress().getPort());
        var errors = new AtomicReference<Throwable>();
        var calls = new AtomicInteger();
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("control.db"),
                        config)) {
            var access = new Access(db, config);
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var api =
                    new Enterprise(
                            db,
                            access,
                            new Budget(db, access, BusinessModules.billing(db)),
                            BusinessModules.orders(db));
            var job = new Job(db, actor, "job", "purchase_fulfillment");
            job.state.put("state", "waiting").put("purchaseStep", "purchase").put("attemptId", "attempt");
            api.attach(job);
            var input = json(Map.of("jobId", "job", "requestId", "start", "step", "purchase", "ordinal", 1,
                    "tool", job.tool, "args", Map.of("sku", "MILK-01", "quantity", 1,
                            "reference", "ref", "destination", "depot")));
            var prepared = json(api.handle(actor, "enterprise.prepare", input));
            String call = prepared.path("id").asText();
            var confirm = json(Map.of("id", call, "requestId", "approve", "expectedRevision", 1, "decision", "confirm"));
            var ready = json(api.handle(actor, "enterprise.confirm", confirm));
            assertEquals("ready", ready.path("status").asText());
            var send = json(Map.of("id", call, "requestId", "send", "expectedRevision", 2));
            assertEquals(403, assertThrows(Failure.class,
                    () -> api.handle(actor, "enterprise.dispatch", send)).status);
            assertEquals(409, assertThrows(Failure.class,
                    () -> api.purchaseExecute(actor, "job", "attempt")).status);
            assertEquals(List.of("confirmation", "ready"), job.events);

            // Recover an uncertain purchase with its recorded operation, after write access was
            // revoked.
            assertEquals(
                    1,
                    db.transaction(
                            () ->
                                    new EnterpriseStore(db)
                                            .write(
                                                    new EnterpriseStore.EnterpriseOutcome(
                                                            "unknown",
                                                            "original",
                                                            0,
                                                            "unknown",
                                                            null,
                                                            0,
                                                            0,
                                                            null,
                                                            1,
                                                            System.currentTimeMillis(),
                                                            actor.tenant(),
                                                            call,
                                                            ready.path("revision").asLong()))));
            job.readOnly = true;
            job.state.put("state", "unknown");
            server.createContext("/gateway/v1/operations/resolve", exchange -> {
                try (exchange) {
                    int attempt = calls.incrementAndGet();
                    byte[] bytes = exchange.getRequestBody().readAllBytes();
                    var check = Json.object(bytes);
                    assertTrue(check.path("probe").asBoolean());
                    assertEquals("original", check.path("operationId").asText());
                    check.retain("tenant", "actor", "action", "callId", "permitId", "operationId", "intentRevision")
                            .put("requestHash", EnterpriseGateway.digest(bytes))
                            .put("client", "app").put("dispatchEpoch", "lookup");
                    api.gateway(CHECK, callbackHeaders(), check);
                    assertEquals(403, assertThrows(Failure.class,
                            () -> api.gateway(CONSUME, callbackHeaders(), check)).status);
                    byte[] response = Json.bytes(Map.of("status", "done", "operationId", "original",
                            "step", "purchase", "reference", "ref", "revision", attempt == 1 ? 9_007_199_254_740_992L : 1));
                    exchange.sendResponseHeaders(200, response.length);
                    exchange.getResponseBody().write(response);
                } catch (Throwable error) {
                    errors.set(error);
                }
            });
            server.start();
            var lookup = json(Map.of("operationId", "original"));
            assertEquals("unknown", json(api.handle(actor, "enterprise.receipt", lookup)).path("status").asText());
            var receipt = json(api.handle(actor, "enterprise.receipt", lookup));
            if (errors.get() != null) throw new AssertionError(errors.get());
            assertEquals("succeeded", receipt.path("status").asText());
            assertEquals(call, receipt.path("id").asText());
            assertEquals(input.path("args"), receipt.path("args"));
            assertEquals(receipt, json(api.handle(actor, "enterprise.receipt", json(Map.of("id", call)))));
            assertEquals(400, assertThrows(Failure.class,
                    () -> api.handle(actor, "enterprise.receipt", lookup.deepCopy().put("id", call))).status);
            assertEquals(409, assertThrows(Failure.class,
                    () -> db.transaction(() -> api.receiptText(actor, call))).status);
            assertEquals(2, calls.get());
        } finally {
            server.stop(0);
        }
    }

    @Test
    void unsentProbeRequiresAnExactIntentRevision() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var config = config(server.getAddress().getPort());
        var calls = new AtomicInteger();
        server.createContext("/gateway/v1/operations/resolve", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                Object revision = calls.incrementAndGet() == 1 ? "invalid" : 0;
                byte[] response = Json.bytes(Map.of("status", "unsent", "intentRevision", revision));
                exchange.sendResponseHeaders(200, response.length);
                exchange.getResponseBody().write(response);
            }
        });
        server.start();
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("control.db"),
                        config)) {
            var access = new Access(db, config);
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var api =
                    new Enterprise(
                            db,
                            access,
                            new Budget(db, access, BusinessModules.billing(db)),
                            BusinessModules.orders(db));
            var job = new Job(db, actor, "job", "submit_outbound");
            api.attach(job);
            for (int i = 1; i <= 2; i++) {
                var input = json(Map.of("jobId", "job", "requestId", "start" + i, "step", "order",
                        "ordinal", i, "tool", job.tool, "args", Map.of("sku", "MILK-01", "quantity", 1)));
                String call = json(api.handle(actor, "enterprise.prepare", input)).path("id").asText();
                assertEquals(
                        1,
                        db.transaction(
                                () ->
                                        new EnterpriseStore(db)
                                                .write(
                                                        new EnterpriseStore.EnterpriseOutcome(
                                                                "unknown",
                                                                null,
                                                                0,
                                                                "unknown",
                                                                null,
                                                                0,
                                                                0,
                                                                null,
                                                                1,
                                                                System.currentTimeMillis(),
                                                                actor.tenant(),
                                                                call,
                                                                1))));
                var lookup = json(Map.of("id", call));
                if (i == 1)
                    assertEquals("UPSTREAM_INVALID", assertThrows(Failure.class,
                            () -> api.handle(actor, "enterprise.receipt", lookup)).code);
                else assertEquals("confirmation",
                        json(api.handle(actor, "enterprise.receipt", lookup)).path("status").asText());
            }
            assertEquals(2, calls.get());
        } finally {
            server.stop(0);
        }
    }

    @Test
    void commandIntentSingleUseAndLostResponse() throws Exception {
        exerciseOrder(false);
    }

    @Test
    void progressArrivingBeforeTheSynchronousResponseSettlesOnce() throws Exception {
        exerciseOrder(true);
    }

    private static ObjectNode progress(String call, String event, String kind, int revision) throws Exception {
        long at = System.currentTimeMillis() / 1000;
        var fields = new java.util.ArrayList<Object>(List.of(event, "north", "app", 1, call, "order", revision, kind, at));
        if ("done".equals(kind)) fields.add("warehouse-slip");
        String hash = EnterpriseGateway.digest(Json.bytes(fields));
        var result = json(Map.of("eventId", event, "tenantRef", "north", "installationRef", "app", "sourceEpoch", 1,
                "originKey", call, "operationId", "order", "operationRevision", revision,
                "kind", kind, "occurredAt", at, "payloadHash", hash));
        if ("done".equals(kind)) result.put("receiptId", "warehouse-slip");
        return result;
    }

    private void exerciseOrder(boolean earlyProgress) throws Exception {
        var service = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var config = config(service.getAddress().getPort());
        var errors = new AtomicReference<Throwable>();
        var calls = new AtomicInteger();
        var headers = callbackHeaders();
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("control.db"),
                        config)) {
            var access = new Access(db, config);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var api = new Enterprise(db, access, budget, BusinessModules.orders(db));
            var job = new Job(db, actor, "job", "submit_outbound");
            api.attach(job);
            service.createContext("/gateway/v1/invocations", exchange -> {
                try (exchange) {
                    calls.incrementAndGet();
                    byte[] bytes = exchange.getRequestBody().readAllBytes();
                    var body = Json.object(bytes);
                    var check = body.deepCopy().retain("tenant","actor","action","callId","permitId")
                            .put("requestHash", EnterpriseGateway.digest(bytes))
                            .put("client","app").put("dispatchEpoch","send-1")
                            .put("operationId","order").put("interactionId","").put("intentRevision",1);
                    assertThrows(Failure.class, () -> api.gateway(CHECK, new Headers(), check));
                    assertThrows(Failure.class, () -> api.gateway(CHECK, headers,
                            check.deepCopy().put("requestHash","wrong")));
                    api.gateway(CHECK, headers, check);
                    assertEquals(400, assertThrows(Failure.class, () -> api.gateway(CONSUME, headers,
                            check.deepCopy().put("intentRevision", new BigInteger("18446744073709551617")))).status);
                    api.gateway(CONSUME, headers, check);
                    assertThrows(Failure.class, () -> api.gateway(CONSUME, headers, check));
                    if (earlyProgress) {
                        String call = body.path("callId").asText();
                        var event = progress(call, "received", "pending", 2);
                        api.gateway("/api/gateway/events", headers, event);
                        api.gateway("/api/gateway/events", headers, event);
                        byte[] response = Json.bytes(Map.of("operationId", "order", "revision", 2, "status", "pending"));
                        exchange.getResponseHeaders().set("Content-Type", "application/json");
                        exchange.sendResponseHeaders(200, response.length);
                        exchange.getResponseBody().write(response);
                    }
                    // Otherwise drop the HTTP response after consuming the permit.
                } catch (Throwable error) {
                    errors.set(error);
                }
            });
            disclosure(service, "order");
            service.start();
            var input = json(Map.of("jobId","job","requestId","start","step","order","ordinal",1,
                    "tool","submit_outbound","args",Map.of("sku","MILK-01","quantity",1)));
            var prepared = json(api.handle(actor, "enterprise.prepare", input));
            assertEquals("confirmation", prepared.path("status").asText());
            assertEquals(prepared, json(api.handle(actor, "enterprise.prepare", input)));
            var modified = input.deepCopy().put("requestId","another");
            modified.withObject("/args").put("quantity",2);
            assertEquals(409, assertThrows(Failure.class, () -> api.handle(actor, "enterprise.prepare", modified)).status);
            var confirm = json(Map.of("id",prepared.path("id").asText(),"requestId","confirm",
                    "expectedRevision",1,"decision","confirm"));
            var send = confirm.deepCopy().put("requestId","send");
            send.remove("decision");
            assertEquals(409, assertThrows(Failure.class, () -> api.handle(actor, "enterprise.dispatch", send)).status);
            var ready = json(api.handle(actor, "enterprise.confirm", confirm));
            assertEquals(ready, json(api.handle(actor, "enterprise.confirm", confirm)));
            send.put("expectedRevision",ready.path("revision").asLong());
            var result = json(api.handle(actor, "enterprise.dispatch", send));
            if (errors.get() != null) throw new AssertionError(errors.get());
            String expected = earlyProgress ? "enterprise_pending" : "unknown";
            assertEquals(expected, result.path("status").asText());
            assertEquals("order",result.path("operationId").asText());
            assertEquals(result,json(api.handle(actor, "enterprise.dispatch",send)));
            assertEquals(1,calls.get());
            assertEquals(List.of("confirmation", "ready", expected), job.events);
            assertEquals(earlyProgress ? 0L : 1L, budget.balance(actor).get("heldE8"));
            String call = prepared.path("id").asText();
            assertEquals(409, assertThrows(Failure.class,
                    () -> db.transaction(() -> api.receiptText(actor, call))).status);
            var pending = progress(call, "late", "pending", 2);
            if (!earlyProgress) api.gateway("/api/gateway/events", headers, pending);
            var done = progress(call, "executed", "done", 4);
            assertEquals(409, assertThrows(Failure.class,
                    () -> api.gateway("/api/gateway/events", headers, done)).status);
            api.gateway("/api/gateway/events", headers, progress(call, "approved", "approved", 3));
            api.gateway("/api/gateway/events", headers, done);
            api.gateway("/api/gateway/events", headers, done);
            assertEquals(409, assertThrows(Failure.class, () -> api.gateway("/api/gateway/events", headers,
                    progress(call, "executed", "rejected", 4))).status);
            var receipt = json(api.handle(actor, "enterprise.receipt", json(Map.of("operationId", "order"))));
            assertEquals(call, receipt.path("id").asText());
            assertEquals("succeeded", receipt.path("status").asText());
            assertEquals("warehouse-slip", receipt.path("receiptId").asText());
            assertEquals(receipt, json(api.handle(actor, "enterprise.receipt", json(Map.of("receiptId", "warehouse-slip")))));
            assertEquals("出库单 order 已执行。", db.transaction(() -> api.receiptText(actor, call)));
            assertEquals(1, calls.get());
            assertEquals(404, assertThrows(Failure.class, () -> api.handle(actor, "enterprise.receipt",
                    json(Map.of("operationId", "unseen")))).status);
            assertEquals(400, assertThrows(Failure.class, () -> api.handle(actor, "enterprise.receipt",
                    json(Map.of("id", call, "operationId", "order")))).status);
            assertEquals("succeeded", job.events.getLast());
            assertEquals(1, job.events.stream().filter("succeeded"::equals).count());
            assertEquals(0L, budget.balance(actor).get("heldE8"));
            assertEquals(1L, budget.balance(actor).get("spentE8"));
        } finally {
            service.stop(0);
        }
    }
    private static void disclosure(HttpServer server, String operation) {
        server.createContext("/gateway/v1/operations/disclosure", exchange -> {
            try (exchange) {
                assertEquals(operation, Json.object(exchange.getRequestBody().readAllBytes()).path("operationId").asText());
                byte[] body = Json.bytes(Map.of("operationId", operation, "revision", 4, "fields",
                        List.of("operationId", "status", "revision", "sku", "quantity", "receipt")));
                exchange.sendResponseHeaders(200, body.length);
                exchange.getResponseBody().write(body);
            }
        });
    }
}
