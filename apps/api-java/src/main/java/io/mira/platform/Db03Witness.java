package io.mira.platform;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Map;

/** Separate writer. A failed or missing cut may block grants but cannot undo local revocation. */
final class Db03Witness implements AutoCloseable {
    record Cut(long position, String hash) {}

    private final Db03Lease lease;
    private final CoreStore core;
    private final AccessStore access;
    private final String installation;
    private final String root;
    private final Connection store;
    private final Secrets receipts;
    private final Secrets guards;
    private final Secrets journal;

    static Db03Witness open(
            Path control, Db03Config config, boolean fresh, CoreStore core, AccessStore access)
            throws IOException, SQLException {
        var lease = Db03Lease.acquire(location(control, config, fresh));
        try {
            return new Db03Witness(config, fresh, lease, core, access);
        } catch (IOException | SQLException | RuntimeException | Error error) {
            try (lease) {
                throw error;
            }
        }
    }

    static Path location(Path control, Db03Config config, boolean fresh) throws IOException {
        String configured = config.environment().get("MIRA_DB03_WITNESS_DB");
        if (configured == null && !config.rehearsal()) throw new IOException("Witness required");
        Path location =
                configured == null
                        ? control.resolveSibling(control.getFileName() + ".witness")
                        : Path.of(configured);
        if (!location.isAbsolute()) throw new IOException("Invalid witness");
        Path path = Db03Lease.realFile(location);
        if (path.equals(control)
                || Files.isSymbolicLink(path)
                || Files.exists(path) == fresh
                || Files.exists(path) && Files.isSameFile(path, control))
            throw new IOException("Invalid witness");
        return path;
    }

    private Db03Witness(
            Db03Config config, boolean fresh, Db03Lease lease, CoreStore core, AccessStore access)
            throws SQLException, IOException {
        this.lease = lease;
        this.core = core;
        this.access = access;
        installation = config.installationId();
        root = Secrets.hash("witness", config.verifier());
        receipts = config.secrets();
        String recovery = config.environment().get("MIRA_DB03_JOURNAL_KEY");
        journal = recovery == null ? null : new Secrets(recovery);
        String guard = config.environment().get("MIRA_DB03_GUARD_KEY");
        guards =
                config.rehearsal()
                        ? new Secrets(Secrets.hash("rehearsal", root))
                        : guard != null && guard.matches("[0-9a-f]{64}")
                                ? new Secrets(guard)
                                : null;
        store =
                DriverManager.getConnection(
                        "jdbc:sqlite:" + lease.database.toUri().toASCIIString());
        try (var statement = store.createStatement()) {
            lease.bind();
            statement.execute("PRAGMA synchronous=FULL");
            statement.execute("PRAGMA trusted_schema=OFF");
            if (fresh) {
                statement.execute(
                        """
CREATE TABLE m_witness_entry(
  installation_id TEXT NOT NULL,position INTEGER NOT NULL,chain_hash TEXT NOT NULL,
  PRIMARY KEY(installation_id,position))\
""");
                if (journal != null)
                    statement.execute(
                            """
CREATE TABLE m_witness_journal(
  installation_id TEXT NOT NULL,position INTEGER NOT NULL,previous_hash TEXT NOT NULL,
  journal BLOB NOT NULL,journal_hash TEXT NOT NULL,PRIMARY KEY(installation_id,position),
  FOREIGN KEY(installation_id,position) REFERENCES m_witness_entry(installation_id,position))\
""");
                if (journal != null) {
                    statement.execute(
                            "CREATE TABLE m_witness_fence(installation_id TEXT PRIMARY KEY NOT"
                                + " NULL,epoch INTEGER NOT NULL)");
                    try (var fence =
                            store.prepareStatement("INSERT INTO m_witness_fence VALUES(?,1)")) {
                        fence.setString(1, installation);
                        fence.executeUpdate();
                    }
                }
                statement.execute(
                        """
                        CREATE TABLE m_witness_cut(
                          installation_id TEXT PRIMARY KEY NOT NULL,position INTEGER NOT NULL,
                          chain_hash TEXT NOT NULL)\
                        """);
                statement.execute(
                        """
CREATE TABLE m_witness_guard(
  installation_id TEXT NOT NULL,kind TEXT NOT NULL,valid_until INTEGER NOT NULL,
  proof BLOB NOT NULL,proof_hash TEXT NOT NULL,PRIMARY KEY(installation_id,kind))\
""");
                if (config.rehearsal()) {
                    long until = System.currentTimeMillis() + 86_400_000L;
                    for (String kind : new String[] {"preservation", "backup"}) {
                        byte[] data =
                                Json.bytes(
                                        Map.of(
                                                "installation",
                                                installation,
                                                "kind",
                                                kind,
                                                "until",
                                                until));
                        try (var write =
                                store.prepareStatement(
                                        "INSERT INTO m_witness_guard VALUES(?,?,?,?,?)")) {
                            write.setString(1, installation);
                            write.setString(2, kind);
                            write.setLong(3, until);
                            write.setBytes(
                                    4,
                                    guards.seal(Secrets.hash("guard", installation, kind), data));
                            write.setString(5, Secrets.hash(data));
                            write.executeUpdate();
                        }
                    }
                }
                try (var first =
                        store.prepareStatement("INSERT INTO m_witness_cut VALUES(?,0,?)")) {
                    first.setString(1, installation);
                    first.setString(2, root);
                    first.executeUpdate();
                }
            }
        } catch (IOException | SQLException | RuntimeException | Error e) {
            try (store) {
                throw e;
            }
        }
    }

