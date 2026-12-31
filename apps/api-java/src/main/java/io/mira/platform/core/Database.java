package io.mira.platform.core;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.jdbc.support.JdbcTransactionManager;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.support.TransactionTemplate;
import org.sqlite.SQLiteConfig;
import org.sqlite.SQLiteConnection;
import org.sqlite.SQLiteErrorCode;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiFunction;
import java.util.function.Supplier;

/** A single installation writer. No transaction encompasses an upstream request. */
public final class Database implements BoundStatements, AutoCloseable {
    private final SQLiteConnection connection;
    private final Map<String, String> statements;
    private final String verifier;
    private final String installationId;
    private final Set<String> tenants = new HashSet<>();

    private long writerEpoch;
    private final Lease writer;
    private Witness witness;
    private TransactionTemplate transactions;
    private Pending pending;
    private boolean closed;

    private Database(
            Connection connection,
            Map<String, String> statements,
            Lease writer,
            ControlConfig config) throws SQLException {
        this.connection = connection.unwrap(SQLiteConnection.class);
        this.statements = statements;
        this.verifier = config.verifier();
        this.installationId = config.installationId();
        for (var tenant : config.tenants()) tenants.add(Fields.id(tenant, "tenant"));
        this.writer = writer;
    }

    public static Database open(
            BiFunction<BoundStatements, String, RecoveryJournal> journal,
            Path folder,
            Path path,
            ControlConfig config)
            throws IOException, SQLException {
        var plan = Migrations.load(folder, config);
        var lease = Lease.acquire(Lease.realFile(path));
        Path file = lease.database;
        Connection connection = null;
        Witness witness = null;
        try {
            boolean fresh = !Files.exists(file);
            if (fresh && config.capabilities().contains("access"))
                Witness.location(file, config, true);
            connection = DriverManager.getConnection("jdbc:sqlite:" + file.toUri().toASCIIString());
            lease.bind();
            var db = new Database(connection, plan.statements(), lease, config);
            var core = new CoreStore(db);
            boolean newWitness = fresh;
            if (!fresh && config.capabilities().contains("access")) {
                var installed = core.read(new CoreStore.Installation());
                if (installed == null
                        || !ControlConfig.BACKEND.equals(installed.backend())
                        || !config.verifier().equals(installed.verifier_ref()))
                    throw Failure.unavailable();
                newWitness = !List.of(installed.capabilities().split(",")).contains("access");
                if (newWitness) Witness.location(file, config, true);
                if (!newWitness) {
                    witness =
                            Witness.open(
                                    file,
                                    config,
                                    false,
                                    core,
                                    journal.apply(db, config.installationId()));
                    witness.verify();
                }
            }
            plan.install(core, connection, config, fresh);
            db.writerEpoch = core.read(new CoreStore.Installation()).writer_epoch();
            if (config.capabilities().contains("access") && newWitness) {
                witness =
                        Witness.open(
                                file,
                                config,
                                true,
                                core,
                                journal.apply(db, config.installationId()));
                witness.verify();
            }
            db.witness = witness;
            // One connection stays bound to the verified file and writer lease for the entire
            // installation.
            var manager =
                    new JdbcTransactionManager(new SingleConnectionDataSource(connection, true));
            manager.setRollbackOnCommitFailure(true);
            db.transactions = new TransactionTemplate(manager);
            return db;
        } catch (IOException | SQLException | RuntimeException | Error error) {
            var failedConnection = connection;
            var failedWitness = witness;
            try (lease;
                    failedConnection;
                    failedWitness) {
                throw error;
            }
        }
    }

    public Path file() {
        return writer.database;
    }

    public record Checkpoint(long recoveryPoint, long writerEpoch) {}

    public Checkpoint checkpoint() {
        var row = new CoreStore(this).read(new CoreStore.Installation());
        if (row == null) throw Failure.unavailable();
        return new Checkpoint(row.recovery_point(), row.writer_epoch());
    }

