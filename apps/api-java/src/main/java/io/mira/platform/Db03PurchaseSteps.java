package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;

import java.util.Objects;
import java.util.Set;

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

    static boolean purchase(JobsStore.JobGetView row) {
        return TOOL.equals(row.tool());
    }

    JobsStore.JobStepInfoView current(JobsStore.JobGetView row) {
        return purchase(row)
                ? db.jobs.read(new JobsStore.JobPurchase(row.tenant_id(), row.job_id()))
                : null;
    }

    JobsStore.JobStepInfoView dispatch(JobsStore.JobGetView row) {
        var step = current(row);
        if (step == null
                || db.jobs.read(new JobsStore.JobStepInfo(row.tenant_id(), row.job_id(), "report"))
                        != null) return null;
        return step;
    }

    void project(JobsStore.JobGetView row, ObjectNode result) {
        var step =
                purchase(row)
                        ? current(row)
                        : db.jobs.read(
                                new JobsStore.JobStepInfo(row.tenant_id(), row.job_id(), "tool"));
        if (step == null) return;
        if (purchase(row)) result.put("purchaseStep", step.step_id());
        if (step.call_id() != null) result.put("callId", step.call_id());
        if (step.operation_id() != null) result.put("operationId", step.operation_id());
    }

    private void waitFor(JobsStore.JobGetView row, String step, boolean retry) {
        String t = row.tenant_id();
        String job = row.job_id();
        String prior = row.attempt_id();
        var previous = found(db.jobs.read(new JobsStore.JobExecution(t, job, prior)));
        if (!retry)
            changed(db.jobs.write(new JobsStore.JobAttemptState("succeeded", 0, t, job, prior)));
        String next = Database.id();
        changed(
                db.jobs.write(
                        new JobsStore.JobAttempt(
                                t, job, next, previous.attempt_no() + 1, next, "waiting")));
        // A new confirmation has its own immutable wait. The business step retains its call and operation.
        String wait = retry ? next : step;
        changed(
                db.jobs.write(
                        new JobsStore.JobStep(
                                t, job, wait, retry ? "reconfirm" : TOOL, "waiting")));
        changed(
                db.jobs.write(
                        new JobsStore.JobWait(
                                t, job, wait, System.currentTimeMillis(), "waiting")));
        events.transition(row, next, "waiting", false);
    }

    void planComplete(JobsStore.JobGetView row) {
        waitFor(row, "purchase", false);
    }

    String retry(JobsStore.JobGetView row, JobsStore.JobStepInfoView step) {
        if (!"not_delivered".equals(step.state()) || step.operation_id() == null) throw conflict();
        String call = step.call_id();
        changed(
                db.jobs.write(
                        new JobsStore.JobChangeStep(
                                call,
                                step.operation_id(),
                                "renew",
                                row.tenant_id(),
                                row.job_id(),
                                step.step_id(),
                                step.revision(),
                                call)));
        waitFor(row, step.step_id(), true);
        return call;
    }

    // Keep the run live while the node saves and releases. A late receipt only closes the original
    // wait.
    void result(
            JobsStore.JobGetView row,
            String call,
            String status,
            String operation,
            Runnable enqueue) {
        String t = row.tenant_id();
        String job = row.job_id();
        String attempt = row.attempt_id();
        JobsStore.JobStepInfoView step = found(current(row));
        String prior = step.state();
        String previous = step.operation_id();
        String state = row.state();
        if (step.call_id() != null && !step.call_id().equals(call)) throw conflict();
        if (previous != null && !Objects.equals(previous, operation)) throw conflict();
        if (prior.equals(status) && Objects.equals(previous, operation)) return;
        if (Db03JobEvents.TERMINAL.contains(prior) || "not_delivered".equals(prior)
                || Db03JobEvents.TERMINAL.contains(state)) throw conflict();
        changed(
                db.jobs.write(
                        new JobsStore.JobChangeStep(
                                call,
                                operation,
                                status,
                                t,
                                job,
                                step.step_id(),
                                step.revision(),
                                call)));
        switch (status) {
            case "confirmation" -> {
                if (!"waiting".equals(state) || !Set.of("waiting", "renew").contains(prior)) throw conflict();
                if (!"renew".equals(prior)) events.transition(row, attempt, "confirm", false);
            }
            case "ready" -> {
                if (!Set.of("waiting", "confirm").contains(state) || !"confirmation".equals(prior)) throw conflict();
                changed(
                        db.jobs.write(
                                new JobsStore.JobEndWait(System.currentTimeMillis(), t, job)));
                enqueue.run();
                events.transition(row, attempt, "queued", false);
            }
            case "rejected", "cancelled" -> {
                if (!Set.of("waiting", "confirm").contains(state)) throw conflict();
                changed(
                        db.jobs.write(
                                new JobsStore.JobEndWait(System.currentTimeMillis(), t, job)));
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

    void settle(JobsStore.JobGetView row, JobsStore.JobStepInfoView step) {
        String attempt = row.attempt_id();
        switch (step.state()) {
            case "succeeded" -> {
                switch (step.step_id()) {
                    case "purchase" -> waitFor(row, "reserve", false);
                    case "reserve" -> waitFor(row, "ship", false);
                    case "ship" -> events.transition(row, attempt, "receipt", false);
                    default -> throw conflict();
                }
            }
            case "not_delivered", "failed" ->
                    events.transition(row, attempt, "failed", "not_delivered".equals(step.state()));
            case "enterprise_pending" -> events.transition(row, attempt, "enterprise_pending", false);
            default -> events.transition(row, attempt, "unknown", false);
        }
    }
}
