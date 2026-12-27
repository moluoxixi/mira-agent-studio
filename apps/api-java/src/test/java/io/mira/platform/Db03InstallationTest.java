package io.mira.platform;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

class Db03InstallationTest {
    static final Path CONTRACT = Path.of("../../platform/v1");
    @TempDir Path folder;

    public static void main(String[] args) throws Exception {
        var config = Db03Config.load(Path.of(args[0]), Map.of("DB_KEY", "a".repeat(64)));
        try (var db = Database.open(CONTRACT, Path.of(args[1]), config)) {
            db.requireRecovery();
            System.out.println("READY");
            System.in.read();
        }
    }

    @Test
    @Timeout(30)
    void hardStopReleasesBothWritersWithoutTakingOverALiveInstallation() throws Exception {
        Path configFile = Files.writeString(folder.resolve("config.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"local","keyEnv":"DB_KEY",
                "capabilities":["access"],"tenants":[{"tenant":"north","members":[]}],"rehearsal":true}
                """);
        Path file = folder.resolve("control.db");
        var config = Db03Config.load(configFile, Map.of("DB_KEY", "a".repeat(64)));
        String classpath = System.getProperty("surefire.test.class.path", System.getProperty("java.class.path"));
        var process = new ProcessBuilder(Path.of(System.getProperty("java.home"), "bin", "java").toString(),
                "-XX:ActiveProcessorCount=1", "-XX:TieredStopAtLevel=1", "-cp", classpath,
                Db03InstallationTest.class.getName(), configFile.toString(), file.toString())
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
        try {
            assertEquals("READY", process.inputReader().readLine());
            assertThrows(IOException.class, () -> Database.open(CONTRACT, file, config));
        } finally {
            process.destroyForcibly().waitFor();
        }
        try (var db = Database.open(CONTRACT, file, config)) {
            db.requireRecovery();
            assertEquals(2, db.one("installation").number("writer_epoch"));
        }
    }

    @Test
    void minimalInstallationReopensWithOnlyOneWriter() throws Exception {
        Path file = folder.resolve("control.db");
        var config = Db03Config.load(Files.writeString(folder.resolve("config.json"),
                """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"local",
                "keyEnv":"DB_KEY","capabilities":[],"tenants":[]}
                """), Map.of("DB_KEY", "a".repeat(64)));
        for (int pass = 0; pass < 2; pass++) {
            try (var db = Database.open(CONTRACT, file, config)) {
                assertEquals("local", db.transaction(() -> db.one("installation").text("installation_id")));
                assertThrows(IOException.class, () -> Database.open(CONTRACT, file, config));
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
                assertEquals(false, TransactionSynchronizationManager.isActualTransactionActive());
                assertEquals(false, TransactionSynchronizationManager.isSynchronizationActive());
            }
        }
    }
}
