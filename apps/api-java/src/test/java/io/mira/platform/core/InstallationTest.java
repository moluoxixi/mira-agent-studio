package io.mira.platform.core;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.mira.platform.access.AccessJournal;
import io.mira.platform.protocol.Failure;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.Map;

public class InstallationTest {
    public static final Path CONTRACT = Path.of("../../spec/control");
    @TempDir Path folder;

    public static void main(String[] args) throws Exception {
        var config = ControlConfig.load(Path.of(args[0]), Map.of("DB_KEY", "a".repeat(64)));
        try (var db = Database.open(AccessJournal::new, CONTRACT, Path.of(args[1]), config)) {
            db.requireRecovery();
            System.out.println("READY");
            System.in.read();
        }
    }

    @Test
    void materialIsBoundToExactRecipientAndCitation() {
        Secrets secrets = new Secrets("a".repeat(64));
        String context = "north\nsales\nlin\noriginal";
        byte[] raw = "{\"text\":\"受限资料\"}".getBytes(StandardCharsets.UTF_8);
        byte[] sealed = secrets.seal(context, raw);
        String digest = Secrets.hash(raw);
        assertEquals("受限资料", secrets.open(context, sealed, digest).path("text").textValue());
        assertThrows(Failure.class, () -> secrets.open(context + "2", sealed, digest));
        assertThrows(Failure.class, () -> secrets.open(context, sealed, "0".repeat(64)));
        sealed[sealed.length - 1] ^= 1;
        assertThrows(Failure.class, () -> secrets.open(context, sealed, digest));
    }

    @Test
    @Timeout(30)
    void hardStopReleasesBothWritersWithoutTakingOverALiveInstallation() throws Exception {
        Path configFile = Files.writeString(folder.resolve("config.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"local","keyEnv":"DB_KEY",
                "capabilities":["access"],"tenants":[{"tenant":"north","members":[]}],"rehearsal":true}
                """);
        Path file = folder.resolve("control.db");
        var config = ControlConfig.load(configFile, Map.of("DB_KEY", "a".repeat(64)));
        String classpath = System.getProperty("surefire.test.class.path", System.getProperty("java.class.path"));
        var process = new ProcessBuilder(Path.of(System.getProperty("java.home"), "bin", "java").toString(),
                "-XX:ActiveProcessorCount=1", "-XX:TieredStopAtLevel=1", "-cp", classpath,
                InstallationTest.class.getName(), configFile.toString(), file.toString())
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
        try {
            assertEquals("READY", process.inputReader().readLine());
            assertThrows(
                    IOException.class,
                    () -> Database.open(AccessJournal::new, CONTRACT, file, config));
        } finally {
            process.destroyForcibly().waitFor();
        }
        try (var db = Database.open(AccessJournal::new, CONTRACT, file, config)) {
            db.requireRecovery();
            assertEquals(2, new CoreStore(db).read(new CoreStore.Installation()).writer_epoch());
        }
    }

    @Test
    void installationRejectsRootPathsBeforeCreatingFiles() throws Exception {
        var profile = Files.writeString(folder.resolve("config.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"local",
                "keyEnv":"DB_KEY","capabilities":["access"],"tenants":[]}
                """);
        var root = folder.getRoot();
        var config = ControlConfig.load(profile, Map.of(
                "DB_KEY", "a".repeat(64), "MIRA_DB03_WITNESS_DB", root.toString()));
        assertThrows(
                IOException.class, () -> Database.open(AccessJournal::new, CONTRACT, root, config));
        var file = folder.resolve("control.db");
        assertThrows(
                IOException.class, () -> Database.open(AccessJournal::new, CONTRACT, file, config));
        assertEquals(false, Files.exists(file));
        assertEquals(false, Files.exists(folder.resolve("control.db.writer")));
    }

    @Test
    void migrationFailureSurvivesAnAutomaticSqliteRollback() throws Exception {
        var migrations = new Migrations(Map.of(), Map.of("test", """
                CREATE TABLE sample(id INTEGER PRIMARY KEY)
                -- statement
                INSERT OR ROLLBACK INTO sample VALUES(1), (1)
                """));
        try (var db = DriverManager.getConnection("jdbc:sqlite::memory:")) {
            var cause = assertThrows(SQLException.class, () -> migrations.install(null, db, null, true));
            assertEquals(org.sqlite.SQLiteErrorCode.SQLITE_CONSTRAINT.code, cause.getErrorCode());
            assertEquals(1, cause.getSuppressed().length);
        }
    }

