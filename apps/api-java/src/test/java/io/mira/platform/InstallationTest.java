package io.mira.platform;

import static org.junit.jupiter.api.Assertions.*;

import io.mira.platform.knowledge.Products;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.util.Map;

class InstallationTest {
    private static final Path CONTRACT = Path.of("../../platform/v1");
    private static final String TOKEN = "fixture-".repeat(5);
    private static final String CONFIG =
            """
            {"version":1,"timeoutMs":3000,"keyEnv":"TEST_KEY","allowLoopback":false,
             "actors":[{"tenant":"north","team":"sales","actor":"lin","admin":true,
             "read":false,"tokenEnv":"TEST_ADMIN"}],"sources":[]}
            """;
    @TempDir Path folder;

    private Deployment deployment(String key) throws IOException {
        Path config = Files.writeString(folder.resolve("profile.json"), CONFIG);
        return new Deployment(config, Map.of("TEST_ADMIN", TOKEN, "TEST_KEY", key));
    }

    @Test
    void currentRightsSupersedeCachedOnes() throws Exception {
        Deployment deployment = deployment("a".repeat(64));
        String auth = "Bearer " + TOKEN;
        var session = deployment.authenticate(auth);
        assertTrue(session.actor().admin());
        assertFalse(session.actor().read());
        Path config = folder.resolve("profile.json");
        Files.writeString(config, CONFIG.replace("\"admin\":true", "\"admin\":false"));
        assertFalse(deployment.authenticate(auth).actor().admin());
        Files.writeString(config, "{");
        assertEquals(503, assertThrows(Failure.class, () -> deployment.authenticate(auth)).status);
        Files.writeString(config, CONFIG.replace("TEST_ADMIN", "TEST_KEY"));
        assertEquals(503, assertThrows(Failure.class, () -> deployment.authenticate(auth)).status);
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
    void writerSchemaAndInstallKeyStayPinned() throws Exception {
        Path file = folder.resolve("mira data.sqlite");
        Deployment deployment = deployment("a".repeat(64));
        try (var providers = new Products()) {
            try (var first = Database.open(CONTRACT, file, deployment, providers)) {
                assertThrows(
                        FileAlreadyExistsException.class,
                        () -> Database.open(CONTRACT, file, deployment, providers));
                assertNotNull(first.transaction(() -> first.one("installation")));
            }
            Deployment other = deployment("b".repeat(64));
            assertThrows(Failure.class, () -> Database.open(CONTRACT, file, other, providers));
            try (var second = Database.open(CONTRACT, file, deployment, providers)) {
                assertNotNull(second.transaction(() -> second.one("installation")));
            }
            try (var conn =
                            DriverManager.getConnection(
                                    "jdbc:sqlite:" + file.toUri().toASCIIString());
                    var sql = conn.createStatement()) {
                sql.execute("DROP TRIGGER guard_installation_delete");
            }
            assertThrows(
                    IOException.class, () -> Database.open(CONTRACT, file, deployment, providers));
            assertFalse(Files.exists(file.resolveSibling("mira data.sqlite.writer")));
        }
    }

    @Test
    void invalidTargetRemainsUntouched() throws Exception {
        Path file = folder.resolve("existing.sqlite");
        try (var conn = DriverManager.getConnection("jdbc:sqlite:" + file);
                var sql = conn.createStatement()) {
            sql.execute("CREATE TABLE existing(v TEXT)");
            sql.execute("INSERT INTO existing VALUES('keep')");
        }
        byte[] original = Files.readAllBytes(file);
        try (var providers = new Products()) {
            assertThrows(
                    IOException.class,
                    () -> Database.open(CONTRACT, file, deployment("a".repeat(64)), providers));
        }
        assertArrayEquals(original, Files.readAllBytes(file));
    }
}
