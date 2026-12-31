package io.mira.platform.jobs;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.model.ModelService;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.stream.IntStream;

/** Only exact source excerpts confirmed on this job may enter the final report. */
final class IntakeReport {
    private final JobAccess.Manifest source;
    private final ModelService models;
    private final JobsStore jobsStore;
    private static final String EXTRACT =
            "\n逐份整理本批原件。每份只输出一行，保留两位编号，空格后逐字摘录一段与要求有关的原文，不得改写或省略编号。格式为 [01] 原文摘录。每份不超过 256 个 UTF-8 字节。";
    private static final String COMBINE =
            "\n根据以下已核对的摘录编制报表。每份一行，格式为 [01] 原文摘录 | 本项结论。逐字保留各编号及摘录。最后可另写一行“汇总 ”开头的总计。";
    private static final List<String> LABELS = IntStream.rangeClosed(1, 13)
            .mapToObj(n -> (n < 10 ? "[0" : "[") + n + "] ").toList();
    static final int OVERHEAD = Math.max(EXTRACT.getBytes(StandardCharsets.UTF_8).length,
            COMBINE.getBytes(StandardCharsets.UTF_8).length) + String.join("", LABELS).length();

    private final Database db;
    private final Access access;
    private final JobFiles files;
    private final JobEvents events;
    private final Actor actor;
    private final Projections.JobGetView row;
    private final String job;
    private final Projections.JobStepInfoView head;
    private final String phase;
    private final List<JobsStore.JobFilesView> uses;

    IntakeReport(
            Database db,
            Access access,
            JobFiles files,
            JobEvents events,
            Actor actor,
            Projections.JobGetView row,
            ModelService models,
            JobAccess.Manifest source) {
        this.source = source;
        this.models = models;
        this.db = db;
        this.jobsStore = new JobsStore(this.db);
        this.access = access;
        this.files = files;
        this.events = events;
        this.actor = actor;
        this.row = row;
        job = row.job_id();
        head = found(jobsStore.read(new JobsStore.JobStepInfo(actor.tenant(), job, "intake")));
        phase = head.state();
        uses = jobsStore.list(new JobsStore.JobFiles(actor.tenant(), job));
        sufficient(uses.size() == 13);
        for (int i = 0; i < uses.size(); i++) sufficient(uses.get(i).ordinal() == i + 1);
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
        var saved = jobsStore.read(new JobsStore.JobStepInfo(actor.tenant(), job, key));
        if (saved == null) return null;
        String call = saved.call_id();
        var delivery = found(models.delivery(actor.tenant(), call));
        if (!"done".equals(delivery.state())) throw Failure.unavailable();
        String answer =
                Fields.string(
                        access.content(actor, "generation", delivery.response_id()), "answer");
        if (!Secrets.hash(answer).equals(saved.operation_id())) throw Failure.unavailable();
        proof.add(call);
        proof.add(saved.operation_id());
        return answer;
    }

    private ObjectNode evidence() {
        var manifest = source.verify(actor, job);
        String intake = manifest.intakeId();
        var proof = new ArrayList<String>();
        proof.add(manifest.digest());
        var texts = uses.stream().map(file -> files.source(actor, file).text()).toList();
        var excerpts = new HashMap<Integer,String>();
        String first = receipt("intake-first", proof);
        String last = receipt("intake-last", proof);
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
        var result =
                object().put("intakeId", intake)
                        .put("jobId", job)
                        .put("phase", phase)
                        .put("state", row.state())
                        .put("revision", row.revision())
                        .put("evidenceDigest", digest);
        var missing = result.putArray("missing");
        var items = result.putArray("items");
        for (int n = 1; n <= 13; n++) {
            var item =
                    items.addObject()
                            .put("position", n)
                            .put("fileId", uses.get(n - 1).file_id())
                            .put("batch", n == 13 ? 2 : 1)
                            .put("batchRevision", manifest.batches().get(n - 1))
                            .put("digest", uses.get(n - 1).digest());
            if (included != null && "done".equals(phase) && included.containsKey(n))
                item.put("result", LABELS.get(n - 1) + included.get(n));
            if (excerpts.containsKey(n)) item.put("excerpt", excerpts.get(n));
            if (!excerpts.containsKey(n) || (included != null && !included.containsKey(n))) missing.add(n);
        }
        if (Set.of("approved", "report", "done").contains(phase))
            sufficient(missing.isEmpty() && digest.equals(head.operation_id()));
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
            for (var item : evidence().path("items")) {
                input.append('\n').append(LABELS.get(i)).append(item.path("excerpt").textValue());
                i++;
            }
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
        changed(
                jobsStore.write(
                        new JobsStore.JobChangeStep(
                                null,
                                digest,
                                state,
                                actor.tenant(),
                                job,
                                "intake",
                                head.revision(),
                                null)));
    }

