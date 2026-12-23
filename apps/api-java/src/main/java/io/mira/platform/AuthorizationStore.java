package io.mira.platform;

import static io.mira.platform.Fields.*;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.nio.file.*;
import java.security.*;
import java.sql.*;
import java.time.Instant;
import java.util.*;
import java.util.function.Supplier;

final class AuthorizationStore implements AutoCloseable {
    private final Connection db;
    final ObjectNode config;
    final String origin, issuer, client, tenant, team, gateway;
    final int revision;
    private static final SecureRandom RNG = new SecureRandom();

    static String random() {
        byte[] bytes = new byte[32];
        RNG.nextBytes(bytes);
        return encode(bytes);
    }

    static String encode(byte[] bytes) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    static String hash(String text) {
        try {
            return encode(MessageDigest.getInstance("SHA-256").digest(text.getBytes(UTF_8)));
        } catch (GeneralSecurityException e) {
            throw Failure.unavailable();
        }
    }

    static long now() {
        return Instant.now().getEpochSecond();
    }

    static ObjectNode object(Object value) {
        try {
            return Json.object(Json.bytes(value));
        } catch (IOException e) {
            throw Failure.invalid();
        }
    }

    static ObjectNode parse(String value) {
        try {
            return Json.object(value.getBytes(UTF_8));
        } catch (IOException e) {
            throw Failure.invalid();
        }
    }

    static String text(Object value) {
        return new String(Json.bytes(value), UTF_8);
    }

    static String basic(String client, String secret) {
        return "Basic "
                + Base64.getEncoder().encodeToString((client + ":" + secret).getBytes(UTF_8));
    }

    static void allow(boolean ok) {
        if (!ok) throw Failure.forbidden();
    }

    static void require(boolean ok) {
        if (!ok) throw Failure.invalid();
    }

    static void claim(boolean ok) {
        if (!ok) throw new Failure(409, "SUBMISSION_CONFLICT");
    }

    static String base(JsonNode node, String field) {
        String value = string(node, field);
        java.net.URI u = java.net.URI.create(value);
        require(
                u.getHost() != null
                        && ("https".equals(u.getScheme())
                                || "http".equals(u.getScheme()) && "127.0.0.1".equals(u.getHost()))
                        && u.getUserInfo() == null
                        && value.equals(u.getScheme() + "://" + u.getRawAuthority()));
        return value;
    }

