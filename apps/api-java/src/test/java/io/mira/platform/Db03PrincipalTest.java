package io.mira.platform;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.sun.net.httpserver.HttpServer;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

class Db03PrincipalTest {
    @TempDir Path dir;

    @Test
    void queuedWorkUsesTheSameLiveSidAndRevocationWinsDuringExternalRefresh() throws Exception {
        var iam = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 1);
        var host = "http://127.0.0.1:" + iam.getAddress().getPort();
        var count = new AtomicInteger();
        var revoke = new AtomicReference<Runnable>(() -> {});
        long until = System.currentTimeMillis() / 1000 + 120;
        iam.createContext("/iam/v1/access/resolve", exchange -> {
            try (exchange) {
                var request = Json.object(exchange.getRequestBody().readAllBytes());
                assertEquals("same-device", request.get("sid").textValue());
                assertEquals("account", request.get("subject").textValue());
                count.incrementAndGet();
                revoke.get().run();
                long now = System.currentTimeMillis() / 1000;
                var grant = DomainInput.object().put("subject", "account").put("appId", "workspace")
                        .put("tenant", "north").put("issuer", host).put("profile", "C")
                        .put("issuedAt", now).put("expiresAt", until).put("revision", 2)
                        .put("admitted", true).put("active", true);
                grant.putArray("allow").add("app.enter").add("jobs.read").add("jobs.submit");
                grant.putArray("deny").add("jobs.submit");
                byte[] bytes = Json.bytes(grant);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, bytes.length);
                exchange.getResponseBody().write(bytes);
            }
        });
        iam.start();
        try {
            var config = Db03Config.load(Files.writeString(dir.resolve("profile.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"unit","keyEnv":"DATA",
                 "capabilities":["access"],"rehearsal":true,"tenants":[{"tenant":"north",
                 "oidc":{"issuer":"%s","origin":"%s","client":"workspace","secretEnv":"LOCAL","profile":"C"},
                 "members":[{"actor":"person","subject":"account","permissions":["jobs.submit","jobs.read"]}]}]}
                """.formatted(host, host)), Map.of("DATA", "a".repeat(64), "LOCAL", "b".repeat(64)));
            try (var db = Database.open(Db03InstallationTest.CONTRACT, dir.resolve("access.db"), config)) {
                var access = new Db03Access(db, config);
                var actor =
                        db.transaction(
                                () -> {
                                    var id = Database.id();
                                    var binding =
                                            db.access.read(
                                                    new AccessStore.IdentityBinding("north"));
                                    long epoch =
                                            db.access
                                                    .read(
                                                            new AccessStore.AccessCurrent(
                                                                    "north", "person"))
                                                    .identity_epoch();
                                    String ref =
                                            access.store(
                                                    "north",
                                                    "oidc.sid",
                                                    DomainInput.object().put("sid", "same-device"));
                                    db.access.write(
                                            new AccessStore.IdentityLogin(
                                                    "north",
                                                    "person",
                                                    id,
                                                    binding.binding_id(),
                                                    epoch,
                                                    Secrets.hash("test"),
                                                    Secrets.hash("same-device"),
                                                    System.currentTimeMillis() + 60_000,
                                                    ref,
                                                    "jobs.submit",
                                                    1,
                                                    1));
                                    return new Db03Actor("north", "person", null, id, epoch, false);
                                });
                assertThrows(Failure.class, () -> db.transaction(() -> access.permissions(actor)));
                access.refreshPrincipal(actor);
                assertEquals(List.of("jobs.read"), db.transaction(() -> List.copyOf(access.permissions(actor))));
                long cut = db.transaction(() -> db.core.read(new CoreStore.Installation()).recovery_point());
                access.refreshPrincipal(actor);
                assertEquals(cut, db.transaction(() -> db.core.read(new CoreStore.Installation()).recovery_point()).longValue());
                var other = new Db03Actor("north", "person", null, "another-session", actor.identityEpoch(), false);
                assertThrows(Failure.class, () -> access.refreshPrincipal(other));
                assertEquals(2, count.get());
                revoke.set(
                        () ->
                                db.transaction(
                                        () ->
                                                db.access.write(
                                                        new AccessStore.IdentityLogout(
                                                                System.currentTimeMillis(),
                                                                "north",
                                                                Secrets.hash("test")))));
                assertThrows(Failure.class, () -> access.refreshPrincipal(actor));
                assertThrows(Failure.class, () -> access.refreshPrincipal(actor));
                assertThrows(Failure.class, () -> db.transaction(() -> access.permissions(actor)));
                assertEquals(3, count.get());
            }
        } finally {
            iam.stop(0);
        }
    }
}
