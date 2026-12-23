package io.mira.platform;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

class DirectorySnapshotTest {
    private static final String SNAPSHOT =
            """
            {"version":1,"tenant":"north","linkId":"hr","scope":"staff","sequence":3,
            "cursor":"v3","capturedAt":5000,"intervalSeconds":1,"maxAgeSeconds":3,"complete":true,
            "departments":[{"id":"hq","name":"总部"}],
            "people":[{"id":"hq","name":"林","actor":"lin","active":true,"departmentId":"hq"}]}
            """;

    @TempDir Path root;

    @Test
    void snapshotAgeIsMeasuredFromCaptureAndExcludesUpperBound() throws IOException {
        Files.writeString(root.resolve("north.json"), SNAPSHOT);
        assertThrows(Failure.class, () -> DirectorySnapshot.read(root, "north", 4999));
        var value = DirectorySnapshot.read(root, "north", 7999);
        assertEquals(2, value.entries().size());
        assertNotEquals(value.entries().getFirst().key(), value.entries().getLast().key());
        assertEquals(value.entries().getFirst().key(), value.edges().getFirst().getLast());
        assertThrows(Failure.class, () -> DirectorySnapshot.read(root, "north", 8000));
    }

    @Test
    void aPartialFileCannotPretendToBeComplete() throws IOException {
        Path path = root.resolve("north.json");
        for (String invalid :
                new String[] {
                    SNAPSHOT.replace("\"complete\":true", "\"complete\":false,\"complete\":true"),
                    SNAPSHOT.replace("\"sequence\":3", "\"sequence\":9007199254740992"),
                    SNAPSHOT.replace("\"departmentId\":\"hq\"", "\"departmentId\":\"other\""),
                    SNAPSHOT.replace("\"name\":\"林\"", "\"name\":\"\u00a0\ufeff\""),
                    SNAPSHOT.replace("\"actor\":\"lin\"", "\"actor\":null"),
                    SNAPSHOT + " ".repeat(65536)
                }) {
            Files.writeString(path, invalid);
            Failure reason =
                    assertThrows(Failure.class, () -> DirectorySnapshot.read(root, "north", 5500));
            assertEquals("DIRECTORY_CONFLICT", reason.code);
        }
    }

    @Test
    void deepAcyclicTreeAndLateCycleAreValidatedWithoutRecursion() throws IOException {
        var source = Json.object(SNAPSHOT.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        var departments = source.putArray("departments");
        for (int n = 0; n < 900; n++) {
            departments
                    .addObject()
                    .put("id", "d" + n)
                    .put("name", "门店")
                    .put("parentId", n == 899 ? "hq" : "d" + (n + 1));
        }
        var hq = departments.addObject().put("id", "hq").put("name", "总部");
        Path path = root.resolve("north.json");
        Files.write(path, Json.bytes(source));
        assertEquals(901, DirectorySnapshot.read(root, "north", 5500).edges().size());
        hq.put("parentId", "d0");
        Files.write(path, Json.bytes(source));
        assertThrows(Failure.class, () -> DirectorySnapshot.read(root, "north", 5500));
    }
}
