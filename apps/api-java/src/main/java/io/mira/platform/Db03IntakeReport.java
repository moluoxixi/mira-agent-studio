package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.stream.IntStream;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;

/** Only exact source excerpts confirmed on this job may enter the final report. */
final class Db03IntakeReport {
    private static final String EXTRACT =
            "\n逐份整理本批原件。每份只输出一行，保留两位编号，空格后逐字摘录一段与要求有关的原文，不得改写或省略编号。格式为 [01] 原文摘录。每份不超过 256 个 UTF-8 字节。";
    private static final String COMBINE =
            "\n根据以下已核对的摘录编制报表。每份一行，格式为 [01] 原文摘录 | 本项结论。逐字保留各编号及摘录。最后可另写一行“汇总 ”开头的总计。";
    private static final List<String> LABELS = IntStream.rangeClosed(1, 13)
            .mapToObj(n -> (n < 10 ? "[0" : "[") + n + "] ").toList();
    static final int OVERHEAD = Math.max(EXTRACT.getBytes(StandardCharsets.UTF_8).length,
            COMBINE.getBytes(StandardCharsets.UTF_8).length) + String.join("", LABELS).length();

    private final Database db;
    private final Db03Access access;
    private final Db03JobFiles files;
    private final Db03JobEvents events;
    private final Db03Actor actor;
    private final Row row;
    private final String job;
    private final Row head;
    private final String phase;
    private final List<Row> uses;

    Db03IntakeReport(Database db, Db03Access access, Db03JobFiles files, Db03JobEvents events, Db03Actor actor, Row row) {
        this.db = db;
        this.access = access;
        this.files = files;
        this.events = events;
        this.actor = actor;
        this.row = row;
        job = row.text("job_id");
        head = found(db.one("job.stepInfo", actor.tenant(), job, "intake"));
        phase = head.text("state");
        uses = db.all("job.files", actor.tenant(), job);
        sufficient(uses.size() == 13);
        for (int i = 0; i < uses.size(); i++) sufficient(uses.get(i).number("ordinal") == i + 1);
    }

    private static void sufficient(boolean condition) {
        if (!condition) throw new Failure(409, "INTAKE_INCOMPLETE");
    }

    private static Map<Integer,String> verified(String answer, int start, int end, List<String> sources, boolean report) {
        var result = new HashMap<Integer,String>();
        var seen = new HashSet<Integer>();
        var lines = answer.strip().split("\\r?\\n");
        int length = lines.length;
        if (report && lines[length - 1].startsWith("汇总 ")) length--;
        for (int i = 0; i < length; i++) {
            String line = lines[i];
            int position = line.length() < 5 ? 0 : LABELS.indexOf(line.substring(0, 5)) + 1;
            if (position < start || position > end) return Map.of();
            String value = line.substring(5).strip();
            String source = sources.get(position - 1);
            boolean valid = report
                    ? !source.isEmpty() && value.startsWith(source + " | ") && !value.substring(source.length() + 3).isBlank()
                    : !value.isEmpty() && value.getBytes(StandardCharsets.UTF_8).length <= 256 && source.contains(value);
            if (seen.add(position) && valid) result.put(position, value);
            else result.remove(position);
        }
        return result;
    }

    private String receipt(String key, List<String> proof) {
        var saved = db.one("job.stepInfo", actor.tenant(), job, key);
        if (saved == null) return null;
        String call = saved.text("call_id");
        var delivery = found(db.one("model.delivery", actor.tenant(), call));
        if (!"done".equals(delivery.text("state"))) throw Failure.unavailable();
        String answer = Fields.string(access.content(actor, "generation", delivery.text("response_id")), "answer");
        if (!Secrets.hash(answer).equals(saved.text("operation_id"))) throw Failure.unavailable();
        proof.add(call);
        proof.add(saved.text("operation_id"));
        return answer;
    }

    private ObjectNode evidence() {
        var manifest = found(db.one("intake.confirmed", actor.tenant(), actor.space(), actor.actor(), job));
        String intake = manifest.text("intake_id");
        var original = db.all("intake.lines", actor.tenant(), actor.space(), intake);
        var proof = new ArrayList<String>();
        proof.add(manifest.text("manifest_digest"));
        var texts = uses.stream().map(file -> files.source(actor, file).text()).toList();
        var excerpts = new HashMap<Integer,String>();
        String first = receipt("intake-first", proof), last = receipt("intake-last", proof);
        if (first != null) excerpts.putAll(verified(first, 1, 12, texts, false));
        if (last != null) excerpts.putAll(verified(last, 13, 13, texts, false));
        String digest = Secrets.hash(proof.toArray(String[]::new));
        Map<Integer,String> included = null;
        if (Set.of("incomplete", "done").contains(phase)) {
            String answer = receipt("intake-report", proof);
            if (answer == null) throw Failure.unavailable();
            var approved = IntStream.rangeClosed(1, 13).mapToObj(n -> excerpts.getOrDefault(n, "")).toList();
            included = verified(answer, 1, 13, approved, true);
        }
        var result = object().put("intakeId", intake).put("jobId", job).put("phase", phase).put("state", row.text("state"))
                .put("revision", row.number("revision")).put("evidenceDigest", digest);
        var missing = result.putArray("missing");
        var items = result.putArray("items");
        for (int n = 1; n <= 13; n++) {
            var item = items.addObject().put("position", n).put("fileId", uses.get(n - 1).text("file_id"))
                    .put("batch", n == 13 ? 2 : 1).put("batchRevision", original.get(n - 1).number("batch_revision"))
                    .put("digest", uses.get(n - 1).text("digest"));
            if (included != null && "done".equals(phase) && included.containsKey(n))
                item.put("result", LABELS.get(n - 1) + included.get(n));
            if (excerpts.containsKey(n)) item.put("excerpt", excerpts.get(n));
            if (!excerpts.containsKey(n) || (included != null && !included.containsKey(n))) missing.add(n);
        }
        if (Set.of("approved", "report", "done").contains(phase))
            sufficient(missing.isEmpty() && digest.equals(head.text("operation_id")));
        return result;
    }

