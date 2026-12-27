package io.mira.platform.staff;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.time.Instant;
import org.junit.jupiter.api.Test;

class Db03StaffScheduleTest {
    private static long at(String iso) { return Instant.parse(iso).toEpochMilli(); }

    @Test
    void anOutageRetainsAllEarlierEligibleWeekdaysButNeverTheSlotBeingHandled() {
        var weekdays = new Db03StaffSchedule("weekdays", "08:30", 0);
        long friday = at("2026-12-25T00:30:00Z"), monday = at("2026-12-28T00:30:00Z");
        assertEquals(java.util.List.of(friday, monday),
                weekdays.earlier(friday, at("2026-12-29T00:30:00Z")));
        assertEquals(java.util.List.of(), weekdays.earlier(monday, monday));
    }

    @Test
    void slotsAreBeijingTimeAndAnExactlyDueSlotIsNeverCountedTwice() {
        var weekdays = new Db03StaffSchedule("weekdays", "08:30", 0);
        long friday = at("2026-12-25T00:30:00Z"), monday = at("2026-12-28T00:30:00Z");
        assertEquals(friday, weekdays.latest(monday - 1));
        assertEquals(monday, weekdays.latest(monday));
        assertEquals(monday, weekdays.next(friday));
        assertEquals(monday, weekdays.next(monday - 1));
        assertEquals(at("2026-12-29T00:30:00Z"), weekdays.next(monday));
        assertEquals(monday, new Db03StaffSchedule("weekly", "08:30", 1).next(friday));
        assertEquals(at("2026-12-25T16:10:00Z"), new Db03StaffSchedule("daily", "00:10", 0).next(friday));
        assertThrows(IllegalArgumentException.class, () -> new Db03StaffSchedule("daily", "24:01", 0));
        assertThrows(IllegalArgumentException.class, () -> new Db03StaffSchedule("weekly", "18:00", 0));
    }
}
