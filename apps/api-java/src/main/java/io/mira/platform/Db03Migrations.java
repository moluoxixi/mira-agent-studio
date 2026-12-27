package io.mira.platform;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

record Db03Migrations(Map<String, String> statements, Map<String, String> scripts) {
    static Db03Migrations load(Path root, Db03Config config) throws IOException {
        var manifest = Json.object(Files.readAllBytes(root.resolve("manifest.json")));
        Fields.shape(manifest, "version", "files");
        if (!"DB03".equals(Fields.string(manifest, "version")) || !manifest.path("files").isArray())
            throw new IOException("Invalid DB03 manifest");
        Map<String, String> statements = new HashMap<>();
        Map<String, String> scripts = new LinkedHashMap<>();
        var completed = new HashSet<String>();
        var numbers = new HashMap<String, Integer>();
        for (var item : manifest.path("files")) {
            Fields.shape(item, "name", "sha256");
            String path = Fields.string(item, "name");
            if (!path.matches("[a-z][a-z0-9_-]*/([0-9]{3}|statements)\\.sql"))
                throw new IOException("Invalid migration path");
            String domain = path.substring(0, path.indexOf('/'));
            if (!config.capabilities().contains(domain)) continue;
            byte[] bytes = Files.readAllBytes(root.resolve(path));
            String digest = Secrets.hash(bytes);
            if (!digest.equals(Fields.string(item, "sha256")) || completed.contains(domain))
                throw new IOException("DB03 migration mismatch");
            String sql = new String(bytes, StandardCharsets.UTF_8);
            if (path.endsWith("/statements.sql")) {
                if (!numbers.containsKey(domain) || !completed.add(domain))
                    throw new IOException("Missing migrations");
                for (String block : sql.split("(?m)^-- name: ")) {
                    if (block.isBlank()) continue;
                    String[] pair = block.split("\\R", 2);
                    if (pair.length != 2 || pair[1].isBlank()
                            || statements.putIfAbsent(pair[0].strip(), pair[1]) != null)
                        throw new IOException("Invalid DB03 named SQL");
                }
            } else {
                int next = numbers.merge(domain, 1, Integer::sum);
                if (!path.endsWith("/%03d.sql".formatted(next)) || sql.isBlank())
                    throw new IOException("Unordered DB03 migration");
                scripts.put(path + "@" + digest, sql);
            }
        }
        if (!completed.equals(config.capabilities())
                || !scripts.keySet().iterator().next().startsWith("core/"))
            throw new IOException("Unknown DB03 capabilities");
        return new Db03Migrations(Map.copyOf(statements), scripts);
    }

    private static void apply(Statement target, String script) throws SQLException {
        for (String sql : script.split("(?m)^-- statement\\R"))
            if (!sql.isBlank()) target.execute(sql);
    }

    void install(Database db, Connection connection, Db03Config config, boolean fresh)
            throws SQLException, IOException {
        try (Statement actual = connection.createStatement();
                Connection modelDb = DriverManager.getConnection("jdbc:sqlite::memory:");
                Statement model = modelDb.createStatement()) {
            for (Statement sql : List.of(actual, model)) {
                sql.execute("PRAGMA foreign_keys=ON");
                sql.execute("PRAGMA recursive_triggers=ON");
                sql.execute("PRAGMA trusted_schema=OFF");
                sql.execute("PRAGMA busy_timeout=3000");
            }
            actual.execute("BEGIN IMMEDIATE");
            try {
                String installed = "";
                long epoch = 0;
                if (!fresh) {
                    var row = db.one("installation");
                    if (row == null || !Database.BACKEND.equals(row.text("backend")) || !config.installationId().equals(row.text("installation_id"))
                            || !config.verifier().equals(row.text("verifier_ref"))
                            || !"serving".equals(row.text("state"))) throw Failure.unavailable();
                    installed = row.text("baseline");
                    epoch = row.number("writer_epoch");
                    if (installed.isBlank()) throw Failure.unavailable();
                }
                var previous = new ArrayList<String>();
                if (!fresh) {
                    for (String key : installed.split("\\n")) {
                        if (!scripts.containsKey(key) || previous.contains(key))
                            throw new IOException("DB03 baseline changed");
                        previous.add(key);
                        apply(model, scripts.get(key));
                    }
                    if (!previous.equals(scripts.keySet().stream().filter(previous::contains).toList())
                            || !Database.schema(model).equals(Database.schema(actual)))
                        throw new IOException("DB03 schema drift");
                }
                for (var entry : scripts.entrySet()) {
                    if (previous.contains(entry.getKey())) continue;
                    apply(actual, entry.getValue());
                    apply(model, entry.getValue());
                }
                if (!Database.schema(model).equals(Database.schema(actual)))
                    throw new IOException("DB03 schema mismatch");
                for (String sql : statements.values()) {
                    try (var statement = connection.prepareStatement(sql)) {
                        statement.getParameterMetaData();
                    }
                }
                try (ResultSet invalid = actual.executeQuery("PRAGMA foreign_key_check")) {
                    if (invalid.next()) throw new IOException("DB03 broken references");
                }
                try (ResultSet missing = actual.executeQuery("""
                        SELECT 1 FROM sqlite_schema t JOIN pragma_foreign_key_list(t.name) f
                        WHERE t.type='table' AND NOT EXISTS
                          (SELECT 1 FROM sqlite_schema p WHERE p.type='table' AND p.name=f."table")
                        LIMIT 1""")) {
                    if (missing.next()) throw new IOException("DB03 missing parent");
                }
                String baseline = String.join("\n", scripts.keySet());
                if (fresh) {
                    db.update("core.install", config.installationId(), config.verifier(),
                            config.capabilityList(), baseline, System.currentTimeMillis());
                } else if (db.update("core.reopen", baseline, config.capabilityList(),
                        config.installationId(), epoch) != 1) throw Failure.unavailable();
                for (var tenant : config.tenants()) db.update("core.tenant", Fields.id(tenant, "tenant"));
                actual.execute("COMMIT");
            } catch (RuntimeException | IOException | SQLException error) {
                actual.execute("ROLLBACK");
                throw error;
            }
        }
    }
}