    ObjectNode view() {
        access.require(actor, "intakes.check");
        return evidence();
    }

    String prompt(String text) {
        var input = new StringBuilder(text);
        if ("report".equals(phase)) {
            input.append(COMBINE);
            int i = 0;
            for (var item : evidence().path("items"))
                input.append('\n').append(LABELS.get(i++)).append(item.path("excerpt").textValue());
        } else {
            sufficient(Set.of("both", "first", "last").contains(phase));
            input.append(EXTRACT);
            boolean last = "last".equals(phase);
            for (int i = last ? 12 : 0; i < (last ? 13 : 12); i++) {
                var source = files.source(actor, uses.get(i));
                input.append("\n\n").append(LABELS.get(i)).append(source.name()).append('\n').append(source.text());
            }
        }
        return input.toString();
    }

    private void change(String state, String digest) {
        changed(db.update("job.changeStep", null, digest, state, actor.tenant(), job, "intake", head.number("revision"), null));
    }

    private Row queue(Consumer<String> enqueue) {
        String tenant = actor.tenant(), attempt = row.text("attempt_id");
        var previous = found(db.one("job.execution", tenant, job, attempt));
        changed(db.update("job.attemptState", "succeeded", 0, tenant, job, attempt));
        String next = Database.id();
        changed(db.update("job.attempt", tenant, job, next, previous.number("attempt_no") + 1, next, "queued"));
        enqueue.accept(next);
        return events.transition(row, next, "queued", false);
    }

    Row act(JsonNode input, Consumer<String> enqueue) {
        Fields.shape(input, "jobId", "expectedRevision", "requestId", "operation", "evidenceDigest");
        DomainInput.revision(input, row.number("revision"));
        access.require(actor, "jobs.submit");
        access.require(actor, "models.use");
        String op = DomainInput.choice(input, "operation", "approve", "generate", "rebuild");
        var current = view();
        var missing = current.path("missing");
        String digest = current.path("evidenceDigest").textValue();
        if (!Fields.id(input, "evidenceDigest").equals(digest)) throw new Failure(409, "INTAKE_SOURCE_CHANGED");
        sufficient("waiting".equals(row.text("state")));
        changed(db.update("job.command", actor.tenant(), job, Fields.id(input, "requestId"),
                "intake." + op, actor.actor(), row.number("revision"), System.currentTimeMillis()));
        if ("approve".equals(op)) {
            sufficient("review".equals(phase) && missing.isEmpty());
            change("approved", digest);
            return events.transition(row, row.text("attempt_id"), "waiting", false);
        }
        if ("generate".equals(op)) {
            sufficient("approved".equals(phase) && missing.isEmpty());
            change("report", digest);
        } else {
            sufficient(Set.of("review", "incomplete").contains(phase) && !missing.isEmpty());
            boolean last = missing.path(missing.size() - 1).intValue() == 13;
            change(!last ? "first" : missing.size() == 1 ? "last" : "both", null);
        }
        changed(db.update("job.endWait", System.currentTimeMillis(), actor.tenant(), job));
        return queue(enqueue);
    }

    void complete(String answer, Consumer<String> enqueue) {
        String step = "report".equals(phase) ? "intake-report" : "last".equals(phase) ? "intake-last" : "intake-first";
        String attempt = row.text("attempt_id"), tenant = actor.tenant();
        var saved = db.one("job.stepInfo", tenant, job, step);
        if (saved == null) changed(db.update("job.step", tenant, job, step, "intake", "open"));
        changed(db.update("job.changeStep", "job-" + attempt, Secrets.hash(answer), "saved", tenant, job, step,
                saved == null ? 1 : saved.number("revision"), saved == null ? null : saved.text("call_id")));
        if ("report".equals(phase)) {
            var proof = evidence();
            var excerpts = new ArrayList<String>();
            for (var item : proof.path("items")) excerpts.add(item.path("excerpt").textValue());
            if (verified(answer, 1, 13, excerpts, true).size() == 13) {
                change("done", proof.path("evidenceDigest").textValue());
                events.finish(actor, row, answer, "whole");
                return;
            }
        }
        changed(db.update("job.receipt", tenant, attempt, Secrets.hash(answer), System.currentTimeMillis()));
        if ("both".equals(phase)) {
            change("last", null);
            queue(enqueue);
            return;
        }
        String status = "report".equals(phase) ? "incomplete" : "review";
        change(status, null);
        changed(db.update("job.step", tenant, job, attempt, "intake", "waiting"));
        changed(db.update("job.wait", tenant, job, attempt, System.currentTimeMillis(), status));
        events.transition(row, attempt, "waiting", false);
    }
}