    private Projections.JobGetView queue(Consumer<String> enqueue) {
        String tenant = actor.tenant();
        String attempt = row.attempt_id();
        var previous = found(jobsStore.read(new JobsStore.JobExecution(tenant, job, attempt)));
        changed(
                jobsStore.write(
                        new JobsStore.JobAttemptState("succeeded", 0, tenant, job, attempt)));
        String next = Database.id();
        changed(
                jobsStore.write(
                        new JobsStore.JobAttempt(
                                tenant, job, next, previous.attempt_no() + 1, next, "queued")));
        enqueue.accept(next);
        return events.transition(row, next, "queued", false);
    }

    Projections.JobGetView act(JsonNode input, Consumer<String> enqueue) {
        Fields.shape(input, "jobId", "expectedRevision", "requestId", "operation", "evidenceDigest");
        DomainInput.revision(input, row.revision());
        access.require(actor, "jobs.submit");
        access.require(actor, "models.use");
        String op = Fields.choice(input, "operation", "approve", "generate", "rebuild");
        var current = view();
        var missing = current.path("missing");
        String digest = current.path("evidenceDigest").textValue();
        if (!Fields.id(input, "evidenceDigest").equals(digest)) throw new Failure(409, "INTAKE_SOURCE_CHANGED");
        sufficient("waiting".equals(row.state()));
        changed(
                jobsStore.write(
                        new JobsStore.JobCommand(
                                actor.tenant(),
                                job,
                                Fields.id(input, "requestId"),
                                "intake." + op,
                                actor.actor(),
                                row.revision(),
                                System.currentTimeMillis())));
        if ("approve".equals(op)) {
            sufficient("review".equals(phase) && missing.isEmpty());
            change("approved", digest);
            return events.transition(row, row.attempt_id(), "waiting", false);
        }
        if ("generate".equals(op)) {
            sufficient("approved".equals(phase) && missing.isEmpty());
            change("report", digest);
        } else {
            sufficient(Set.of("review", "incomplete").contains(phase) && !missing.isEmpty());
            boolean last = missing.path(missing.size() - 1).intValue() == 13;
            change(!last ? "first" : missing.size() == 1 ? "last" : "both", null);
        }
        changed(
                jobsStore.write(
                        new JobsStore.JobEndWait(System.currentTimeMillis(), actor.tenant(), job)));
        return queue(enqueue);
    }

    void complete(String answer, Consumer<String> enqueue) {
        String step = "report".equals(phase) ? "intake-report" : "last".equals(phase) ? "intake-last" : "intake-first";
        String attempt = row.attempt_id();
        String tenant = actor.tenant();
        var saved = jobsStore.read(new JobsStore.JobStepInfo(tenant, job, step));
        if (saved == null)
            changed(jobsStore.write(new JobsStore.JobStep(tenant, job, step, "intake", "open")));
        changed(
                jobsStore.write(
                        new JobsStore.JobChangeStep(
                                "job-" + attempt,
                                Secrets.hash(answer),
                                "saved",
                                tenant,
                                job,
                                step,
                                saved == null ? 1 : saved.revision(),
                                saved == null ? null : saved.call_id())));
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
        changed(
                jobsStore.write(
                        new JobsStore.JobReceipt(
                                tenant,
                                attempt,
                                Secrets.hash(answer),
                                System.currentTimeMillis())));
        if ("both".equals(phase)) {
            change("last", null);
            queue(enqueue);
            return;
        }
        String status = "report".equals(phase) ? "incomplete" : "review";
        change(status, null);
        changed(jobsStore.write(new JobsStore.JobStep(tenant, job, attempt, "intake", "waiting")));
        changed(
                jobsStore.write(
                        new JobsStore.JobWait(
                                tenant, job, attempt, System.currentTimeMillis(), status)));
        events.transition(row, attempt, "waiting", false);
    }
}