    private void verify() {
        try {
            writer.verify();
        } catch (IOException failure) {
            throw Failure.unavailable();
        }
        var installed = new CoreStore(this).read(new CoreStore.Installation());
        if (installed == null
                || installed.format_no() != 3
                || installed.writer_epoch() != writerEpoch
                || !ControlConfig.BACKEND.equals(installed.backend())
                || !verifier.equals(installed.verifier_ref())
                || !"serving".equals(installed.state())) throw Failure.unavailable();
    }

    public <T> T transaction(Supplier<T> work) {
        return commit(work, false);
    }

    public <T> T deny(Supplier<T> work) {
        return commit(work, true);
    }

    public synchronized void requireRecovery() {
        if (witness == null) throw Failure.unavailable();
        witness.requireRecovery();
    }

    public void afterRejection(Runnable audit) {
        if (!Thread.holdsLock(this) || pending == null || witness == null)
            throw Failure.unavailable();
        pending.afterRejection = audit;
    }

    public void afterRollback(Runnable action) {
        if (!Thread.holdsLock(this) || pending == null) throw Failure.unavailable();
        pending.rollback.add(action);
    }

    private static final class Pending {
        final List<Runnable> rollback = new ArrayList<>();
        Runnable afterRejection;
        List<Map<String, Object>> journal;
        String change;
        Witness.Cut cut;

        void stage(Witness witness, boolean deny) {
            if (witness == null || change == null) return;
            cut = witness.record(change, deny);
            if (journal != null) {
                var steps = journal;
                journal = null;
                witness.stage(cut, steps);
            }
        }
    }

    private synchronized <T> T commit(Supplier<T> work, boolean deny) {
        if (closed || transactions == null || pending != null) throw Failure.unavailable();
        var sqlite = connection.getConnectionConfig();
        // An uncertain BEGIN or cleanup must not let Spring join an unowned transaction.
        if (!sqlite.isAutoCommit()) throw Failure.unavailable();
        if (witness != null && !deny) witness.verify();
        var current = new Pending();
        if (witness != null && witness.journaling()) current.journal = new ArrayList<>();
        pending = current;
        T result;
        try {
            sqlite.setTransactionMode(SQLiteConfig.TransactionMode.IMMEDIATE);
            result =
                    transactions.execute(
                            status -> {
                                // sqlite-jdbc starts an empty transaction after commit or rollback. Spring only closes it.
                                sqlite.setTransactionMode(SQLiteConfig.TransactionMode.DEFERRED);
                                verify();
                                T value = work.get();
                                current.stage(witness, deny);
                                return value;
                            });
        } catch (RuntimeException | Error e) {
            // sqlite-jdbc flips its flag before BEGIN IMMEDIATE acquires the writer lock.
            if (e instanceof CannotCreateTransactionException
                    && e.getCause() instanceof SQLException sql
                    && sql.getErrorCode() == SQLiteErrorCode.SQLITE_BUSY.code)
                sqlite.setAutoCommit(true);
            pending = null;
            for (var action : current.rollback.reversed()) {
                try {
                    action.run();
                } catch (RuntimeException | Error failure) {
                    if (failure != e) e.addSuppressed(failure);
                }
            }
            Runnable audit = current.afterRejection;
            if (audit != null)
                transaction(
                        () -> {
                            audit.run();
                            return null;
                        });
            if (e instanceof TransactionException) throw Failure.unavailable();
            throw e;
        } finally {
            pending = null;
        }
        // Publishing is separate. On an interrupted publish, verify() replays committed evidence.
        if (current.cut != null) witness.publish(current.cut);
        return result;
    }

