package io.mira.platform;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;

import java.util.Objects;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;

/** A new attempt is reserved before a decision. Confirming can only enqueue that attempt. */
final class Db03PurchaseSteps {
    static final String TOOL = "purchase_fulfillment";
    static final String RECORDED = "办理结果已记录，请核对原业务单。";
    private final Database db;
    private final Db03JobEvents events;

    Db03PurchaseSteps(Database db, Db03JobEvents events) {
        this.db = db;
        this.events = events;
    }

    static boolean purchase(Row row) {
        return TOOL.equals(row.text("tool"));
    }

    Row current(Row row) {
        return purchase(row) ? db.one("job.purchase", row.text("tenant_id"), row.text("job_id")) : null;
    }

    Row dispatch(Row row) {
        var step = current(row);
        if (step == null || db.one("job.stepInfo", row.text("tenant_id"), row.text("job_id"), "report") != null)
            return null;
        return step;
    }

    void project(Row row, ObjectNode result) {
        var step = purchase(row) ? current(row) : db.one("job.stepInfo", row.text("tenant_id"), row.text("job_id"), "tool");
        if (step == null) return;
        if (purchase(row)) result.put("purchaseStep", step.text("step_id"));
        if (step.text("call_id") != null) result.put("callId", step.text("call_id"));
        if (step.text("operation_id") != null) result.put("operationId", step.text("operation_id"));
    }

    private void waitFor(Row row, String step, boolean retry) {
        String t = row.text("tenant_id"), job = row.text("job_id"), prior = row.text("attempt_id");
        var previous = found(db.one("job.execution", t, job, prior));
        if (!retry) changed(db.update("job.attemptState", "succeeded", 0, t, job, prior));
        String next = Database.id();
        changed(db.update("job.attempt", t, job, next, previous.number("attempt_no") + 1, next, "waiting"));
        // A new confirmation has its own immutable wait. The business step retains its call and operation.
        String wait = retry ? next : step;
        changed(db.update("job.step", t, job, wait, retry ? "reconfirm" : TOOL, "waiting"));
        changed(db.update("job.wait", t, job, wait, System.currentTimeMillis(), "waiting"));
        events.transition(row, next, "waiting", false);
    }

    void planComplete(Row row) {
        waitFor(row, "purchase", false);
    }

    String retry(Row row, Row step) {
        if (!"not_delivered".equals(step.text("state")) || step.text("operation_id") == null) throw conflict();
        String call = step.text("call_id");
        changed(db.update("job.changeStep", call, step.text("operation_id"), "renew", row.text("tenant_id"),
                row.text("job_id"), step.text("step_id"), step.number("revision"), call));
        waitFor(row, step.text("step_id"), true);
        return call;
    }

    // Keep the run live while the node saves and releases. A late receipt only closes the original wait.
    void result(Row row, String call, String status, String operation, Runnable enqueue) {
        String t = row.text("tenant_id"), job = row.text("job_id"), attempt = row.text("attempt_id");
        Row step = found(current(row));
        String prior = step.text("state"), previous = step.text("operation_id"), state = row.text("state");
        if (step.text("call_id") != null && !step.text("call_id").equals(call)) throw conflict();
        if (previous != null && !Objects.equals(previous, operation)) throw conflict();
        if (prior.equals(status) && Objects.equals(previous, operation)) return;
        if (Db03JobEvents.TERMINAL.contains(prior) || prior.equals("not_delivered")
                || Db03JobEvents.TERMINAL.contains(state)) throw conflict();
        changed(db.update("job.changeStep", call, operation, status, t, job, step.text("step_id"), step.number("revision"), call));
        switch (status) {
            case "confirmation" -> {
                if (!"waiting".equals(state) || !Set.of("waiting", "renew").contains(prior)) throw conflict();
                if (!"renew".equals(prior)) events.transition(row, attempt, "confirm", false);
            }
            case "ready" -> {
                if (!Set.of("waiting", "confirm").contains(state) || !"confirmation".equals(prior)) throw conflict();
                changed(db.update("job.endWait", System.currentTimeMillis(), t, job));
                enqueue.run();
                events.transition(row, attempt, "queued", false);
            }
            case "rejected", "cancelled" -> {
                if (!Set.of("waiting", "confirm").contains(state)) throw conflict();
                changed(db.update("job.endWait", System.currentTimeMillis(), t, job));
                events.transition(row, attempt, status, false);
            }
            case "sending", "unknown", "not_delivered", "succeeded", "enterprise_pending", "failed" -> {
                if ("running".equals(state)) return;
                if (!Set.of("unknown", "enterprise_pending").contains(state)) throw conflict();
                settle(row, found(current(row)));
            }
            default -> throw Failure.invalid();
        }
    }

    void settle(Row row, Row step) {
        String attempt = row.text("attempt_id");
        switch (step.text("state")) {
            case "succeeded" -> {
                switch (step.text("step_id")) {
                    case "purchase" -> waitFor(row, "reserve", false);
                    case "reserve" -> waitFor(row, "ship", false);
                    case "ship" -> events.transition(row, attempt, "receipt", false);
                    default -> throw conflict();
                }
            }
            case "not_delivered", "failed" ->
                events.transition(row, attempt, "failed", "not_delivered".equals(step.text("state")));
            case "enterprise_pending" -> events.transition(row, attempt, "enterprise_pending", false);
            default -> events.transition(row, attempt, "unknown", false);
        }
    }
}
