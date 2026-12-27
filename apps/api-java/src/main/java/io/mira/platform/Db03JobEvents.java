package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;

import java.util.List;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;

final class Db03JobEvents {
    static final Set<String> TERMINAL = Set.of("succeeded", "failed", "cancelled", "rejected");
    private final Database db;
    private final Db03Access access;

    Db03JobEvents(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
    }

    void start(String tenant, String job, String state, String attempt, long now) {
        changed(db.update("job.source", tenant, job));
        changed(db.update("job.stream", tenant, job, job, now));
        emit(tenant, job, attempt, 0, state, now);
    }

    private void emit(String tenant, String id, String attempt, long previous, String event, long now) {
        changed(db.update("job.sequence", tenant, id, previous));
        changed(db.update("job.item", tenant, id, previous + 1, event, now));
        changed(db.update("job.emit", tenant, id, previous + 1, attempt, event, now));
    }

    Row transition(Row row, String attempt, String state, boolean retryable) {
        String t = row.text("tenant_id"), job = row.text("job_id");
        long now = System.currentTimeMillis();
        changed(db.update("job.advance", state, attempt, now, t, job, row.number("revision"), row.text("state")));
        changed(db.update("job.attemptState", state, retryable ? 1 : 0, t, job, attempt));
        emit(t, job, attempt, row.number("last_seq"), state, now);
        return found(db.one("job.get", t, job));
    }

    static boolean future(Row row) {
        return row.number("due_ms") > System.currentTimeMillis()
                && Set.of("queued", "waiting", "needs_input").contains(row.text("state"));
    }

    static ObjectNode summary(Row row) {
        var result = object().put("jobId", row.text("job_id")).put("sessionId", row.text("session_id"))
                .put("attemptId", row.text("attempt_id")).put("state", future(row) ? "scheduled" : row.text("state"))
                .put("agentId", row.text("agent_id")).put("version", row.number("version"))
                .put("basisId", row.text("basis_id")).put("round", row.number("round"))
                .put("revision", row.number("revision")).put("updatedMs", row.number("updated_ms"));
        if (row.number("due_ms") > 0) result.put("due", row.number("due_ms"));
        if (row.text("tool") != null) result.put("tool", row.text("tool"));
        return result;
    }

    ObjectNode page(Db03Actor actor, Row row, JsonNode in) {
        Fields.shape(in, "jobId", "after_seq");
        var value = in.path("after_seq");
        if (!value.isIntegralNumber() || !value.canConvertToLong() || value.longValue() < 0
                || value.longValue() > 9_007_199_254_740_991L) throw Failure.invalid();
        long after = value.longValue(), last = row.number("last_seq");
        var result = object().put("lastSeq", last).put("terminal", TERMINAL.contains(row.text("state")));
        if (Set.of("running", "succeeded").contains(row.text("state"))) {
            var current = db.one("job.answer", actor.tenant(), row.text("job_id"), row.text("attempt_id"));
            if (current != null && Set.of("partial", "stream").contains(current.text("phase")))
                result.set("answer", read(actor, row, current));
        }
        var items = result.putArray("items");
        if (after + 1 < row.number("first_seq") || after > last) {
            result.put("reset", true).set("snapshot", summary(row));
            return result;
        }
        List<Row> events = db.all("job.events", row.text("tenant_id"), row.text("job_id"), after);
        for (var event : events) {
            if (event.number("seq") != ++after) throw new Failure(409, "SOURCE_GAP");
            items.addObject().put("seq", after).put("attemptId", event.text("attemptId"))
                    .put("type", event.text("type")).put("occurredMs", event.number("occurredMs"));
        }
        if (events.isEmpty() && after < last) throw new Failure(409, "SOURCE_GAP");
        return result;
    }

    void snapshot(Db03Actor actor, Row row, String text, String phase) {
        long now = System.currentTimeMillis();
        String digest = Secrets.hash(text), attempt = row.text("attempt_id");
        var prior = db.one("job.answer", actor.tenant(), row.text("job_id"), attempt);
        if (prior != null) {
            if (phase.equals("partial") && now - prior.number("updated_ms") < 150) return;
            now = Math.max(now, prior.number("updated_ms") + 1);
        }
        var snapshot = object().put("text", text).put("attemptId", attempt).put("updatedMs", now)
                .put("offset", 0).put("length", text.length()).put("finished", !phase.equals("partial"));
        changed(db.update("job.snapshot", actor.tenant(), row.text("job_id"), attempt,
                access.putContent(actor, "answer", snapshot), digest, text.length(), now, phase));
        if (prior != null) changed(db.update("job.dropPartial", actor.tenant(), prior.text("content_id")));
    }

    void finish(Db03Actor actor, Row row, String text, String phase) {
        if (!"receipt".equals(phase))
            changed(db.update("job.receipt", actor.tenant(), row.text("attempt_id"), Secrets.hash(text), System.currentTimeMillis()));
        snapshot(actor, row, text, phase);
        transition(row, row.text("attempt_id"), "succeeded", false);
    }

    ObjectNode answer(Db03Actor a, Row row) {
        if (!row.text("state").equals("succeeded")) throw new Failure(409, "ANSWER_PENDING");
        var saved = found(db.one("job.answer", a.tenant(), row.text("job_id"), row.text("attempt_id")));
        if ("partial".equals(saved.text("phase"))) throw Failure.unavailable();
        return read(a, row, saved);
    }

    private ObjectNode read(Db03Actor a, Row row, Row saved) {
        var data = access.content(a, "answer", saved.text("content_id"));
        String text = Fields.string(data, "text");
        if (text.length() != saved.number("utf16_length") || !Secrets.hash(text).equals(saved.text("digest"))
                || !row.text("attempt_id").equals(data.path("attemptId").asText())) throw Failure.unavailable();
        return data;
    }
}