    void requireRecovery() {
        if (guards == null) throw Failure.unavailable();
        try (var query =
                store.prepareStatement(
                        """
                        SELECT kind,valid_until,proof,proof_hash FROM m_witness_guard
                        WHERE installation_id=? AND kind IN ('preservation','backup')\
                        """)) {
            sameFile();
            query.setString(1, installation);
            int count = 0;
            try (var rows = query.executeQuery()) {
                while (rows.next()) {
                    String kind = rows.getString(1);
                    var proof =
                            guards.open(
                                    Secrets.hash("guard", installation, kind),
                                    rows.getBytes(3),
                                    rows.getString(4));
                    if (!installation.equals(proof.path("installation").textValue())
                            || !kind.equals(proof.path("kind").textValue())
                            || rows.getLong(2) != proof.path("until").longValue()
                            || rows.getLong(2) <= System.currentTimeMillis())
                        throw Failure.unavailable();
                    count++;
                }
            }
            if (count != 2) throw Failure.unavailable();
        } catch (IOException | SQLException error) {
            throw Failure.unavailable();
        }
    }

    private Cut local() {
        var last = access.read(new AccessStore.AccessCut(installation));
        return last == null ? new Cut(0, root) : new Cut(last.position(), last.chain_hash());
    }

    private void sameFile() throws IOException {
        lease.verify();
    }

    private void checkWriter() throws SQLException {
        if (journal == null) return;
        try (var fence =
                store.prepareStatement(
                        "SELECT epoch FROM m_witness_fence WHERE installation_id=?")) {
            fence.setString(1, installation);
            try (var head = fence.executeQuery()) {
                if (!head.next()
                        || head.getLong(1) > core.read(new CoreStore.Installation()).writer_epoch())
                    throw Failure.unavailable();
            }
        }
    }

    void verify() {
        Cut current = local();
        Cut external;
        if (core.read(new CoreStore.Installation()).recovery_point() != current.position())
            throw Failure.unavailable();
        // SQLite can count the whole B-tree directly only after both key bounds prove the scope.
        try (var read =
                store.prepareStatement(
                        """
SELECT c.position,c.chain_hash, (SELECT MAX(position) FROM m_witness_entry e
    WHERE e.installation_id=c.installation_id) AS tip,
    CASE WHEN (SELECT MIN(installation_id) FROM m_witness_entry)=c.installation_id
          AND (SELECT MAX(installation_id) FROM m_witness_entry)=c.installation_id
         THEN (SELECT COUNT(*) FROM m_witness_entry)
         ELSE (SELECT COUNT(*) FROM m_witness_entry e WHERE e.installation_id=c.installation_id) END
FROM m_witness_cut c WHERE c.installation_id=? AND
(c.position=0 OR EXISTS(SELECT 1 FROM m_witness_entry e
   WHERE e.installation_id=c.installation_id AND e.position=c.position
     AND e.chain_hash=c.chain_hash))\
""")) {
            sameFile();
            checkWriter();
            read.setString(1, installation);
            try (var row = read.executeQuery()) {
                if (!row.next()
                        || row.getLong(1) > current.position()
                        || row.getLong(1) != row.getLong(3)
                        || row.getLong(1) != row.getLong(4)) throw Failure.unavailable();
                external = new Cut(row.getLong(1), row.getString(2));
            }
        } catch (SQLException | IOException error) {
            throw Failure.unavailable();
        }
        if (!current.equals(external)) reconcile(external, current);
    }

