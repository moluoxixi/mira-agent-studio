package io.mira.platform.governance;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.only;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.jobs.Jobs;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.HashMap;
import java.util.Map;

final class GovernanceQuality {
    private final GovernanceStore governanceStore;

    private record Evidence(VerificationTable table, String source, String answer) {}
    private final Database db;
    private final Access access;
    private final Jobs jobs;

    GovernanceQuality(Database db, Access access, Jobs jobs) {
        this.db = db;
        this.governanceStore = new GovernanceStore(this.db);
        this.access = access;
        this.jobs = jobs;
    }

    Object handle(Actor actor, String operation, JsonNode input) {
        if ("quality.list".equals(operation) || "verification.progress".equals(operation)
                || "verification.batches".equals(operation)) {
            return db.transaction(
                    () -> {
                        access.require(actor, operation);
                        if ("verification.batches".equals(operation)) {
                            if (input.has("view")) return preview(actor, input);
                            Fields.shape(input, "jobId");
                            String job = Fields.id(input, "jobId");
                            var current = jobs.requireJob(actor, job);
                            var result = object();
                            var material = jobs.material(actor, job);
                            var tables = result.putArray("tables");
                            VerificationTable.tables(Fields.string(material, "text"))
                                    .forEach(tables::add);
                            var files = result.putArray("files");
                            for (var file : material.path("files")) {
                                if (!file.hasNonNull("text")) continue;
                                var names =
                                        files.addObject()
                                                .put("fileId", Fields.id(file, "fileId"))
                                                .put("name", Fields.string(file, "name"))
                                                .putArray("tables");
                                VerificationTable.tables(Fields.string(file, "text"))
                                        .forEach(names::add);
                            }
                            var items = result.putArray("items");
                            for (var row :
                                    governanceStore.list(
                                            new GovernanceStore.VerificationBatches(
                                                    actor.tenant(),
                                                    job,
                                                    actor.actor(),
                                                    current.attempt_id())))
                                items.addObject()
                                        .put("batchId", row.batchId())
                                        .put("table", row.sheet())
                                        .put("fileId", row.fileId())
                                        .put("totalRows", row.totalRows())
                                        .put("nextRow", row.nextRow())
                                        .put("lastRow", row.lastRow())
                                        .put("createdMs", row.createdMs());
                            return result;
                        }
                        if ("quality.list".equals(operation)) {
                            Fields.shape(input, "jobId");
                            String job = Fields.id(input, "jobId");
                            jobs.requireJob(actor, job);
                            return Map.of(
                                    "items",
                                    governanceStore.list(
                                            new GovernanceStore.QualityList(
                                                    actor.tenant(), job, actor.actor())));
                        }
                        only(input, "batchId", "after");
                        var batch = batch(actor, input);
                        var evidence = current(actor, batch);
                        long after =
                                input.has("after") ? Fields.nonNegativeInteger(input, "after") : 0;
                        var result = status(batch, evidence.table());
                        result.put(
                                "items",
                                governanceStore.list(
                                        new GovernanceStore.VerificationRows(
                                                actor.tenant(), batch.batch_id(), after)));
                        return result;
                    });
        }
        return access.command(actor, operation, operation, input, receipt -> {
            if ("verification.start".equals(operation)) current(actor, batch(actor, receipt));
            else if (input.has("batchId")) current(actor, batch(actor, input));
            else if (input.has("caseId")) readCase(actor, input);
            else verifyAttempt(actor, Fields.id(input, "jobId"), Fields.id(input, "attemptId"));
        }, () -> switch (operation) {
            case "quality.submit" -> submit(actor, input);
            case "quality.review", "quality.retest" -> assess(actor, operation, input);
            case "verification.start" -> start(actor, input);
            case "verification.resume", "verification.correct" -> resume(actor, operation, input);
            default -> throw Failure.invisible();
        });
    }

    private Projections.JobGetView verifyAttempt(Actor actor, String job, String attempt) {
        var row = jobs.requireJob(actor, job);
        if (!attempt.equals(row.attempt_id()) || !"succeeded".equals(row.state()))
            throw Failure.mismatch();
        return row;
    }

    private Object submit(Actor actor, JsonNode input) {
        only(input, "requestId", "jobId", "attemptId", "category", "comment");
        String job = Fields.id(input, "jobId");
        String attempt = Fields.id(input, "attemptId");
        var row = verifyAttempt(actor, job, attempt);
        String category = choice(input, "category", "incorrect", "incomplete", "unclear", "helpful");
        String comment = input.has("comment") ? DomainInput.text(input, "comment", 2000) : "";
        var body = object().put("comment", comment).put("answerDigest", Secrets.digest(jobs.answer(actor, job)));
        String ref = access.putContent(actor, "quality.feedback", body);
        String feedback = Database.id();
        String id = Database.id();
        changed(
                governanceStore.write(
                        new GovernanceStore.QualityFeedback(
                                actor.tenant(),
                                feedback,
                                job,
                                attempt,
                                actor.actor(),
                                category,
                                ref,
                                System.currentTimeMillis())));
        changed(
                governanceStore.write(
                        new GovernanceStore.QualityOpen(
                                actor.tenant(),
                                id,
                                feedback,
                                row.agent_id(),
                                row.version(),
                                row.basis_id())));
        return Map.of("caseId", id, "state", "open", "revision", 1);
    }

