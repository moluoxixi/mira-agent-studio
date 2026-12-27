package io.mira.platform;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

class Db03EnterpriseTest {
    @TempDir Path folder;
    private static final String TOKEN = "b".repeat(64);
    private static final String CALLBACK = "y".repeat(43);
    private static final String CHECK = "/api/gateway/dispatch-authorizations/check";
    private static final String CONSUME = "/api/gateway/dispatch-authorizations/consume";

    private Db03Config config(int port) throws Exception {
        var gateway = Files.writeString(folder.resolve("enterprise.json"), """
              {"tenant":"north","clientId":"app","gateway":"http://127.0.0.1:%d",
               "gatewayKey":"%s","callbackKey":"%s"}
            """.formatted(port, "x".repeat(43), CALLBACK));
        Files.setPosixFilePermissions(gateway, PosixFilePermissions.fromString("rw-------"));
        return Db03Config.load(Files.writeString(folder.resolve("profile.json"), """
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

    @Test
    void publicationUsesExactEnabledToolsAndApprovedFieldSnapshot() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var config = config(server.getAddress().getPort());
        try (var db = Database.open(Db03InstallationTest.CONTRACT, folder.resolve("control.db"), config)) {
            var access = new Db03Access(db, config);
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var api = new Db03Enterprise(db, access, new Db03Budget(db, access));
            var tools = json(Map.of("tools",List.of("stock_lookup"))).path("tools");
            var revision = new AtomicInteger(1);
            server.createContext("/gateway/v1/availability", exchange -> {
                try (exchange) {
                    byte[] response = Json.bytes(Map.of("state", "ready", "policyVersion", 1,
                            "toolVersion", revision.get(), "tools", List.of(Map.of(
                                "tool", "stock_lookup", "enabled", true, "version", 1, "mode", "user",
                                "fields", List.of("sku","available","unit")))));
                    exchange.sendResponseHeaders(200, response.length);
                    exchange.getResponseBody().write(response);
                }
            });
            server.start();
            assertThrows(Failure.class, () -> db.transaction(() -> api.requireTools(actor, tools)));
            api.refreshTools(actor);
            var first = db.transaction(() -> api.requireTools(actor, tools));
            var other = json(Map.of("tools",List.of("stock_availability"))).path("tools");
            assertThrows(Failure.class, () -> db.transaction(() -> api.requireTools(actor, other)));
            revision.incrementAndGet();
            api.refreshTools(actor);
            assertTrue(!first.equals(db.transaction(() -> api.requireTools(actor, tools))));
        } finally {
            server.stop(0);
        }
    }

    @Test
    void siteUsesOnlyTheVisitorsLiveGrantAndNarrowProjection() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var config = config(server.getAddress().getPort());
        var headers = new Headers();
        headers.set("Authorization", "Basic " + Base64.getEncoder().encodeToString(
                ("app:" + CALLBACK).getBytes(StandardCharsets.UTF_8)));
        var calls = new AtomicInteger();
        var checks = new AtomicInteger();
        var errors = new AtomicReference<Throwable>();
        try (var db = Database.open(Db03InstallationTest.CONTRACT, folder.resolve("control.db"), config)) {
            var access = new Db03Access(db, config);
            var budget = new Db03Budget(db, access);
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var api = new Db03Enterprise(db, access, budget);
            Runnable verify = () -> {
                assertTrue(Thread.holdsLock(db));
                checks.incrementAndGet();
            };
            server.createContext("/gateway/v1/invocations", exchange -> {
                try (exchange) {
                    calls.incrementAndGet();
                    byte[] bytes = exchange.getRequestBody().readAllBytes();
                    var body = Json.object(bytes);
                    assertEquals("stock_availability", body.path("tool").asText());
                    var check = body.deepCopy().retain("tenant", "actor", "action", "callId", "permitId")
                            .put("requestHash", Db03EnterpriseGateway.digest(bytes))
                            .put("client", "app").put("dispatchEpoch", "site-send")
                            .put("operationId", "").put("interactionId", "").put("intentRevision", 0);
                    api.gateway(CHECK, headers, check);
                    api.gateway(CONSUME, headers, check);
                    byte[] response = Json.bytes(Map.of("sku","MILK-01","available",120,"unit","盒","bin","private"));
                    exchange.sendResponseHeaders(200, response.length);
                    exchange.getResponseBody().write(response);
                } catch (Throwable failure) {
                    errors.set(failure);
                }
            });
            server.start();
            var stock = api.siteInventory(actor, "request1", "MILK-01", verify);
            if (errors.get() != null) throw new AssertionError(errors.get());
            assertEquals(json(Map.of("sku","MILK-01","available",120,"unit","盒")), stock);
            assertTrue(checks.get() >= 4);
            assertEquals(stock, api.siteInventory(actor, "request1", "MILK-01", verify));
            assertEquals(409, assertThrows(Failure.class,
                    () -> api.siteInventory(actor, "request1", "OAT-04", verify)).status);
            assertEquals(403, assertThrows(Failure.class,
                    () -> api.siteInventory(actor, "request1", "MILK-01", () -> {throw Failure.forbidden();})).status);
            assertEquals(1, calls.get());
            assertEquals(1L, budget.balance(actor).get("spentE8"));
        } finally {
            server.stop(0);
        }
    }

    @Test
    void lookupCompletesWithTheActualPendingStatusAndCannotClaimExecution() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var config = config(server.getAddress().getPort());
        var headers = new Headers();
        headers.set("Authorization", "Basic " + Base64.getEncoder().encodeToString(
                ("app:" + CALLBACK).getBytes(StandardCharsets.UTF_8)));
        var errors = new AtomicReference<Throwable>();
        var calls = new AtomicInteger();
        var events = new ArrayList<String>();
        try (var db = Database.open(Db03InstallationTest.CONTRACT, folder.resolve("control.db"), config)) {
            var access = new Db03Access(db, config);
            var budget = new Db03Budget(db, access);
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var api = new Db03Enterprise(db, access, budget);
            api.attach(new Db03Enterprise.Jobs() {
                public void requireTool(Db03Actor user, String job, String tool) {
                    if (!actor.equals(user) || !"lookup".equals(job) || !"get_outbound".equals(tool))
                        throw Failure.forbidden();
                }
                public void toolResult(Db03Actor user, String job, String id, String status, String order) {
                    events.add(status);
                }
            });
            server.createContext("/gateway/v1/invocations", exchange -> {
                try (exchange) {
                    calls.incrementAndGet();
                    byte[] bytes = exchange.getRequestBody().readAllBytes();
                    var check = Json.object(bytes).retain("tenant", "actor", "action", "callId", "permitId")
                            .put("requestHash", Db03EnterpriseGateway.digest(bytes)).put("client", "app")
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
            assertEquals(List.of("ready", "succeeded"), events);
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
        String hash = Db03EnterpriseGateway.digest(Json.bytes(fields));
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
        var events = new ArrayList<String>();
        var headers = new Headers();
        headers.set("Authorization", "Basic " + Base64.getEncoder().encodeToString(
                ("app:" + CALLBACK).getBytes(StandardCharsets.UTF_8)));
        try (var db = Database.open(Db03InstallationTest.CONTRACT, folder.resolve("control.db"), config)) {
            var access = new Db03Access(db, config);
            var budget = new Db03Budget(db, access);
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var api = new Db03Enterprise(db, access, budget);
            api.attach(new Db03Enterprise.Jobs() {
                public void requireTool(Db03Actor user, String job, String tool) {
                    assertTrue(Thread.holdsLock(db));
                    if (!user.actor().equals("a") || !job.equals("job") || !tool.equals("submit_outbound"))
                        throw Failure.forbidden();
                }
                public void toolResult(Db03Actor user, String job, String id, String status, String order) {
                    assertTrue(Thread.holdsLock(db));
                    events.add(status);
                }
            });
            service.createContext("/gateway/v1/invocations", exchange -> {
                try (exchange) {
                    calls.incrementAndGet();
                    byte[] bytes = exchange.getRequestBody().readAllBytes();
                    var body = Json.object(bytes);
                    var check = body.deepCopy().retain("tenant","actor","action","callId","permitId")
                            .put("requestHash", Db03EnterpriseGateway.digest(bytes))
                            .put("client","app").put("dispatchEpoch","send-1")
                            .put("operationId","order").put("interactionId","").put("intentRevision",1);
                    assertThrows(Failure.class, () -> api.gateway(CHECK, new Headers(), check));
                    assertThrows(Failure.class, () -> api.gateway(CHECK, headers,
                            check.deepCopy().put("requestHash","wrong")));
                    api.gateway(CHECK, headers, check);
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
            assertEquals(List.of("confirmation", "ready", expected), events);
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
            assertEquals("succeeded", events.getLast());
            assertEquals(1, events.stream().filter("succeeded"::equals).count());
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
