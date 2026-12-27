package io.mira.platform.staff;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;

/** Periodic rules are wall-clock schedules in Beijing, persisted as UTC instants. */
public record Db03StaffSchedule(String kind, String time, int weekday) {
    private static final ZoneId BEIJING = ZoneId.of("Asia/Shanghai");

    public Db03StaffSchedule {
        if (!time.matches("([01][0-9]|2[0-3]):[0-5][0-9]")) throw new IllegalArgumentException();
        if ("weekly".equals(kind)) {
            if (weekday < 1 || weekday > 7) throw new IllegalArgumentException();
        } else if (weekday != 0 || !("daily".equals(kind) || "weekdays".equals(kind)))
            throw new IllegalArgumentException();
    }

    public long next(long after) { return slot(after, 1); }

    public long latest(long through) { return slot(through, -1); }

    public java.util.List<Long> earlier(long first, long last) {
        var missed = new java.util.ArrayList<Long>();
        for (long due = first; due < last; due = next(due)) missed.add(due);
        return missed;
    }

    private long slot(long instant, int direction) {
        LocalDate date = Instant.ofEpochMilli(instant).atZone(BEIJING).toLocalDate();
        LocalTime hour = LocalTime.parse(time);
        for (int i = 0; i <= 7; i++, date = date.plusDays(direction)) {
            int day = date.getDayOfWeek().getValue();
            if ("weekdays".equals(kind) && day > 5 || "weekly".equals(kind) && day != weekday) continue;
            long candidate = date.atTime(hour).atZone(BEIJING).toInstant().toEpochMilli();
            if (direction > 0 ? candidate > instant : candidate <= instant) return candidate;
        }
        throw new IllegalStateException("No matching day in a week");
    }
}
