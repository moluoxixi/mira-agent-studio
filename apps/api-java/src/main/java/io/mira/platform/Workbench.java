package io.mira.platform;

import static io.mira.platform.AuthorizationStore.*;
import static io.mira.platform.Fields.*;

import com.sun.net.httpserver.HttpExchange;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.sql.SQLException;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

final class Workbench implements AutoCloseable {
    final Path web;
    final AuthorizationStore db;
    final Deployment deployment;
    final EnterpriseIdentity identity;
    final BusinessTasks tasks;
    final AgentWork agents;
    private final ScheduledExecutorService delivery =
            Executors.newSingleThreadScheduledExecutor(
                    Thread.ofPlatform().daemon().name("session-revocation").factory());

    Workbench(
            Path root,
            Path file,
            Path database,
            Deployment deployment,
            Database platform,
            JobFacts facts,
            Approvals approvals)
            throws SQLException, IOException {
        web = root.resolve("apps/web/dist");
        this.deployment = deployment;
        db = new AuthorizationStore(root, file, database);
        identity = new EnterpriseIdentity(db, deployment, platform);
        agents = new AgentWork(identity, deployment, platform, facts, approvals);
        tasks = new BusinessTasks(identity, agents);
        delivery.scheduleWithFixedDelay(this::deliverRevocations, 500, 500, TimeUnit.MILLISECONDS);
    }

    private void deliverRevocations() {
        try {
            var rows =
                    db.rows(
                            "SELECT actor,session FROM web_session WHERE tenant=? AND revision=?"
                                + " AND revoked IS NOT NULL AND reported IS NULL ORDER BY revoked"
                                + " LIMIT 16",
                            db.tenant,
                            db.revision);
            for (var row : rows) {
                if (delivery.isShutdown()) return;
                String session = string(row, "session");
                var result =
                        tasks.gateway(
                                "sessions/revoke",
                                text(
                                        Map.of(
                                                "tenant",
                                                db.tenant,
                                                "team",
                                                db.team,
                                                "actor",
                                                id(row, "actor"),
                                                "session",
                                                session)));
                if (!delivery.isShutdown() && result.path("ended").asBoolean(false))
                    db.run(
                            "UPDATE web_session SET reported=? WHERE session=? AND revoked IS NOT"
                                    + " NULL",
                            now(),
                            session);
            }
        } catch (RuntimeException unavailable) {
            /* durable local revocation, retry on the next pass */
        }
    }

    Object bind(HttpExchange req, String path, java.util.function.Supplier<Object> handler) {
        var headers = req.getRequestHeaders();
        allow(
                !headers.containsKey("Authorization")
                        && db.origin.equals(headers.getFirst("Origin")));
        var p = identity.current(identity.session(req));
        String requested = headers.getFirst("X-Mira-User");
        boolean read =
                path.matches(
                        "/api/v1/(session|knowledge/(status|search|documents|chunks|citation)|conversations/(agents|status|list|answer|check)|environments/resolve)");
        String action =
                read
                        ? "platform.read"
                        : path.matches("/api/v1/(conversations/submit|approvals/(retry|cancel))")
                                ? "platform.run"
                                : path.matches("/api/v1/approvals/(pending|decide)")
                                        ? "platform.approve"
                                        : path.matches(
                                                        "/api/v1/(knowledge/(catalog|probe|bind|repair|disable)|environments/(catalog|create|retire|revoke|default|draft|publish))")
                                                ? "platform.edit"
                                                : null;
        allow(
                action != null
                        && (!Set.of("platform.approve", "platform.edit").contains(action)
                                || p.admin()));
        allow((requested == null || requested.equals(p.actor())) && p.actions().contains(action));
        Object result = deployment.withIdentity(db.tenant, db.team, p.actor(), handler);
        if (db.config.has("controller") && path.equals("/api/v1/conversations/submit")) {
            allow(identity.local(p.session()) != null);
            db.run(
                    "INSERT OR IGNORE INTO agent_origin VALUES(?,?,?,?,?,?)",
                    id(object(result), "jobId"),
                    db.tenant,
                    db.team,
                    p.actor(),
                    p.session(),
                    now());
        }
        return result;
    }

    record Asset(String type, String policy, byte[] bytes) {}

    static Asset asset(Path web, String path, String query) throws IOException {
        String file = path.equals("/") ? "index.html" : path.substring(1);
        if (!file.matches("index[.]html|site-frame[.]html|mira[.]svg|assets/[a-zA-Z0-9_.-]+[.](m?js|css)")
                || query != null)
            throw Failure.invisible();
        Path asset = web.resolve(file);
        if (!Files.isRegularFile(asset) || !asset.toRealPath().equals(web.toRealPath().resolve(file)))
            throw Failure.invisible();
        String type = file.endsWith("js") ? "text/javascript"
                : file.endsWith(".css") ? "text/css"
                : file.endsWith(".svg") ? "image/svg+xml" : "text/html";
        byte[] bytes = Files.readAllBytes(asset);
        String policy = file.equals("site-frame.html")
                ? "sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; frame-src 'self'; "
                        + "base-uri 'none'; form-action 'none'; img-src data:; style-src 'unsafe-inline'; "
                        + "script-src 'unsafe-inline'"
                : "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                        + "object-src 'none'; frame-ancestors 'none'; base-uri 'none'";
        return new Asset(type, policy, bytes);
    }