    private void validate(String signature, Object[] values) {
        if (values.length == 0 && signature.isEmpty()) return;
        String[] types = signature.split(" ");
        if (values.length != types.length) throw Failure.unavailable();
        for (int i = 0; i < values.length; i++) {
            Object value = values[i];
            String type = types[i];
            if (value == null && type.endsWith("?")) continue;
            boolean valid =
                    switch (type) {
                        case "tenant" ->
                                value instanceof String t && !t.isBlank() && tenants.contains(t);
                        case "installation" -> installationId.equals(value);
                        case "int", "int?" -> BoundStatements.safeInteger(value);
                        case "limit" ->
                                BoundStatements.safeInteger(value)
                                        && ((Number) value).longValue() > 0
                                        && ((Number) value).longValue() <= 101;
                        case "text", "text?" -> value instanceof String;
                        case "blob", "blob?" -> value instanceof byte[];
                        default -> false;
                    };
            if (!valid) throw Failure.invalid();
        }
    }

    @Override
    public synchronized <T> T readBound(
            String name, String signature, Decoder<T> decoder, Object... values) {
        validate(signature, values);
        try (PreparedStatement sql = prepare(name, values);
                ResultSet rows = sql.executeQuery()) {
            if (!rows.next()) return null;
            T value = decoder.read(new Projection(rows));
            if (rows.next()) throw Failure.unavailable();
            return value;
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }

    @Override
    public synchronized <T> List<T> listBound(
            String name, String signature, Decoder<T> decoder, Object... values) {
        validate(signature, values);
        try (PreparedStatement sql = prepare(name, values);
                ResultSet rows = sql.executeQuery()) {
            var projection = new Projection(rows);
            List<T> result = new ArrayList<>();
            while (rows.next()) {
                if (result.size() == 10_000) throw Failure.unavailable();
                result.add(decoder.read(projection));
            }
            return result;
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }

    @Override
    public synchronized int writeBound(String name, String signature, Object... values) {
        if (transactions != null && pending == null) throw Failure.unavailable();
        validate(signature, values);
        try (PreparedStatement sql = prepare(name, values)) {
            int written = sql.executeUpdate();
            if (pending == null || witness == null || written <= 0) return written;
            pending.change =
                    Secrets.hash(
                            pending.change == null ? "" : pending.change,
                            name,
                            Secrets.hash(Json.bytes(values)));
            if (pending.journal != null) {
                var args = new ArrayList<Object>();
                for (Object value : values) {
                    if (value instanceof byte[] bytes) args.add(Map.of("bytes", bytes));
                    else if (value instanceof Long number)
                        args.add(Map.of("integer", number.toString()));
                    else args.add(value);
                }
                pending.journal.add(
                        Map.of(
                                "statement",
                                name,
                                "digest",
                                Secrets.hash(statements.get(name)),
                                "written",
                                written,
                                "args",
                                args));
            }
            return written;
        } catch (SQLException e) {
            throw Failure.unavailable();
        }
    }

    public static final class Counter {
        public long queries;
    }

    private final ThreadLocal<Counter> counter = new ThreadLocal<>();

    public <T> T measure(Counter current, Supplier<T> work) {
        counter.set(current);
        try {
            return work.get();
        } finally {
            counter.remove();
        }
    }

    private PreparedStatement prepare(String name, Object[] values) throws SQLException {
        var current = counter.get();
        if (current != null) current.queries++;
        String source = statements.get(name);
        if (source == null) throw new IllegalStateException("Unknown statement " + name);
        PreparedStatement sql = connection.prepareStatement(source);
        try {
            if (sql.getParameterMetaData().getParameterCount() != values.length)
                throw new IllegalStateException("Parameter count mismatch for " + name);
            for (int i = 0; i < values.length; i++) sql.setObject(i + 1, values[i]);
            return sql;
        } catch (RuntimeException | SQLException | Error e) {
            try (sql) {
                throw e;
            }
        }
    }

    public static String id() {
        return UUID.randomUUID().toString();
    }

    @Override
    public synchronized void close() throws SQLException, IOException {
        if (closed) return;
        closed = true;
        try (writer;
                connection) {
            if (witness != null) witness.close();
        }
    }
}
