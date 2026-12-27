package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;

import java.util.Map;
import java.util.Set;

/** Governance permissions do not grant access to a task or its answer. */
final class Db03Governance {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "log", Set.of("read", "export", "exportReceipt"),
            "quality", Set.of("submit", "list", "review", "retest", "history", "run"),
            "verification", Set.of("start", "progress", "resume", "correct", "batches"),
            "governance", Set.of("scan", "list", "inspect", "assign", "resolve", "export", "search", "trace", "traceExport"),
            "notices", Set.of("list", "open", "route", "consent", "send", "receipt", "settings", "tasks"),
            "recovery", Set.of("status", "policy", "hold", "release", "preview", "cleanup"));
    private final Db03GovernanceQuality quality;
    private final Db03GovernanceRetest retest;
    private final Db03GovernanceLog log;
    private final Db03GovernanceTrace trace;
    private final Db03GovernanceReminders reminders;
    private final Db03GovernanceRecovery recovery;

    Db03Governance(Database db, Db03Access access, Db03Budget budget, Db03Model models, Db03Jobs jobs) {
        if (jobs == null || budget == null || models == null) throw Failure.invalid();
        quality = new Db03GovernanceQuality(db, access, jobs);
        retest = new Db03GovernanceRetest(db, access, jobs, models);
        log = new Db03GovernanceLog(db, access, jobs);
        trace = new Db03GovernanceTrace(db, access, jobs);
        reminders = new Db03GovernanceReminders(db, access);
        recovery = new Db03GovernanceRecovery(db, access);
    }

    void tick() {
        recovery.tick();
    }

    Object handle(Db03Actor actor, String operation, JsonNode input) {
        if (operation.startsWith("notices.") && input.has("channel"))
            return reminders.handle(actor, operation, input);
        if (Set.of("governance.search", "governance.trace", "governance.traceExport", "notices.tasks").contains(operation))
            return trace.handle(actor, operation, input);
        if (operation.equals("quality.run")) return retest.run(actor, input);
        if (operation.equals("quality.history")) return retest.history(actor, input);
        if (operation.startsWith("recovery.")) return recovery.handle(actor, operation, input);
        if (operation.startsWith("quality.") || operation.startsWith("verification."))
            return quality.handle(actor, operation, input);
        Object result = log.handle(actor, operation, input);
        if (operation.equals("governance.scan") || (operation.equals("notices.list") && !input.has("after")))
            reminders.flush(actor);
        return result;
    }
}
