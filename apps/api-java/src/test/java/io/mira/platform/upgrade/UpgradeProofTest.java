package io.mira.platform.upgrade;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import org.junit.jupiter.api.Test;

import java.math.BigInteger;
import java.util.List;
import java.util.Map;

final class UpgradeProofTest {
    private static ObjectNode json(Object value) throws Exception {
        return Json.object(Json.bytes(value));
    }

    @Test
    void upgradeRequiresTheExactPublishedToolVersion() throws Exception {
        var option =
                new UpgradeStore.UpgradeOptionsView(
                        "published",
                        "clerk",
                        1,
                        "original-tool",
                        "stock",
                        "content",
                        "digest",
                        2,
                        "tool",
                        "available",
                        "catalog",
                        "from",
                        1,
                        1,
                        "tool",
                        "to",
                        1,
                        2,
                        "tool",
                        0,
                        0,
                        "new",
                        null,
                        null,
                        null,
                        null,
                        null);
        var description =
                json(
                        Map.of(
                                "access",
                                Map.of("bind", true),
                                "definition",
                                Map.of("digest", "tool")));
        var tool =
                json(
                        Map.of(
                                "name",
                                "available",
                                "definitionDigest",
                                "tool",
                                "toolVersion",
                                1,
                                "routeRevision",
                                1));
        var service =
                json(
                        Map.of(
                                "state",
                                "published",
                                "canBind",
                                true,
                                "digest",
                                "original",
                                "version",
                                1));
        service.putArray("tools").add(tool);
        var proof =
                new UpgradeProof(
                        Map.of("from", description, "to", description),
                        Map.of(
                                "catalog/1",
                                service,
                                "catalog/2",
                                service.deepCopy().put("version", 2)));
        assertEquals(
                "compatible",
                proof.inspect(null, option, null, null, Map.of()).path("difference").asText());
        for (var invalid : List.of("1", 1.5, new BigInteger("18446744073709551617"))) {
            tool.set("toolVersion", json(Map.of("value", invalid)).get("value"));
            assertEquals(
                    "NOT_VISIBLE",
                    assertThrows(
                                    Failure.class,
                                    () -> proof.inspect(null, option, null, null, Map.of()))
                            .code);
        }
    }
}