    AuthorizationStore(Path root, Path file, Path path) throws IOException, SQLException {
        require(Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS));
        if (file.getFileSystem().supportedFileAttributeViews().contains("posix"))
            require(
                    Files.getPosixFilePermissions(file).stream()
                            .allMatch(v -> v.name().startsWith("OWNER_")));
        String raw = Files.readString(file);
        config = parse(raw);
        shape(
                config.deepCopy().without(List.of("controller", "scheduler")),
                "origin",
                "issuer",
                "clientId",
                "secret",
                "tenant",
                "team",
                "teamName",
                "revision",
                "gateway",
                "gatewayKey",
                "callbackKey",
                "subjects");
        if (config.has("controller")) {
            var controller = config.get("controller");
            shape(controller, "id", "key", "grants");
            id(controller, "id");
            require(id(controller, "key").length() == 43 && controller.get("grants").isArray());
            for (var g : controller.path("grants")) {
                shape(g, "agentId", "agentVersion", "actions", "until");
                id(g, "agentId");
                positive(g, "agentVersion");
                positive(g, "until");
                require(
                        g.path("actions").isArray()
                                && g.path("actions").valueStream().allMatch(v -> v.isTextual()));
            }
        }
        origin = base(config, "origin");
        issuer = base(config, "issuer");
        client = id(config, "clientId");
        tenant = id(config, "tenant");
        team = id(config, "team");
        gateway = base(config, "gateway");
        revision = config.path("revision").asInt();
        require(
                revision > 0
                        && config.get("revision").isInt()
                        && config.get("subjects").isArray()
                        && !string(config, "teamName").isBlank());
        for (String k : List.of("secret", "gatewayKey", "callbackKey"))
            require(id(config, k).length() == 43);
        if (config.has("scheduler")) {
            var scheduler = config.get("scheduler");
            shape(scheduler, "id", "key", "assignments");
            String name = id(scheduler, "id"), key = id(scheduler, "key");
            var controller = config.path("controller");
            require(
                    !name.equals(client)
                            && !name.equals(controller.path("id").asText())
                            && key.length() == 43
                            && !key.equals(controller.path("key").asText())
                            && !List.of("secret", "gatewayKey", "callbackKey").stream()
                                    .anyMatch(k -> key.equals(id(config, k))));
            var keys = scheduler.get("assignments");
            require(keys.isArray() && !keys.isEmpty());
            Set<String> seen = new HashSet<>();
            for (var v : keys)
                require(
                        v.isTextual()
                                && v.asText().matches("[A-Za-z0-9_-]{1,96}")
                                && seen.add(v.asText()));
        }
        Set<String> known = new HashSet<>();
        for (JsonNode p : config.get("subjects")) {
            shape(p, "sub", "actor");
            require(known.add(id(p, "sub")));
            id(p, "actor");
        }
        db = DriverManager.getConnection("jdbc:sqlite:" + path + ".authorization");
        try (Statement s = db.createStatement()) {
            s.execute("PRAGMA busy_timeout=5000");
            s.execute("PRAGMA foreign_keys=ON");
            s.execute("PRAGMA synchronous=FULL");
            for (String sql :
                    Files.readString(root.resolve("platform/authorization/schema.sql")).split(";"))
                if (!sql.isBlank()) s.execute(sql);
            var previous = row("SELECT * FROM access_connection ORDER BY revision DESC LIMIT 1");
            if (previous != null)
                require(
                        tenant.equals(previous.path("tenant").asText())
                                && (previous.path("revision").asInt() < revision
                                        || previous.path("revision").asInt() == revision
                                                && hash(raw)
                                                        .equals(previous.path("digest").asText())));
            run(
                    "INSERT OR IGNORE INTO access_connection VALUES(?,?,?,?,?)",
                    tenant,
                    issuer,
                    client,
                    revision,
                    hash(raw));
        } catch (SQLException | RuntimeException e) {
            db.close();
            throw e;
        }
    }

    private PreparedStatement prepare(String sql, Object... params) throws SQLException {
        PreparedStatement s = db.prepareStatement(sql);
        for (int i = 0; i < params.length; i++) s.setObject(i + 1, params[i]);
        return s;
    }

    synchronized int run(String sql, Object... params) {
        try (var s = prepare(sql, params)) {
            return s.executeUpdate();
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }

    synchronized List<ObjectNode> rows(String sql, Object... params) {
        List<ObjectNode> result = new ArrayList<>();
        try (var s = prepare(sql, params);
                var r = s.executeQuery()) {
            var meta = r.getMetaData();
            while (r.next()) {
                Map<String, Object> values = new LinkedHashMap<>();
                for (int i = 1; i <= meta.getColumnCount(); i++)
                    values.put(meta.getColumnLabel(i), r.getObject(i));
                result.add(object(values));
            }
            return result;
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }

    ObjectNode row(String sql, Object... params) {
        var results = rows(sql, params);
        return results.isEmpty() ? null : results.getFirst();
    }

    synchronized <T> T transaction(Supplier<T> work) {
        try (var s = db.createStatement()) {
            s.execute("BEGIN IMMEDIATE");
            try {
                T result = work.get();
                s.execute("COMMIT");
                return result;
            } catch (RuntimeException | SQLException e) {
                s.execute("ROLLBACK");
                throw e;
            }
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }

    public void close() {
        try {
            db.close();
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }
}
