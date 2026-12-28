package io.mira.platform;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.mira.platform.protocol.Failure;

import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

class Db03EventsTest {
    @Test
    void lastEventIdAndSnapshotAdvanceTheSameCursor() throws Exception {
        assertEquals(11, Db03Events.cursor("after_seq=4", "11"));
        assertEquals(4, Db03Events.cursor("after_seq=4", null));
        assertEquals(0, Db03Events.cursor(null, null));
        assertThrows(Failure.class, () -> Db03Events.cursor("after_seq=3&after_seq=4", null));
        assertThrows(Failure.class, () -> Db03Events.cursor(null, "-1"));
        assertThrows(Failure.class, () -> Db03Events.cursor(null, "9007199254740992"));
        var out = new ByteArrayOutputStream();
        var page = DomainInput.object().put("lastSeq", 19).put("reset", true);
        page.putObject("snapshot").put("state", "paused");
        page.putArray("items");
        assertThrows(Failure.class, () -> Db03Events.emit(out, page.deepCopy().put("lastSeq", 19.5), 11));
        assertThrows(Failure.class, () -> Db03Events.emit(out, page.deepCopy().put("lastSeq", 9_007_199_254_740_992L), 11));
        assertEquals(0, out.size());
        assertEquals(19, Db03Events.emit(out, page, 11));
        assertEquals("id: 19\nevent: reset\ndata: {\"state\":\"paused\"}\n\n",
                out.toString(StandardCharsets.UTF_8));
        out.reset();
        page.remove("reset");
        page.putArray("items").addObject().put("seq", 20).put("type", "job.done");
        assertEquals(20, Db03Events.emit(out, page, 19));
        assertEquals("id: 20\nevent: job.done\ndata: {\"seq\":20,\"type\":\"job.done\"}\n\n",
                out.toString(StandardCharsets.UTF_8));
        page.putArray("items").addObject().put("seq", 21).put("type", "bad\nevent");
        assertThrows(Failure.class, () -> Db03Events.emit(out, page, 20));
    }
}
