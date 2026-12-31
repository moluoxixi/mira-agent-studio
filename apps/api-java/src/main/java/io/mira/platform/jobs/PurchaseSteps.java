package io.mira.platform.jobs;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.core.Database;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Failure;

import java.util.Objects;
import java.util.Set;

/** A new attempt is reserved before a decision. Confirming can only enqueue that attempt. */
final class PurchaseSteps {
    private final JobsStore jobsStore;
    static final String TOOL = "purchase_fulfillment";
    static final String RECORDED = "办理结果已记录，请核对原业务单。";
    private final Database db;
    private final JobEvents events;

    PurchaseSteps(Database db, JobEvents events) {
        this.db = db;
        this.jobsStore = new JobsStore(this.db);
        this.events = events;
    }

    static boolean purchase(Projections.JobGetView row) {
        return TOOL.equals(row.tool());
    }

    Projections.JobStepInfoView current(Projections.JobGetView row) {
        return purchase(row)
                ? jobsStore.read(new JobsStore.JobPurchase(row.tenant_id(), row.job_id()))
                : null;
    }

    Projections.JobStepInfoView dispatch(Projections.JobGetView row) {
        var step = current(row);
        if (step == null
                || jobsStore.read(
                                new JobsStore.JobStepInfo(row.tenant_id(), row.job_id(), "report"))
                        != null) return null;
        return step;
    }

    void project(Projections.JobGetView row, ObjectNode result) {
        var step =
                purchase(row)
                        ? current(row)
                        : jobsStore.read(
                                new JobsStore.JobStepInfo(row.tenant_id(), row.job_id(), "tool"));
        if (step == null) return;
        if (purchase(row)) result.put("purchaseStep", step.step_id());
        if (step.call_id() != null) result.put("callId", step.call_id());
        if (step.operation_id() != null) result.put("operationId", step.operation_id());
    }

    private void waitFor(Projections.JobGetView row, String step, boolean retry) {
        String t = row.tenant_id();
        String job = row.job_id();
        String prior = row.attempt_id();
        var previous = found(jobsStore.read(new JobsStore.JobExecution(t, job, prior)));
        if (!retry)
            changed(jobsStore.write(new JobsStore.JobAttemptState("succeeded", 0, t, job, prior)));
        String next = Database.id();
        changed(
                jobsStore.write(
                        new JobsStore.JobAttempt(
                                t, job, next, previous.attempt_no() + 1, next, "waiting")));
        // A new confirmation has its own immutable wait. The business step retains its call and operation.
        String wait = retry ? next : step;
        changed(
                jobsStore.write(
                        new JobsStore.JobStep(
                                t, job, wait, retry ? "reconfirm" : TOOL, "waiting")));
        changed(
                jobsStore.write(
                        new JobsStore.JobWait(
                                t, job, wait, System.currentTimeMillis(), "waiting")));
        events.transition(row, next, "waiting", false);
    }

    void planComplete(Projections.JobGetView row) {
        waitFor(row, "purchase", false);
    }

    String retry(Projections.JobGetView row, Projections.JobStepInfoView step) {
        if (!"not_delivered".equals(step.state()) || step.operation_id() == null) throw conflict();
        String call = step.call_id();
        changed(
                jobsStore.write(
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
            Projections.JobGetView row,
            String call,
            String status,
            String operation,
            Runnable enqueue) {
        String t = row.tenant_id();
        String job = row.job_id();
        String attempt = row.attempt_id();
        Projections.JobStepInfoView step = found(current(row));
        String prior = step.state();
        String previous = step.operation_id();
        String state = row.state();
        if (step.call_id() != null && !step.call_id().equals(call)) throw conflict();
        if (previous != null && !Objects.equals(previous, operation)) throw conflict();
        if (prior.equals(status) && Objects.equals(previous, operation)) return;
        if (JobEvents.TERMINAL.contains(prior) || "not_delivered".equals(prior)
                || JobEvents.TERMINAL.contains(state)) throw conflict();
        changed(
                jobsStore.write(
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
                        jobsStore.write(
                                new JobsStore.JobEndWait(System.currentTimeMillis(), t, job)));
                enqueue.run();
                events.transition(row, attempt, "queued", false);
            }
            case "rejected", "cancelled" -> {
                if (!Set.of("waiting", "confirm").contains(state)) throw conflict();
                changed(
                        jobsStore.write(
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

    void settle(Projections.JobGetView row, Projections.JobStepInfoView step) {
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
