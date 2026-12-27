package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.knowledge.Products;

import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.jdbc.support.JdbcTransactionManager;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.support.TransactionTemplate;
import org.sqlite.SQLiteConfig;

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
    private long writerEpoch;
    private Db03Lease writer;
    private Db03Witness witness;
    private TransactionTemplate transactions;
    private String change;
    private List<Map<String, Object>> journal;
    private Runnable afterRejection;
    private List<Runnable> rollback;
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

    static Database open(Path folder, Path path, Db03Config config) throws IOException, SQLException {
        var plan = Db03Migrations.load(folder.resolve("migrations/db03"), config);
        Path file = path.getParent().toRealPath().resolve(path.getFileName());
        var lease = Db03Lease.acquire(file);
        Connection connection = null;
        Db03Witness witness = null;
        try {
            boolean fresh = !Files.exists(file);
            if (fresh && config.capabilities().contains("access")) Db03Witness.location(file, config, true);
            var sqlite = new SQLiteConfig();
            sqlite.setTransactionMode(SQLiteConfig.TransactionMode.IMMEDIATE);
            connection = DriverManager.getConnection("jdbc:sqlite:" + file.toUri().toASCIIString(), sqlite.toProperties());
            lease.bind();
            var db = new Database(connection, plan.statements(), null, null, config.verifier(), Map.of());
            db.writer = lease;
            boolean newWitness = fresh;
            if (!fresh && config.capabilities().contains("access")) {
                var installed = db.one("installation");
                if (installed == null || !BACKEND.equals(installed.text("backend"))
                        || !config.verifier().equals(installed.text("verifier_ref")))
                    throw Failure.unavailable();
                newWitness = !List.of(installed.text("capabilities").split(",")).contains("access");
                if (newWitness) Db03Witness.location(file, config, true);
                if (!newWitness) {
                    witness = Db03Witness.open(file, config, false);
                    witness.verify(db);
                }
            }
            plan.install(db, connection, config, fresh);
            db.writerEpoch = db.one("installation").number("writer_epoch");
            if (config.capabilities().contains("access") && newWitness) {
                witness = Db03Witness.open(file, config, true);
                witness.verify(db);
            }
            db.witness = witness;
            // One connection stays bound to the verified file and writer lease for the entire installation.
            var manager = new JdbcTransactionManager(new SingleConnectionDataSource(connection, true));
            manager.setRollbackOnCommitFailure(true);
            db.transactions = new TransactionTemplate(manager);
            return db;
        } catch (IOException | SQLException | RuntimeException error) {
            try {
                if (witness != null) witness.close();
                if (connection != null) connection.close();
            } finally {
                lease.close();
            }
            throw error;
        }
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

    static List<List<String>> schema(Statement query) throws SQLException {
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
        if (writer != null) {
            try {
                writer.verify();
            } catch (IOException failure) {
                throw Failure.unavailable();
            }
        }
        Row installed = one("installation");
        if (installed == null
                || installed.number("format_no") != (writerEpoch == 0 ? 1 : 3)
                || (writerEpoch != 0 && (installed.number("writer_epoch") != writerEpoch
                        || !BACKEND.equals(installed.text("backend"))))
                || !verifier.equals(installed.text("verifier_ref"))
                || !"serving".equals(installed.text("state"))) throw Failure.unavailable();
    }

    synchronized <T> T transaction(Supplier<T> work) {
        return commit(work, false);
    }

    synchronized <T> T deny(Supplier<T> work) {
        return commit(work, true);
    }

    synchronized void requireRecovery() {
        if (witness == null) throw Failure.unavailable();
        witness.requireRecovery();
    }

    void afterRejection(Runnable audit) {
        if (!Thread.holdsLock(this) || witness == null) throw Failure.unavailable();
        afterRejection = audit;
    }

    void afterRollback(Runnable action) {
        if (!Thread.holdsLock(this) || rollback == null) throw Failure.unavailable();
        rollback.add(action);
    }

    private record Result<T>(T value, Db03Witness.Cut cut) {}

    private <T> Result<T> stage(Supplier<T> work, boolean deny) {
        verify();
        T value = work.get();
        if (witness == null || change == null) return new Result<>(value, null);
        var cut = witness.record(this, change, deny);
        if (journal != null) {
            var steps = journal;
            journal = null;
            witness.stage(this, cut, steps);
        }
        return new Result<>(value, cut);
    }

    private <T> Result<T> legacy(Supplier<T> work) throws SQLException {
        try (Statement sql = connection.createStatement()) {
            sql.execute("BEGIN IMMEDIATE");
            try {
                verify();
                T result = work.get();
                sql.execute("COMMIT");
                return new Result<>(result, null);
            } catch (RuntimeException | SQLException e) {
                sql.execute("ROLLBACK");
                throw e;
            }
        }
    }

    private <T> T commit(Supplier<T> work, boolean deny) {
        if (closed || rollback != null) throw Failure.unavailable();
        if (witness != null && !deny) witness.verify(this);
        change = null;
        journal = witness != null && witness.journaling() ? new ArrayList<>() : null;
        afterRejection = null;
        rollback = new ArrayList<>();
        Result<T> result;
        try {
            result = transactions == null ? legacy(work) : transactions.execute(status -> stage(work, deny));
        } catch (RuntimeException | SQLException e) {
            Runnable audit = afterRejection;
            afterRejection = null;
            var cleanup = rollback;
            rollback = null;
            for (var action : cleanup.reversed()) {
                try {
                    action.run();
                } catch (RuntimeException failure) {
                    e.addSuppressed(failure);
                }
            }
            if (audit != null) transaction(() -> {
                audit.run();
                return null;
            });
            if (e instanceof TransactionException || e instanceof SQLException) throw Failure.unavailable();
            throw (RuntimeException) e;
        } finally {
            journal = null;
            rollback = null;
        }
        // Publishing is separate. On an interrupted publish, verify() replays committed evidence.
        if (result.cut() != null) witness.publish(this, result.cut());
        return result.value();
    }

    synchronized int update(String name, Object... values) {
        try (PreparedStatement sql = prepare(name, values)) {
            int written = sql.executeUpdate();
            if (witness != null && written > 0)
                change = Secrets.hash(change == null ? "" : change, name, Secrets.hash(Json.bytes(values)));
            if (journal != null && written > 0) {
                var args = new ArrayList<Object>();
                for (Object value : values) {
                    if (value instanceof byte[] bytes) args.add(Map.of("bytes", bytes));
                    else if (value instanceof Long number) args.add(Map.of("integer", number.toString()));
                    else args.add(value);
                }
                journal.add(Map.of("statement", name, "digest", Secrets.hash(statements.get(name)),
                        "written", written, "args", args));
            }
            return written;
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }

    Row one(String name, Object... values) {
        List<Row> rows = all(name, values);
        if (rows.size() > 1) throw Failure.unavailable();
        return rows.isEmpty() ? null : rows.getFirst();
    }

    synchronized List<Row> all(String name, Object... values) {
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
        try {
            if (witness != null) witness.close();
        } finally {
            try {
                connection.close();
            } finally {
                if (writer != null) writer.close();
                else release(lock, lockKey);
            }
        }
    }
}
