package io.mira.platform.model;

import io.mira.platform.Failure;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

final class ModelTargetTest {
    @Test
    void rehearsalAndRealTargetsAreDisjointAndAlwaysExplicit() {
        assertEquals("http://127.0.0.1:9000", ModelTarget.endpoint("http://127.0.0.1:9000", true));
        assertEquals("https://api.example.invalid", ModelTarget.endpoint("https://api.example.invalid", false));
        for (String bad : List.of("http://localhost", "file:///test", "http://127.0.0.1.e.invalid",
                "http://test@127.0.0.1", "http://127.0.0.1?q=1", "http://127.0.0.1/../data", "http://127.0.0.1#x"))
            assertThrows(Failure.class, () -> ModelTarget.endpoint(bad, true));
        assertThrows(Failure.class, () -> ModelTarget.endpoint("http://127.0.0.1:8080", false));
        assertThrows(Failure.class, () -> ModelTarget.endpoint("https://api.example.invalid", true));
    }
}