    private void reconcile(Cut external, Cut current) {
        var pending = new ArrayList<Cut>();
        Cut previous = external;
        for (var row :
                access.list(new AccessStore.AccessUnpublished(installation, external.position()))) {
            long position = row.position();
            if (position != previous.position() + 1 || !previous.hash().equals(row.previous_hash()))
                throw Failure.unavailable();
            var next = new Cut(position, row.chain_hash());
            String aad = scope(previous, next, row.kind(), row.event_hash());
            var data = receipts.open(aad, row.proof(), row.proof_hash());
            if (!installation.equals(data.path("installation").textValue()))
                throw Failure.unavailable();
            pending.add(next);
            previous = next;
        }
        if (!current.equals(previous)) throw Failure.unavailable();
        pending.forEach(this::publish);
    }

    private String scope(Cut previous, Cut next, String kind, String event) {
        return Secrets.hash(
                "cut",
                installation,
                previous.hash(),
                next.hash(),
                Long.toString(next.position()),
                kind,
                event);
    }

    Cut record(String event, boolean deny) {
        Cut previous = local();
        long position = Math.incrementExact(previous.position());
        String digest =
                Secrets.hash(
                        previous.hash(),
                        Long.toString(position),
                        event,
                        java.util.UUID.randomUUID().toString());
        var next = new Cut(position, digest);
        String kind = deny ? "restriction" : "change";
        byte[] data = Json.bytes(Map.of("installation", installation));
        byte[] proof = receipts.seal(scope(previous, next, kind, event), data);
        if (access.write(
                                new AccessStore.AccessAppend(
                                        installation,
                                        position,
                                        event,
                                        digest,
                                        previous.hash(),
                                        kind,
                                        proof,
                                        Secrets.hash(data)))
                        != 1
                || access.write(
                                new AccessStore.AccessCheckpoint(
                                        position, installation, previous.position()))
                        != 1) throw Failure.unavailable();
        return next;
    }

    boolean journaling() {
        return journal != null;
    }

    void stage(Cut cut, java.util.List<Map<String, Object>> steps) {
        String previous =
                access.read(new AccessStore.AccessJournalRead(installation, cut.position()))
                        .previous_hash();
        String aad =
                Secrets.hash(
                        "journal",
                        installation,
                        Long.toString(cut.position()),
                        previous,
                        cut.hash());
        byte[] data = Json.bytes(Map.of("steps", steps));
        if (access.write(
                        new AccessStore.AccessJournal(
                                journal.seal(aad, data),
                                Secrets.hash(data),
                                installation,
                                cut.position()))
                != 1) throw Failure.unavailable();
    }

    void publish(Cut cut) {
        try (var statement = store.createStatement()) {
            sameFile();
            checkWriter();
            statement.execute("BEGIN IMMEDIATE");
            try (var append = store.prepareStatement("INSERT INTO m_witness_entry VALUES(?,?,?)");
                    var advance =
                            store.prepareStatement(
                                    """
                                    UPDATE m_witness_cut SET position=?,chain_hash=?
                                    WHERE installation_id=? AND position=?\
                                    """)) {
                append.setString(1, installation);
                append.setLong(2, cut.position());
                append.setString(3, cut.hash());
                advance.setLong(1, cut.position());
                advance.setString(2, cut.hash());
                advance.setString(3, installation);
                advance.setLong(4, cut.position() - 1);
                if (append.executeUpdate() != 1 || advance.executeUpdate() != 1)
                    throw Failure.unavailable();
                if (journal != null) {
                    var row =
                            access.read(
                                    new AccessStore.AccessJournalRead(
                                            installation, cut.position()));
                    try (var write =
                            store.prepareStatement(
                                    "INSERT INTO m_witness_journal VALUES(?,?,?,?,?)")) {
                        write.setString(1, installation);
                        write.setLong(2, cut.position());
                        write.setString(3, row.previous_hash());
                        write.setBytes(4, row.journal());
                        write.setString(5, row.journal_hash());
                        if (write.executeUpdate() != 1) throw Failure.unavailable();
                    }
                }
                statement.execute("COMMIT");
            } catch (RuntimeException | SQLException | Error e) {
                Db03Migrations.rollback(statement, e);
                throw e;
            }
        } catch (SQLException | IOException error) {
            throw Failure.unavailable();
        }
    }

    @Override
    public void close() throws SQLException {
        try (lease) {
            store.close();
        } catch (IOException error) {
            throw new SQLException("Witness writer could not be released", error);
        }
    }
}
