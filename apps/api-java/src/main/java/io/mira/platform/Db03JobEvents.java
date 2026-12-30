package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.List;
import java.util.Set;

final class Db03JobEvents {
    static final Set<String> TERMINAL = Set.of("succeeded", "failed", "cancelled", "rejected");
    private final Database db;
    private final Db03Access access;

    Db03JobEvents(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
    }

    void start(String tenant, String job, String state, String attempt, long now) {
        changed(db.jobs.write(new JobsStore.JobSource(tenant, job)));
        changed(db.jobs.write(new JobsStore.JobStream(tenant, job, job, now)));
        emit(tenant, job, attempt, 0, state, now);
    }

    private void emit(String tenant, String id, String attempt, long previous, String event, long now) {
        changed(db.jobs.write(new JobsStore.JobSequence(tenant, id, previous)));
        changed(db.jobs.write(new JobsStore.JobItem(tenant, id, previous + 1, event, now)));
        changed(
                db.jobs.write(
                        new JobsStore.JobEmit(tenant, id, previous + 1, attempt, event, now)));
    }

    JobsStore.JobGetView transition(
            JobsStore.JobGetView row, String attempt, String state, boolean retryable) {
        String t = row.tenant_id();
        String job = row.job_id();
        long now = System.currentTimeMillis();
        changed(
                db.jobs.write(
                        new JobsStore.JobAdvance(
                                state, attempt, now, t, job, row.revision(), row.state())));
        changed(
                db.jobs.write(
                        new JobsStore.JobAttemptState(state, retryable ? 1 : 0, t, job, attempt)));
        emit(t, job, attempt, row.last_seq(), state, now);
        return found(db.jobs.read(new JobsStore.JobGet(t, job)));
    }

    static boolean future(JobsStore.JobGetView row) {
        return row.due_ms() > System.currentTimeMillis()
                && Set.of("queued", "waiting", "needs_input").contains(row.state());
    }

    static ObjectNode summary(JobsStore.JobGetView row) {
        var result =
                object().put("jobId", row.job_id())
                        .put("sessionId", row.session_id())
                        .put("attemptId", row.attempt_id())
                        .put("state", future(row) ? "scheduled" : row.state())
                        .put("agentId", row.agent_id())
                        .put("version", row.version())
                        .put("basisId", row.basis_id())
                        .put("round", row.round())
                        .put("revision", row.revision())
                        .put("updatedMs", row.updated_ms());
        if (row.due_ms() > 0) result.put("due", row.due_ms());
        if (row.tool() != null) result.put("tool", row.tool());
        return result;
    }

    ObjectNode page(Db03Actor actor, JobsStore.JobGetView row, JsonNode in) {
        boolean stateOnly = in.has("stateOnly") && Fields.bool(in, "stateOnly");
        String seen = "";
        long updated = 0;
        if (in.has("seenAttempt")) {
            Fields.shape(in, "jobId", "after_seq", "seenAttempt", "seenUpdatedMs");
            seen = Fields.id(in, "seenAttempt");
            updated = Fields.positive(in, "seenUpdatedMs");
        } else if (in.has("stateOnly")) Fields.shape(in, "jobId", "after_seq", "stateOnly");
        else Fields.shape(in, "jobId", "after_seq");
        long after = Fields.nonNegativeInteger(in, "after_seq");
        long last = row.last_seq();
        var result = object().put("lastSeq", last).put("terminal", TERMINAL.contains(row.state()));
        if (!stateOnly && Set.of("running", "succeeded").contains(row.state())) {
            var current =
                    db.jobs.read(
                            new JobsStore.JobAnswer(
                                    actor.tenant(), row.job_id(), row.attempt_id()));
            if (current != null && Set.of("partial", "stream").contains(current.phase())
                    && (!seen.equals(row.attempt_id()) || current.updated_ms() > updated))
                result.set("answer", read(actor, row, current));
        }
        var items = result.putArray("items");
        if (after + 1 < row.first_seq() || after > last) {
            result.put("reset", true).set("snapshot", summary(row));
            return result;
        }
        if (after == last) return result;
        List<JobsStore.JobEventsView> events =
                db.jobs.list(new JobsStore.JobEvents(row.tenant_id(), row.job_id(), after));
        for (var event : events) {
            after++;
            if (event.seq() != after) throw new Failure(409, "SOURCE_GAP");
            items.addObject()
                    .put("seq", after)
                    .put("attemptId", event.attemptId())
                    .put("type", event.type())
                    .put("occurredMs", event.occurredMs());
        }
        if (events.isEmpty() && after < last) throw new Failure(409, "SOURCE_GAP");
        return result;
    }

    void snapshot(Db03Actor actor, JobsStore.JobGetView row, String text, String phase) {
        long now = System.currentTimeMillis();
        String digest = Secrets.hash(text);
        String attempt = row.attempt_id();
        var prior = db.jobs.read(new JobsStore.JobAnswer(actor.tenant(), row.job_id(), attempt));
        if (prior != null) {
            if ("partial".equals(phase) && now - prior.updated_ms() < 150) return;
            now = Math.max(now, prior.updated_ms() + 1);
        }
        var snapshot = object().put("text", text).put("attemptId", attempt).put("updatedMs", now)
                .put("offset", 0).put("length", text.length()).put("finished", !"partial".equals(phase));
        changed(
                db.jobs.write(
                        new JobsStore.JobSnapshot(
                                actor.tenant(),
                                row.job_id(),
                                attempt,
                                access.putContent(actor, "answer", snapshot),
                                digest,
                                text.length(),
                                now,
                                phase)));
        if (prior != null)
            changed(
                    db.jobs.write(
                            new JobsStore.JobDropPartial(actor.tenant(), prior.content_id())));
    }

    void finish(Db03Actor actor, JobsStore.JobGetView row, String text, String phase) {
        if (!"receipt".equals(phase))
            changed(
                    db.jobs.write(
                            new JobsStore.JobReceipt(
                                    actor.tenant(),
                                    row.attempt_id(),
                                    Secrets.hash(text),
                                    System.currentTimeMillis())));
        snapshot(actor, row, text, phase);
        transition(row, row.attempt_id(), "succeeded", false);
    }

    ObjectNode answer(Db03Actor a, JobsStore.JobGetView row) {
        if (!"succeeded".equals(row.state())) throw new Failure(409, "ANSWER_PENDING");
        var saved =
                found(
                        db.jobs.read(
                                new JobsStore.JobAnswer(
                                        a.tenant(), row.job_id(), row.attempt_id())));
        if ("partial".equals(saved.phase())) throw Failure.unavailable();
        return read(a, row, saved);
    }

    private ObjectNode read(Db03Actor a, JobsStore.JobGetView row, JobsStore.JobAnswerView saved) {
        var data = access.content(a, "answer", saved.content_id());
        String text = Fields.string(data, "text");
        if (text.length() != saved.utf16_length()
                || !Secrets.hash(text).equals(saved.digest())
                || !row.attempt_id().equals(data.path("attemptId").asText()))
            throw Failure.unavailable();
        return data;
    }
}