    @Test
    void interruptedWitnessInitializationReleasesBothWriters() throws Exception {
        Path profile = Files.writeString(folder.resolve("config.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"local","keyEnv":"DB_KEY",
                "capabilities":["access"],"tenants":[],"rehearsal":true}
                """);
        var env = new java.util.HashMap<String, String>() {
            @Override
            public String get(Object key) {
                if ("MIRA_DB03_GUARD_KEY".equals(key)) throw new AssertionError("abort");
                return super.get(key);
            }
        };
        env.put("DB_KEY", "a".repeat(64));
        var config = ControlConfig.load(profile, env);
        assertThrows(
                AssertionError.class,
                () ->
                        Database.open(
                                AccessJournal::new,
                                CONTRACT,
                                folder.resolve("control.db"),
                                config));
        assertEquals(false, Files.exists(folder.resolve("control.db.writer")));
        assertEquals(false, Files.exists(folder.resolve("control.db.witness.writer")));
    }

    @Test
    void minimalInstallationReopensWithOnlyOneWriter() throws Exception {
        Path file = folder.resolve("control.db");
        var config = ControlConfig.load(Files.writeString(folder.resolve("config.json"),
                """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"local",
                "keyEnv":"DB_KEY","capabilities":[],"tenants":[]}
                """), Map.of("DB_KEY", "a".repeat(64)));
        for (int pass = 0; pass < 2; pass++) {
            try (var db = Database.open(AccessJournal::new, CONTRACT, file, config)) {
                assertEquals(
                        "local",
                        db.transaction(
                                () ->
                                        new CoreStore(db)
                                                .read(new CoreStore.Installation())
                                                .installation_id()));
                assertThrows(
                        IOException.class,
                        () -> Database.open(AccessJournal::new, CONTRACT, file, config));
                var effects = new java.util.ArrayList<Integer>();
                assertThrows(Failure.class, () -> db.afterRollback(() -> effects.add(0)));
                db.transaction(() -> {
                    assertEquals(true, TransactionSynchronizationManager.isActualTransactionActive());
                    db.afterRollback(() -> effects.add(1));
                    return null;
                });
                assertThrows(Failure.class, () -> db.transaction(() -> {
                    db.afterRollback(() -> effects.add(2));
                    db.afterRollback(() -> effects.add(3));
                    throw Failure.forbidden();
                }));
                assertEquals(java.util.List.of(3, 2), effects);
                var failure = assertThrows(AssertionError.class, () -> db.transaction(() -> {
                    db.afterRollback(() -> effects.add(4));
                    db.afterRollback(() -> { throw Failure.unavailable(); });
                    db.afterRollback(() -> { throw new AssertionError("cleanup"); });
                    throw new AssertionError("abort");
                }));
                assertEquals("abort", failure.getMessage());
                assertEquals(java.util.List.of(3, 2, 4), effects);
                assertEquals(2, failure.getSuppressed().length);
                assertEquals("cleanup", failure.getSuppressed()[0].getMessage());
                assertEquals(false, TransactionSynchronizationManager.isActualTransactionActive());
                assertEquals(false, TransactionSynchronizationManager.isSynchronizationActive());
            }
        }
    }

    @Test
    void mismatchedKeySchemaAndUnrelatedDatabaseRemainUntouched() throws Exception {
        Path file = folder.resolve("mira data.sqlite");
        Path profile =
                Files.writeString(
                        folder.resolve("config.json"),
                        """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"local",
                "keyEnv":"DB_KEY","capabilities":[],"tenants":[]}
                """);
        var config = ControlConfig.load(profile, Map.of("DB_KEY", "a".repeat(64)));
        var other = ControlConfig.load(profile, Map.of("DB_KEY", "b".repeat(64)));
        try (var db = Database.open(AccessJournal::new, CONTRACT, file, config)) {
            assertEquals(3, new CoreStore(db).read(new CoreStore.Installation()).format_no());
        }
        byte[] original = Files.readAllBytes(file);
        assertThrows(Failure.class, () -> Database.open(AccessJournal::new, CONTRACT, file, other));
        assertArrayEquals(original, Files.readAllBytes(file));
        for (Path target : new Path[] {file, folder.resolve("existing.sqlite")}) {
            try (var conn =
                            DriverManager.getConnection(
                                    "jdbc:sqlite:" + target.toUri().toASCIIString());
                    var sql = conn.createStatement()) {
                sql.execute("CREATE TABLE existing(v TEXT)");
                sql.execute("INSERT INTO existing VALUES('keep')");
            }
            byte[] before = Files.readAllBytes(target);
            if (target.equals(file))
                assertThrows(
                        IOException.class,
                        () -> Database.open(AccessJournal::new, CONTRACT, target, config));
            else
                assertThrows(
                        Failure.class,
                        () -> Database.open(AccessJournal::new, CONTRACT, target, config));
            assertArrayEquals(before, Files.readAllBytes(target));
            assertEquals(
                    false, Files.exists(target.resolveSibling(target.getFileName() + ".writer")));
        }
    }
}
