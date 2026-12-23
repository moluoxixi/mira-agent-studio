package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.knowledge.Products;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;

/** A single installation writer. No transaction encompasses an upstream request. */
final class Database implements AutoCloseable {
    static final String BACKEND = "java";
    private final Connection connection;
    private final Map<String, String> statements;
    private final Path lock;
    private final Object lockKey;
    private final String verifier;
    private final Map<String, PackageReceipts.Receipt> receipts;
    private boolean closed;

    private Database(
            Connection connection,
            Map<String, String> statements,
            Path lock,
            Object lockKey,
            String verifier,
            Map<String, PackageReceipts.Receipt> receipts) {
        this.connection = connection;
        this.statements = statements;
        this.lock = lock;
        this.lockKey = lockKey;
        this.verifier = verifier;
        this.receipts = receipts;
    }

    static Database open(Path folder, Path path, Deployment deployment, Products products)
            throws IOException, SQLException {
        Path migrations = folder.resolve("migrations");
        JsonNode manifest = Json.object(Files.readAllBytes(migrations.resolve("manifest.json")));
        Fields.shape(manifest, "version", "files");
        JsonNode files = manifest.path("files");
        List<String> names = List.of("001.sql", "002.sql", "003.sql");
        if (Fields.positive(manifest, "version") != 1
                || !files.isArray()
                || files.size() != names.size())
            throw new IOException("Unsupported migration manifest");
        List<String> digests = new ArrayList<>();
        List<String> statementsToRun = new ArrayList<>();
        for (int i = 0; i < names.size(); i++) {
            Fields.shape(files.get(i), "name", "sha256");
            byte[] sql = Files.readAllBytes(migrations.resolve(names.get(i)));
            String sha = Secrets.hash(sql);
            if (!names.get(i).equals(files.get(i).path("name").textValue())
                    || !sha.equals(files.get(i).path("sha256").textValue()))
                throw new IOException("Migration digest mismatch");
            digests.add(sha);
            statementsToRun.addAll(
                    List.of(new String(sql, StandardCharsets.UTF_8).split("(?m)^-- statement\\R")));
        }
        String digest = Secrets.hash(digests.toArray(String[]::new));
        String[] steps = statementsToRun.toArray(String[]::new);
        String verifier = BACKEND + ":" + digest + ":" + deployment.keyHash;

        Map<String, String> statements = new HashMap<>();
        for (String fileName :
                List.of(
                        "statements.sql",
                        "directory.sql",
                        "environments.sql",
                        "conversations.sql",
                        "approvals.sql",
                        "node.sql",
                        "runtime-jobs.sql",
                        "workspace.sql")) {
            for (String block :
                    Files.readString(folder.resolve(fileName)).split("(?m)^-- name: ")) {
                if (block.isBlank()) continue;
                String[] statement = block.split("\\R", 2);
                if (statement.length != 2
                        || statements.putIfAbsent(statement[0].strip(), statement[1]) != null)
                    throw new IOException("Invalid named statements");
            }
        }

        Path file =
                Files.exists(path)
                        ? path.toRealPath()
                        : path.getParent().toRealPath().resolve(path.getFileName());
        Path lock = Files.createDirectory(file.resolveSibling(file.getFileName() + ".writer"));
        Object key = fileKey(lock);
        Connection connection = null;
        try {
            boolean fresh = !Files.exists(file) || Files.size(file) == 0;
            connection = DriverManager.getConnection("jdbc:sqlite:" + file.toUri().toASCIIString());
            Database store =
                    new Database(
                            connection,
                            statements,
                            lock,
                            key,
                            verifier,
                            PackageReceipts.load(folder, products));
            store.initialize(steps, fresh, products);
            return store;
        } catch (IOException | SQLException | RuntimeException error) {
            try {
                if (connection != null) connection.close();
            } finally {
                release(lock, key);
            }
            throw error;
        }
    }

    private static Object fileKey(Path lock) throws IOException {
        return Files.readAttributes(lock, BasicFileAttributes.class).fileKey();
    }

    private static void release(Path lock, Object key) throws IOException {
        if (key != null && key.equals(fileKey(lock))) Files.delete(lock);
    }

