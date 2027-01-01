package io.mira.platform.governance;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.access.Access;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.Database;
import io.mira.platform.jobs.Jobs;
import io.mira.platform.model.ModelService;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;

import java.util.Map;
import java.util.Set;

/** Governance permissions do not grant access to a task or its answer. */
public final class Governance {
    public static final Map<String, Set<String>> ROUTES =
            Map.of(
                    "log", Set.of("read", "export", "exportReceipt"),
                    "quality", Set.of("submit", "list", "review", "retest", "history", "run"),
                    "verification", Set.of("start", "progress", "resume", "correct", "batches"),
                    "governance",
                            Set.of(
                                    "scan",
                                    "list",
                                    "inspect",
                                    "assign",
                                    "resolve",
                                    "export",
                                    "search",
                                    "trace",
                                    "traceExport"),
                    "notices",
                            Set.of(
                                    "list",
                                    "open",
                                    "route",
                                    "consent",
                                    "send",
                                    "receipt",
                                    "settings",
                                    "tasks"),
                    "recovery",
                            Set.of("status", "policy", "hold", "release", "preview", "cleanup"));
    private final GovernanceQuality quality;
    private final GovernanceRetest retest;
    private final GovernanceLog log;
    private final GovernanceTrace trace;
    private final GovernanceReminders reminders;
    private final GovernanceRecovery recovery;

    public Governance(
            Database db,
            Access access,
            Budget budget,
            ModelService models,
            Jobs jobs,
            TraceSources audit,
            RecoverySources inputs) {
        if (jobs == null || budget == null || models == null) throw Failure.invalid();
        quality = new GovernanceQuality(db, access, jobs);
        retest = new GovernanceRetest(db, access, jobs, models);
        log = new GovernanceLog(db, access, jobs, audit);
        trace = new GovernanceTrace(db, access, jobs, audit);
        reminders = new GovernanceReminders(db, access);
        recovery = new GovernanceRecovery(db, access, inputs);
    }

    public void tick() {
        recovery.tick();
    }

    public Object handle(Actor actor, String operation, JsonNode input) {
        if (operation.startsWith("notices.") && input.has("channel"))
            return reminders.handle(actor, operation, input);
        if (Set.of("governance.search", "governance.trace", "governance.traceExport", "notices.tasks").contains(operation))
            return trace.handle(actor, operation, input);
        if ("quality.run".equals(operation)) return retest.run(actor, input);
        if ("quality.history".equals(operation)) return retest.history(actor, input);
        if (operation.startsWith("recovery.")) return recovery.handle(actor, operation, input);
        if (operation.startsWith("quality.") || operation.startsWith("verification."))
            return quality.handle(actor, operation, input);
        Object result = log.handle(actor, operation, input);
        if ("governance.scan".equals(operation) || ("notices.list".equals(operation) && !input.has("after")))
            reminders.flush(actor);
        return result;
    }
}
