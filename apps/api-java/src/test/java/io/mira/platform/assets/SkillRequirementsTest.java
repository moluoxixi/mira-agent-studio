package io.mira.platform.assets;

import static io.mira.platform.assets.SkillRequirements.Conversion;
import static io.mira.platform.assets.SkillRequirements.Evidence;
import static io.mira.platform.assets.SkillRequirements.Output;
import static io.mira.platform.assets.SkillRequirements.Source;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

class SkillRequirementsTest {
    private static final String DECLARATION =
            """
{"schemaVersion":1,"vocabularyRevision":1,"confirmed":true,"items":[
  {"id":"stock","version":1,"action":"stock.read","effect":"read","object":"库存","grain":"门店商品",
   "scope":"current","freshnessSeconds":600,"count":1,"required":true,"allowManual":false,
   "inputs":[{"name":"store","source":"user"},{"name":"sku","source":"context"}],
   "outputs":[{"name":"available","unit":"件","meaning":"可用量"}],"forbidden":["stock.submit"]}
]}
""";

    private static Map<String, Evidence> supply(
            String space, String unit, String meaning, long age, Conversion... proof) {
        return Map.of(
                "stock",
                new Evidence(
                        new Source(space, "branches"),
                        "stock.read",
                        "read",
                        false,
                        space,
                        1,
                        "库存",
                        "门店商品",
                        age,
                        10,
                        List.of("store", "sku"),
                        List.of(new Output("available", unit, meaning)),
                        "apple",
                        List.of(proof)));
    }

    @Test
    void evidenceIsScopedToTheDeclaredMeaningProductAgeAndInstallation() throws Exception {
        var tree = Json.object(DECLARATION.getBytes(StandardCharsets.UTF_8));
        var generic = SkillRequirements.read(tree);
        var pieces = supply("sales", "件", "可用量", 600);
        assertEquals(List.of(), generic.match("sales", pieces));
        assertEquals("scope", generic.match("store", pieces).getFirst().code());
        assertEquals(
                "meaning",
                generic.match("sales", supply("sales", "件", "财务余额", 1)).getFirst().code());
        assertEquals(
                "freshness",
                generic.match("sales", supply("sales", "件", "可用量", 601)).getFirst().code());
        assertEquals(
                "unit", generic.match("store", supply("store", "箱", "可用量", 1)).getFirst().code());
        var bad = new Conversion("available", "pear", "箱", "件", "approve", 1, 12, 1);
        assertEquals(
                "unit",
                generic.match("store", supply("store", "箱", "可用量", 1, bad)).getFirst().code());
        var proof = new Conversion("available", "apple", "箱", "件", "approve", 1, 12, 1);
        var boxes = supply("store", "箱", "可用量", 1, proof);
        assertEquals(List.of(), generic.match("store", boxes));
        var pin = tree.withObject("/items/0");
        pin.put("version", 2)
                .putObject("requiredSource")
                .put("installation", "sales")
                .put("serviceId", "branches");
        var narrow = SkillRequirements.read(tree);
        assertEquals("source", narrow.match("store", boxes).getFirst().code());
        assertEquals(List.of(), narrow.match("sales", pieces));
        assertEquals(List.of(), generic.match("store", boxes));
        pin.put("effect", "write");
        assertThrows(Failure.class, () -> SkillRequirements.read(tree));
    }
}