    private GovernanceStore.QualityCaseView readCase(Actor actor, JsonNode input) {
        var row =
                found(
                        governanceStore.read(
                                new GovernanceStore.QualityCase(
                                        actor.tenant(), Fields.id(input, "caseId"))));
        verifyAttempt(actor, row.job_id(), row.attempt_id());
        return row;
    }

    private Object assess(Actor actor, String operation, JsonNode input) {
        var row = readCase(actor, input);
        String id = row.case_id();
        long revision = row.revision();
        if (revision != Fields.positive(input, "expectedRevision")) throw conflict();
        boolean retest = "quality.retest".equals(operation);
        String decision;
        Long score = null;
        String sample = null;
        if (retest) {
            only(input, "requestId", "caseId", "expectedRevision", "rule");
            if (!"confirmed".equals(row.state())) throw conflict();
            decision = "sample_created";
            var evidence = GovernanceRetest.synthetic(input, row.category());
            sample = access.putContent(actor, "quality.synthetic", evidence);
        } else {
            Fields.shape(input, "requestId", "caseId", "expectedRevision", "decision", "score");
            if (!"open".equals(row.state())) throw conflict();
            decision = choice(input, "decision", "confirmed", "disputed", "insufficient");
            score = Fields.nonNegativeInteger(input, "score");
            if (score > 100) throw Failure.invalid();
        }
        changed(
                governanceStore.write(
                        new GovernanceStore.QualityRevise(decision, actor.tenant(), id, revision)));
        changed(
                governanceStore.write(
                        new GovernanceStore.QualityAssess(
                                actor.tenant(),
                                id,
                                revision + 1,
                                actor.actor(),
                                decision,
                                score,
                                sample,
                                System.currentTimeMillis())));
        var result = object().put("caseId", id).put("revision", revision + 1).put("state", decision);
        if (retest) result.put("scope", "synthetic").put("sampleId", sample).put("modelAuthorized", false);
        return result;
    }

    private Evidence evidence(Actor actor, String job, String attempt, String fileId, String table) {
        verifyAttempt(actor, job, attempt);
        var material = jobs.material(actor, job);
        String source = Fields.string(material, "text");
        String digest = Secrets.hash(source);
        if (fileId != null) {
            JsonNode selected = null;
            for (var file : material.path("files")) if (fileId.equals(file.path("fileId").textValue())) selected = file;
            if (selected == null || !selected.hasNonNull("text")) throw Failure.invisible();
            source = Fields.string(selected, "text");
            digest = Secrets.hash(Fields.string(selected, "digest"), Secrets.hash(source));
        }
        var answer = jobs.answer(actor, job);
        if (!attempt.equals(answer.path("attemptId").textValue())) throw Failure.mismatch();
        return new Evidence(VerificationTable.open(source, Fields.string(answer, "text"), table),
                digest, Secrets.digest(answer));
    }

    private Evidence current(Actor actor, GovernanceStore.VerificationGetView batch) {
        var evidence =
                evidence(actor, batch.job_id(), batch.attempt_id(), batch.file_id(), batch.sheet());
        if (!evidence.source().equals(batch.source_digest())
                || !evidence.answer().equals(batch.answer_digest())
                || !"rows-v1".equals(batch.rule_version())) throw Failure.mismatch();
        return evidence;
    }

    private Object preview(Actor actor, JsonNode input) {
        access.require(actor, "verification.start");
        access.require(actor, "verification.progress");
        only(input, "view", "jobId", "attemptId", "fileId", "table");
        choice(input, "view", "preview");
        String job = Fields.id(input, "jobId");
        String attempt = Fields.id(input, "attemptId");
        String file = input.has("fileId") ? Fields.id(input, "fileId") : null;
        String sheet = DomainInput.text(input, "table", 128);
        var table = evidence(actor, job, attempt, file, sheet).table();
        var result = new HashMap<>(table.preview());
        result.put("jobId", job);
        result.put("attemptId", attempt);
        if (file != null) result.put("fileId", file);
        result.put("table", sheet);
        return result;
    }