    private void initialize(String[] steps, boolean fresh, Products products)
            throws SQLException, IOException {
        try (Statement actual = connection.createStatement();
                Connection expected = DriverManager.getConnection("jdbc:sqlite::memory:");
                Statement model = expected.createStatement()) {
            for (Statement statement : List.of(model, actual)) {
                statement.execute("PRAGMA foreign_keys=ON");
                statement.execute("PRAGMA recursive_triggers=ON");
                statement.execute("PRAGMA trusted_schema=OFF");
                statement.execute("PRAGMA busy_timeout=3000");
            }
            for (String step : steps) if (!step.isBlank()) model.execute(step);
            actual.execute("BEGIN IMMEDIATE");
            try {
                long now = System.currentTimeMillis();
                if (fresh) {
                    for (String step : steps) if (!step.isBlank()) actual.execute(step);
                    update("install", id(), verifier, now, now);
                }
                if (!schema(model).equals(schema(actual))) throw new IOException("Schema mismatch");
                for (String sql : statements.values()) {
                    try (PreparedStatement checked = connection.prepareStatement(sql)) {
                        checked.getParameterMetaData();
                    }
                }
                verify();
                try (ResultSet invalid = actual.executeQuery("PRAGMA foreign_key_check")) {
                    if (invalid.next()) throw new IOException("Broken database references");
                }
                if (fresh) {
                    List<String> providers = new ArrayList<>(products.installed());
                    for (String provider : providers) {
                        String capability = capability(provider);
                        String hash = Secrets.hash(capability);
                        update(
                                "capabilities",
                                hash,
                                hash,
                                capability.getBytes(StandardCharsets.UTF_8).length,
                                "builtin:" + provider,
                                now,
                                now);
                        update(
                                "package",
                                BACKEND,
                                provider,
                                hash,
                                receipts.get(provider).build(),
                                now,
                                now);
                    }
                }
                actual.execute("COMMIT");
            } catch (IOException | SQLException | RuntimeException e) {
                actual.execute("ROLLBACK");
                throw e;
            }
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

    private static String capability(String provider) {
        return "whole-read-v1:" + provider;
    }

    boolean enabled(String provider) {
        Row row = one("enabled", BACKEND, provider);
        var receipt = receipts.get(provider);
        return row != null
                && receipt != null
                && receipt.configured()
                && receipt.build().equals(row.text("build_hash"))
                && Secrets.hash(capability(provider)).equals(row.text("capabilities"));
    }

    private void verify() {
        Row writer = one("installation");
        if (writer == null
                || writer.number("format_no") != 1
                || !verifier.equals(writer.text("verifier_ref"))
                || !"serving".equals(writer.text("state"))) throw Failure.unavailable();
    }

    synchronized <T> T transaction(Supplier<T> work) {
        if (closed) throw Failure.unavailable();
        try (Statement sql = connection.createStatement()) {
            sql.execute("BEGIN IMMEDIATE");
            try {
                verify();
                T result = work.get();
                sql.execute("COMMIT");
                return result;
            } catch (RuntimeException | SQLException e) {
                sql.execute("ROLLBACK");
                throw e;
            }
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }

    int update(String name, Object... values) {
        try (PreparedStatement sql = prepare(name, values)) {
            return sql.executeUpdate();
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }

    Row one(String name, Object... values) {
        List<Row> rows = all(name, values);
        if (rows.size() > 1) throw Failure.unavailable();
        return rows.isEmpty() ? null : rows.getFirst();
    }

    List<Row> all(String name, Object... values) {
        try (PreparedStatement sql = prepare(name, values);
                ResultSet result = sql.executeQuery()) {
            var columns = result.getMetaData();
            List<Row> rows = new ArrayList<>();
            while (result.next()) {
                Map<String, Object> fields = new HashMap<>();
                for (int i = 1; i <= columns.getColumnCount(); i++)
                    fields.put(columns.getColumnLabel(i), result.getObject(i));
                rows.add(new Row(fields));
            }
            return rows;
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }

    private PreparedStatement prepare(String name, Object[] values) throws SQLException {
        String source = statements.get(name);
        if (source == null) throw new IllegalStateException("Unknown statement " + name);
        PreparedStatement sql = connection.prepareStatement(source);
        try {
            if (sql.getParameterMetaData().getParameterCount() != values.length)
                throw new IllegalStateException("Parameter count mismatch for " + name);
            for (int i = 0; i < values.length; i++) sql.setObject(i + 1, values[i]);
            return sql;
        } catch (RuntimeException | SQLException e) {
            sql.close();
            throw e;
        }
    }

    static String id() {
        return UUID.randomUUID().toString();
    }

    record Row(Map<String, Object> fields) {
        String text(String name) {
            return (String) fields.get(name);
        }

        long number(String name) {
            return ((Number) fields.get(name)).longValue();
        }

        byte[] bytes(String name) {
            return (byte[]) fields.get(name);
        }
    }

    @Override
    public synchronized void close() throws SQLException, IOException {
        if (closed) return;
        closed = true;
        connection.close();
        release(lock, lockKey);
    }
}
