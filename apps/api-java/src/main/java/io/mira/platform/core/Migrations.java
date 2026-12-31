package io.mira.platform.core;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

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
import java.util.Set;

record Migrations(Map<String, String> statements, Map<String, String> scripts) {
    private static void checkCapabilities(Path root, Set<String> domains, Set<String> enabled)
            throws IOException {
        var graph = Json.object(Files.readAllBytes(root.resolve("capabilities.json")));
        Fields.shape(graph, domains.toArray(String[]::new));
        var pending = new HashMap<String, Set<String>>();
        for (String name : domains) {
            var rule = graph.get(name);
            boolean any = rule.has("anyOf");
            String kind = any ? "anyOf" : "allOf";
            Fields.shape(rule, kind);
            var parents = new HashSet<String>();
            for (var value : Fields.list(rule, kind, domains.size())) {
                String parent = value.textValue();
                if (!domains.contains(parent) || !parents.add(parent)) throw Failure.invalid();
            }
            if (name.equals("access") != parents.isEmpty() || (any && parents.size() < 2))
                throw Failure.invalid();
            if (enabled.contains(name)
                    && !(any ? parents.stream().anyMatch(enabled::contains) : enabled.containsAll(parents)))
                throw Failure.invalid();
            pending.put(name, parents);
        }
        while (!pending.isEmpty()) {
            if (!pending.values().removeIf(parents -> parents.stream().noneMatch(pending::containsKey)))
                throw Failure.invalid();
        }
    }

    static Migrations load(Path root, ControlConfig config) throws IOException {
        var manifest = Json.object(Files.readAllBytes(root.resolve("manifest.json")));
        Fields.shape(manifest, "version", "files");
        if (!"DB03".equals(Fields.string(manifest, "version")) || !manifest.path("files").isArray())
            throw new IOException("Invalid DB03 manifest");
        Map<String, String> statements = new HashMap<>();
        Map<String, String> scripts = new LinkedHashMap<>();
        var completed = new HashSet<String>();
        var domains = new HashSet<String>();
        var numbers = new HashMap<String, Integer>();
        for (var item : manifest.path("files")) {
            Fields.shape(item, "name", "sha256");
            String file = Fields.string(item, "name");
            if (!file.matches("domains/[a-z][a-z0-9_-]*/([0-9]{3}|statements)\\.sql"))
                throw new IOException("Invalid migration path");
            // The installation ledger uses the stable domain-relative migration name.
            String path = file.substring("domains/".length());
            String domain = path.substring(0, path.indexOf('/'));
            if (!domain.equals("core")) domains.add(domain);
            if (!config.capabilities().contains(domain)) continue;
            byte[] bytes = Files.readAllBytes(root.resolve(file));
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
                    if (pair.length != 2
                            || pair[1].isBlank()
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
        checkCapabilities(root, domains, config.capabilities());
        if (!completed.equals(config.capabilities())
                || !scripts.keySet().iterator().next().startsWith("core/"))
            throw new IOException("Unknown DB03 capabilities");
        return new Migrations(Map.copyOf(statements), scripts);
    }

    private static void configure(Statement sql) throws SQLException {
        sql.execute("PRAGMA foreign_keys=ON");
        sql.execute("PRAGMA recursive_triggers=ON");
        sql.execute("PRAGMA trusted_schema=OFF");
        sql.execute("PRAGMA busy_timeout=3000");
        // Keep parent index pages hot during the full foreign-key check on catalog reopen.
        sql.execute("PRAGMA cache_size=-32768");
    }

    private static void apply(Statement target, String script) throws SQLException {
        for (String sql : script.split("(?m)^-- statement\\R"))
            if (!sql.isBlank()) target.execute(sql);
    }

    // SQLite can roll back automatically. Preserve the primary failure in either case.
    static void rollback(Statement statement, Throwable failure) {
        try {
            statement.execute("ROLLBACK");
        } catch (SQLException cleanup) {
            failure.addSuppressed(cleanup);
        }
    }

    private static List<List<String>> schema(Statement query) throws SQLException {
        List<List<String>> result = new ArrayList<>();
        try (ResultSet rows =
                query.executeQuery(
                        """
                        SELECT type,name,tbl_name,sql FROM sqlite_schema
                        WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name
                        """)) {
            while (rows.next())
                result.add(
                        List.of(
                                rows.getString(1),
                                rows.getString(2),
                                rows.getString(3),
                                rows.getString(4)));
        }
        return result;
    }

    void install(CoreStore core, Connection connection, ControlConfig config, boolean fresh)
            throws SQLException, IOException {
        try (Statement actual = connection.createStatement();
                Connection modelDb = DriverManager.getConnection("jdbc:sqlite::memory:");
                Statement model = modelDb.createStatement()) {
            configure(actual);
            configure(model);
            actual.execute("BEGIN IMMEDIATE");
            try {
                String installed = "";
                long epoch = 0;
                if (!fresh) {
                    var row = core.read(new CoreStore.Installation());
                    if (row == null
                            || !ControlConfig.BACKEND.equals(row.backend())
                            || !config.installationId().equals(row.installation_id())
                            || !config.verifier().equals(row.verifier_ref())
                            || !"serving".equals(row.state())) throw Failure.unavailable();
                    installed = row.baseline();
                    epoch = row.writer_epoch();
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
                    if (!previous.equals(
                                    scripts.keySet().stream().filter(previous::contains).toList())
                            || !schema(model).equals(schema(actual)))
                        throw new IOException("DB03 schema drift");
                }
                for (var entry : scripts.entrySet()) {
                    if (previous.contains(entry.getKey())) continue;
                    apply(actual, entry.getValue());
                    apply(model, entry.getValue());
                }
                if (!schema(model).equals(schema(actual)))
                    throw new IOException("DB03 schema mismatch");
                // SQLite compiles on prepare. Catch missing tables or columns before committing
                // installation.
                for (String sql : statements.values()) connection.prepareStatement(sql).close();
                try (ResultSet invalid = actual.executeQuery("PRAGMA foreign_key_check")) {
                    if (invalid.next()) throw new IOException("DB03 broken references");
                }
                try (ResultSet missing =
                        actual.executeQuery(
                                """
SELECT 1 FROM sqlite_schema t JOIN pragma_foreign_key_list(t.name) f
WHERE t.type='table' AND NOT EXISTS
  (SELECT 1 FROM sqlite_schema p WHERE p.type='table' AND p.name=f."table")
LIMIT 1\
""")) {
                    if (missing.next()) throw new IOException("DB03 missing parent");
                }
                String baseline = String.join("\n", scripts.keySet());
                if (fresh) {
                    core.write(
                            new CoreStore.CoreInstall(
                                    config.installationId(),
                                    config.verifier(),
                                    config.capabilityList(),
                                    baseline,
                                    System.currentTimeMillis()));
                } else if (core.write(
                                new CoreStore.CoreReopen(
                                        baseline,
                                        config.capabilityList(),
                                        config.installationId(),
                                        epoch))
                        != 1) throw Failure.unavailable();
                for (var tenant : config.tenants())
                    core.write(new CoreStore.CoreTenant(Fields.id(tenant, "tenant")));
                actual.execute("COMMIT");
            } catch (RuntimeException | IOException | SQLException | Error error) {
                rollback(actual, error);
                throw error;
            }
        }
    }
}
