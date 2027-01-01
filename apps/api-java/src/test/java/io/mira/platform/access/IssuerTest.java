package io.mira.platform.access;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;

import io.mira.platform.core.ControlConfig;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

class IssuerTest {
    @TempDir Path dir;

    @Test
    void onlyCurrentCompleteGrantsAndRegisteredRolesConferAccess() throws Exception {
        var iam = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 1);
        var host = "http://127.0.0.1:" + iam.getAddress().getPort();
        var response = new AtomicReference<ObjectNode>();
        iam.createContext("/", exchange -> {
            try (exchange) {
                var reply = switch (exchange.getRequestURI().getPath()) {
                    case "/iam/v1/access/resolve" -> response.get();
                    case "/iam/v1/logout" -> DomainInput.object().put("ended", "application_device");
                    default -> {
                        var meta = DomainInput.object().put("issuer", host)
                                .put("end_session_endpoint", "https://elsewhere.invalid/session/end");
                        meta.putArray("code_challenge_methods_supported").add("S256");
                        for (String key : List.of("authorization_endpoint", "token_endpoint",
                                "userinfo_endpoint", "jwks_uri")) meta.put(key, host + "/" + key);
                        yield meta;
                    }
                };
                byte[] bytes = Json.bytes(reply);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, bytes.length);
                exchange.getResponseBody().write(bytes);
            }
        });
        iam.start();
        try {
            var config = ControlConfig.load(Files.writeString(dir.resolve("profile.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"unit","keyEnv":"DATA",
                 "capabilities":["access"],"rehearsal":true,"tenants":[{"tenant":"north",
                 "oidc":{"issuer":"%s","origin":"%s","client":"workspace","secretEnv":"LOCAL","profile":"B",
                         "roleMap":{"staff":["app.enter","spaces.list","spaces.members"]}},
                 "members":[{"actor":"person","subject":"account","permissions":["spaces.list"]}]}]}
                """.formatted(host, host)), Map.of("DATA", "a".repeat(64), "LOCAL", "b".repeat(64)));
            var issuer = new Issuer(config, config.tenants().get(0));
            long now = System.currentTimeMillis() / 1000;
            var accepted = DomainInput.object().put("subject", "account").put("appId", "workspace")
                    .put("tenant", "north").put("issuer", host).put("profile", "B")
                    .put("issuedAt", now).put("expiresAt", now + 60).put("revision", 7)
                    .put("admitted", true).put("active", true);
            accepted.putArray("roles").add("unknown").add("staff");
            accepted.putArray("deny").add("spaces.members");
            response.set(accepted);
            assertEquals("spaces.list", issuer.rights("account", "device", 7).grants());
            var unknown = accepted.deepCopy();
            unknown.putArray("roles").add("unknown");
            for (var invalid : List.of(unknown, accepted.deepCopy().put("complete", false),
                    accepted.deepCopy().put("parts", 2), accepted.deepCopy().put("next", "more"),
                    accepted.deepCopy().put("expiresAt", now), accepted.deepCopy().put("appId", "other"),
                    accepted.deepCopy().put("issuer", "https://elsewhere.invalid"),
                    accepted.deepCopy().put("revision", 6))) {
                response.set(invalid);
                assertEquals(403, assertThrows(Failure.class,
                        () -> issuer.rights("account", "device", 7)).status);
            }
            assertNull(issuer.logout("account", "device"));
        } finally {
            iam.stop(0);
        }
    }
}