    private Object start(Actor actor, JsonNode in) {
        only(in, "requestId", "jobId", "attemptId", "fileId", "ruleVersion", "table", "fromRow", "toRow", "batchSize");
        String job = Fields.id(in, "jobId");
        String attempt = Fields.id(in, "attemptId");
        String file = in.has("fileId") ? Fields.id(in, "fileId") : null;
        String sheet = in.has("table") ? DomainInput.text(in, "table", 128) : "Sheet1";
        String rule = choice(in, "ruleVersion", "rows-v1");
        var evidence = evidence(actor, job, attempt, file, sheet);
        long first = in.has("fromRow") ? Fields.positive(in, "fromRow") : 1;
        long last = in.has("toRow") ? Fields.positive(in, "toRow") : evidence.table().size();
        if (first > last || last > evidence.table().size()) throw Failure.invalid();
        String id = Database.id();
        changed(
                governanceStore.write(
                        new GovernanceStore.VerificationStart(
                                actor.tenant(),
                                id,
                                job,
                                attempt,
                                actor.actor(),
                                file,
                                evidence.source(),
                                evidence.answer(),
                                sheet,
                                rule,
                                first,
                                last,
                                first,
                                evidence.table().size(),
                                System.currentTimeMillis())));
        return run(
                actor,
                in,
                governanceStore.read(
                        new GovernanceStore.VerificationGet(actor.tenant(), id, actor.actor())),
                evidence.table());
    }

    private GovernanceStore.VerificationGetView batch(Actor actor, JsonNode input) {
        return found(
                governanceStore.read(
                        new GovernanceStore.VerificationGet(
                                actor.tenant(), Fields.id(input, "batchId"), actor.actor())));
    }

    private Object resume(Actor actor, String operation, JsonNode input) {
        var batch = batch(actor, input);
        var table = current(actor, batch).table();
        long revision = batch.revision();
        if (revision != Fields.positive(input, "expectedRevision")) throw conflict();
        if ("verification.resume".equals(operation)) {
            only(input, "requestId", "batchId", "expectedRevision", "batchSize");
            return run(actor, input, batch, table);
        }
        Fields.shape(input, "requestId", "batchId", "expectedRevision", "dataRow");
        long data = Fields.positive(input, "dataRow");
        if (data < batch.first_row() || data >= batch.next_row()) throw conflict();
        var fields = table.correction((int) data);
        var correction = object();
        fields.forEach(correction::put);
        String ref = access.putContent(actor, "verification.correction", correction);
        changed(
                governanceStore.write(
                        new GovernanceStore.VerificationFact(
                                actor.tenant(),
                                batch.batch_id(),
                                data,
                                table.check((int) data).sourceRow(),
                                2,
                                "corrected",
                                "authorized_correction",
                                ref,
                                System.currentTimeMillis())));
        advance(batch, batch.next_row());
        return Map.of("dataRow", data, "revision", revision + 1, "fields", fields);
    }

    private Object run(
            Actor actor,
            JsonNode input,
            GovernanceStore.VerificationGetView batch,
            VerificationTable table) {
        long size = input.has("batchSize") ? Fields.positive(input, "batchSize") : 20;
        if (size > 1000) throw Failure.invalid();
        int first = (int) batch.next_row();
        int last = (int) Math.min(first + size - 1, batch.last_row());
        if (first > last) throw conflict();
        for (int row = first; row <= last; row++) {
            var fact = table.check(row);
            changed(
                    governanceStore.write(
                            new GovernanceStore.VerificationFact(
                                    actor.tenant(),
                                    batch.batch_id(),
                                    row,
                                    fact.sourceRow(),
                                    1,
                                    fact.state(),
                                    fact.reason(),
                                    null,
                                    System.currentTimeMillis())));
        }
        advance(batch, last + 1L);
        return status(
                governanceStore.read(
                        new GovernanceStore.VerificationGet(
                                actor.tenant(), batch.batch_id(), actor.actor())),
                table);
    }

    private void advance(GovernanceStore.VerificationGetView batch, long next) {
        changed(
                governanceStore.write(
                        new GovernanceStore.VerificationAdvance(
                                next,
                                batch.tenant_id(),
                                batch.batch_id(),
                                batch.revision(),
                                batch.next_row())));
    }

    private Map<String, Object> status(
            GovernanceStore.VerificationGetView batch, VerificationTable table) {
        var output = new HashMap<String, Object>();
        String id = batch.batch_id();
        long first = batch.first_row();
        long next = batch.next_row();
        long last = batch.last_row();
        long total = batch.total_rows();
        long remaining = last - next + 1;
        output.put("batchId", id);
        output.put("table", batch.sheet());
        if (batch.file_id() != null) output.put("fileId", batch.file_id());
        output.put("firstRow", first);
        output.put("lastRow", last);
        output.put("revision", batch.revision());
        output.put("processed", next - first);
        output.put("remaining", remaining);
        output.put("totalRows", total);
        output.put("complete", remaining == 0);
        if (remaining > 0) output.put("pending", Map.of("first", next, "last", last));
        var counts = new HashMap<String, Long>();
        for (var row :
                governanceStore.list(new GovernanceStore.VerificationCounts(batch.tenant_id(), id)))
            counts.put(row.state(), row.total());
        output.put("counts", counts);
        boolean whole = first == 1 && last == total && remaining == 0;
        long extra = whole ? table.extraAnswerRows() : 0;
        if (whole) output.put("extraAnswerRows", extra);
        output.put("passed", whole && extra == 0 && counts.getOrDefault("confirmed", 0L) == total);
        return output;
    }
}