    static void serve(Path web, HttpExchange exchange, String path) throws IOException {
        var asset = asset(web, path, exchange.getRequestURI().getRawQuery());
        exchange.getResponseHeaders().set("Content-Security-Policy", asset.policy());
        Main.respond(exchange, 200, asset.type(), asset.bytes());
    }

    Object dispatch(HttpExchange exchange, String path) {
        try {
            if (exchange.getRequestMethod().equals("GET") && !path.startsWith("/api/")) {
                serve(web, exchange, path);
                return null;
            }
            if (path.equals("/api/oidc/callback") && exchange.getRequestMethod().equals("GET")) {
                identity.callback(exchange);
                return null;
            }
            if (!exchange.getRequestMethod().equals("POST")) throw Failure.invisible();
            var headers = exchange.getRequestHeaders();
            String type = headers.getFirst("Content-Type");
            boolean back = path.equals("/api/backchannel/logout");
            require(
                    exchange.getRequestURI().getRawQuery() == null
                            && type != null
                            && type.split(";")[0].equals(
                                    back
                                            ? "application/x-www-form-urlencoded"
                                            : "application/json"));
            byte[] bytes = exchange.getRequestBody().readNBytes(32769);
            require(bytes.length <= 32768);
            if (back) {
                var result = identity.backchannel(new String(bytes, StandardCharsets.UTF_8));
                agents.settle();
                return result;
            }
            var body = Json.object(bytes);
            if (Set.of(
                            "/api/assigned-inventory",
                            "/api/gateway/assignments/check",
                            "/api/gateway/assignments/consume")
                    .contains(path))
                return new AssignedInventory(identity, tasks).handle(path, headers, body);
            if (path.equals("/api/agent-tools")) {
                allow(
                        !headers.containsKey("Origin")
                                && headers.getOrDefault("Authorization", List.of()).size() == 1);
                return agents.request(headers.getFirst("Authorization"), body);
            }
            boolean iam = path.equals("/api/enterprise/events"),
                    gatewayEvent = path.equals("/api/gateway/events");
            if (iam
                    || gatewayEvent
                    || Set.of(
                                    "/api/gateway/dispatch-authorizations/check",
                                    "/api/gateway/dispatch-authorizations/consume")
                            .contains(path)) {
                String expected =
                        iam
                                ? basic("authority", hash("events:" + string(db.config, "secret")))
                                : basic(db.client, string(db.config, "callbackKey"));
                if (headers.containsKey("Origin")
                        || headers.getOrDefault("Authorization", List.of()).size() != 1
                        || !MessageDigest.isEqual(
                                expected.getBytes(StandardCharsets.UTF_8),
                                headers.getFirst("Authorization").getBytes(StandardCharsets.UTF_8)))
                    throw new Failure(401, "UNAUTHENTICATED");
                if (iam || gatewayEvent) {
                    var result = AuthorityEvents.receive(db, body, iam);
                    agents.settle();
                    return result;
                }
                return tasks.permit(body, path.endsWith("/consume"));
            }
            allow(
                    db.origin.equals(headers.getFirst("Origin"))
                            && !headers.containsKey("Authorization"));
            if (path.equals("/api/oidc")) return identity.begin(exchange, body);
            if (path.equals("/api/logout")) {
                var result = identity.logout(exchange);
                agents.settle();
                return result;
            }
            String session = identity.session(exchange);
            if (path.equals("/api/start") && identity.local(session) == null)
                return Map.of("gate", "login", "sso", true, "enterpriseOnly", true);
            var p = identity.current(session);
            allow(
                    !headers.containsKey("X-Mira-User")
                            || p.actor().equals(headers.getFirst("X-Mira-User")));
            boolean admin = p.admin() && p.actions().contains("gateway.admin");
            return switch (path) {
                case "/api/start", "/api/state" -> {
                    String name = string(db.config, "teamName");
                    var team = Map.of("id", db.team, "name", name);
                    yield Map.of(
                            "me",
                            Map.of(
                                    "id",
                                    p.actor(),
                                    "name",
                                    p.name(),
                                    "login",
                                    p.subject(),
                                    "teams",
                                    List.of(team)),
                            "team",
                            Map.of(
                                    "id",
                                    db.team,
                                    "name",
                                    name,
                                    "agents",
                                    List.of(),
                                    "services",
                                    List.of()),
                            "role",
                            admin ? "owner" : "member",
                            "authorization",
                            Map.of(
                                    "tenant",
                                    db.tenant,
                                    "actions",
                                    p.actions(),
                                    "admin",
                                    admin,
                                    "approve",
                                    p.admin() && p.actions().contains("platform.approve"),
                                    "configure",
                                    p.admin() && p.actions().contains("platform.edit")),
                            "stamp",
                            Long.toString(p.revision()));
                }
                case "/api/sync" ->
                        Map.of(
                                "changed",
                                !Long.toString(p.revision()).equals(body.path("stamp").asText()));
                case "/api/business" -> tasks.handle(p, body);
                case "/api/gateway-admin" -> {
                    allow(admin);
                    body.setAll(tasks.context(p));
                    yield tasks.gateway("admin/policies", body.toString());
                }
                default -> throw Failure.invisible();
            };
        } catch (IOException e) {
            throw Failure.invalid();
        }
    }

    public void close() {
        delivery.shutdownNow();
        db.close();
    }
}
