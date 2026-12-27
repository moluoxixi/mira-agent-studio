package io.mira.platform.assets;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;

import org.junit.jupiter.api.Test;

import java.util.List;

final class SkillPackageTest {
    private static final ObjectNode NONE =
            JsonNodeFactory.instance
                    .objectNode()
                    .put("schemaVersion", 1)
                    .put("vocabularyRevision", 1)
                    .put("confirmed", true)
                    .set("items", JsonNodeFactory.instance.arrayNode());
    private static final String MAIN = "---\r\nname: demo\r\ndescription: '整理'\r\n---\r\n正文\r\n";

    private static ObjectNode file(String name, String value) {
        return JsonNodeFactory.instance.objectNode().put("name", name).put("text", value);
    }

    @Test
    void mergePreservesUnmentionedFilesAndOriginalTextAndOnlyProjectsDirectReferences() {
        var draft =
                SkillPackage.merge(
                        null,
                        MAIN,
                        NONE,
                        List.of(
                                file("references/数据.csv", "sample"),
                                        file("assets/note.tmp", "private"),
                                file("scripts/show.py", "nothing"),
                                        file("assets/deep/x.md", "other")),
                        List.of());
        var next =
                SkillPackage.merge(
                        draft,
                        MAIN,
                        NONE,
                        List.of(file("assets/note.tmp", "changed")),
                        List.of("assets/deep/x.md"));
        assertEquals(MAIN, next.path("manifest").textValue());
        assertEquals(4, draft.path("files").size());
        assertEquals(3, next.path("files").size());
        assertEquals("demo", SkillPackage.publish(next).slug());
        assertEquals("正文\n\nreferences/数据.csv\nsample", SkillPackage.publish(next).context());
        assertThrows(
                Failure.class,
                () -> SkillPackage.merge(next, MAIN, NONE, List.of(), List.of("absent")));
        assertThrows(
                Failure.class,
                () ->
                        SkillPackage.merge(
                                next,
                                MAIN,
                                NONE,
                                List.of(file("assets/note.tmp", "")),
                                List.of("assets/note.tmp")));
    }

    @Test
    void invalidNamesLimitsAndDuplicatesNeverPartiallyChangeDraft() {
        var draft = SkillPackage.merge(null, MAIN, NONE, List.of(file("a/é", "ok")), List.of());
        for (String path : List.of("../x", "./x", "a/", "a", "/x", "a/SKILL.MD", "a/é/x", "A/e\u0301",
                "a//b", "b/node_modules/y", "x\\z", "c:", "a/ b", "a/.private", "z".repeat(201))) {
            assertThrows(
                    Failure.class,
                    () -> SkillPackage.merge(draft, MAIN, NONE, List.of(file(path, "")), List.of()),
                    path);
        }
        assertThrows(
                Failure.class,
                () ->
                        SkillPackage.merge(
                                draft,
                                MAIN,
                                NONE,
                                List.of(file("x", "界".repeat(90_000))),
                                List.of()));
        assertThrows(
                Failure.class,
                () ->
                        SkillPackage.merge(
                                draft,
                                MAIN,
                                NONE,
                                List.of(
                                        file("x", "x".repeat(200_000)),
                                        file("y", "y".repeat(200_000))),
                                List.of()));
        assertThrows(
                Failure.class,
                () ->
                        SkillPackage.merge(
                                draft,
                                MAIN,
                                NONE,
                                List.of(file("x", "t"), file("x", "t")),
                                List.of()));
        assertEquals(1, draft.path("files").size());
        var data = file("img/logo.png", "").put("encoding", "base64").put("data", "bad");
        data.remove("text");
        assertThrows(
                Failure.class,
                () -> SkillPackage.merge(draft, MAIN, NONE, List.of(data), List.of()));
        assertEquals(1, SkillPackage.bytes(data.put("data", "YQ==")).length);
    }

    @Test
    void draftsPermitRepairButPublishingRequiresAValidUnambiguousManifest() {
        for (String raw : List.of("broken", MAIN.replace("demo", "_"), MAIN.replace("整理", " "),
                MAIN.replace("demo", "demo\nname: other"), MAIN.replace("demo", "&dup demo\nx: *dup"),
                MAIN.replace("正文", ""), MAIN.replace("正文", "x".repeat(8001)))) {
            var draft = SkillPackage.merge(null, raw, NONE, List.of(), List.of());
            assertThrows(Failure.class, () -> SkillPackage.publish(draft));
        }
        var draft =
                SkillPackage.merge(
                        null,
                        MAIN,
                        NONE,
                        List.of(file("assets/a.md", "a".repeat(12001))),
                        List.of());
        assertThrows(Failure.class, () -> SkillPackage.publish(draft));
        assertTrue(
                SkillPackage.publish(SkillPackage.merge(null, MAIN, NONE, List.of(), List.of()))
                        .context()
                        .contains("正文"));
    }
}
