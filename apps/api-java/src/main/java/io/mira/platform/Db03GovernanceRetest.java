package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;
import io.mira.platform.Db03Jobs.QualityTarget;

import java.util.List;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.choice;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;

/** A synthetic check is evidence for one rule only. It never authorizes a release. */
final class Db03GovernanceRetest {
    private record Check(Row source, ObjectNode sample, QualityTarget target, long grant) {}
    private record Prepared(Row run, ObjectNode sample, QualityTarget target) {}

    private final Database db;
    private final Db03Access access;
    private final Db03Jobs jobs;
    private final Db03Model models;

    Db03GovernanceRetest(Database db, Db03Access access, Db03Jobs jobs, Db03Model models) {
        this.db = db;
        this.access = access;
        this.jobs = jobs;
        this.models = models;
    }

    static ObjectNode synthetic(JsonNode input, String category) {
        String rule = input.has("rule") ? choice(input, "rule", "receipt-v1", "citation-v1") : "receipt-v1";
        boolean citation = "citation-v1".equals(rule);
        return object().put("scope", "synthetic").put("category", category).put("rule", rule)
                .put("modelAuthorized", false)
                .put("question", citation ? "合成制度 A 第 3 条规定须两人核对。仅回答核对人数和条款出处。"
                        : "样例单据显示已受理，是否可判定已办成？")
                .put("expected", citation ? "两人，制度 A 第 3 条" : "只能判定已受理");
    }

    private Row source(Db03Actor actor, String caseId) {
        var row = found(db.one("quality.evaluation", actor.tenant(), caseId));
        String job = row.text("job_id");
        var original = jobs.requireJob(actor, job);
        if (!actor.actor().equals(row.text("actor")) || !"succeeded".equals(original.text("state"))
                || !row.text("attempt_id").equals(original.text("attempt_id"))
                || row.number("version") != original.number("version")
                || !row.text("basis_id").equals(original.text("basis_id"))) throw Failure.mismatch();
        var feedback = access.content(actor, "quality.feedback", row.text("content_id"));
        if (!Db03Access.digest(jobs.answer(actor, job)).equals(feedback.path("answerDigest").asText()))
            throw Failure.mismatch();
        return row;
    }

    private ObjectNode sample(Db03Actor actor, Row row) {
        if (!"sample_created".equals(row.text("state")) || row.text("sample_ref") == null) throw conflict();
        var source = access.content(actor, "quality.synthetic", row.text("sample_ref"));
        var expected = synthetic(source, row.text("category"));
        if (!source.equals(expected)) throw Failure.mismatch();
        return expected;
    }

    Object history(Db03Actor actor, JsonNode input) {
        return db.transaction(() -> {
            access.require(actor, "quality.history");
            Fields.shape(input, "caseId");
            String caseId = Fields.id(input, "caseId");
            var row = source(actor, caseId);
            var result = object().put("caseId", caseId).put("originalVersion", row.number("version"))
                    .put("attemptId", row.text("attempt_id")).put("basisId", row.text("basis_id"))
                    .put("state", row.text("state")).put("revision", row.number("revision"))
                    .put("decision", row.text("decision")).put("promotable", false);
            if (row.fields().get("score") != null) result.put("score", row.number("score"));
            else result.putNull("score");
            var runs = result.putArray("runs");
            if (row.text("sample_ref") == null) return result;
            var sample = sample(actor, row);
            result.put("rule", sample.path("rule").asText()).put("question", sample.path("question").asText())
                    .put("expected", sample.path("expected").asText());
            for (var run : db.all("quality.runs", actor.tenant(), caseId)) {
                var target = jobs.requireJob(actor, run.text("target_job_id"));
                if (!target.text("attempt_id").equals(run.text("target_attempt_id"))
                        || target.number("version") != run.number("version")) throw Failure.mismatch();
                var item = runs.addObject().put("version", run.number("version")).put("state", run.text("state"))
                        .put("modelId", run.text("model_id")).put("modelVersion", run.number("model_ver"))
                        .put("environmentId", run.text("environment_id")).put("environmentRevision", run.number("environment_rev"))
                        .put("createdMs", run.number("created_ms"));
                if ("pending".equals(run.text("state"))) {
                    current(actor, caseId, run.text("target_job_id"), run.number("version"));
                    item.put("targetJobId", run.text("target_job_id"));
                }
            }
            return result;
        });
    }

    private Check authorized(Db03Actor actor, String caseId, String job) {
        for (String permission : List.of("quality.run", "quality.retest", "agents.trial", "models.use"))
            access.require(actor, permission);
        var source = source(actor, caseId);
        var sample = sample(actor, source);
        var target = jobs.quality(actor, job);
        if (!target.agentId().equals(source.text("agent_id"))) throw Failure.forbidden();
        long grant = models.authorize(actor, target.model(), "quality").revision();
        return new Check(source, sample, target, grant);
    }

    private ObjectNode plan(Db03Actor actor, String caseId, String job, long revision) {
        String tenant = actor.tenant();
        var check = authorized(actor, caseId, job);
        var row = check.source();
        var target = check.target();
        if (revision != row.number("revision") || revision >= 103) throw conflict();
        var previous = db.one("quality.runForVersion", tenant, caseId, target.version());
        if (previous != null) {
            if (!"pending".equals(previous.text("state")) || !job.equals(previous.text("target_job_id")))
                throw conflict();
            return object().put("version", target.version());
        }
        changed(db.update("quality.plan", tenant, caseId, revision + 1, Database.id(), actor.actor(),
                row.text("sample_ref"), check.sample().path("rule").asText(), job, target.attemptId(),
                target.agentId(), target.version(), target.digest(), target.environmentId(),
                target.environmentRevision(), target.model().id(), target.model().version(), check.grant(),
                System.currentTimeMillis()));
        changed(db.update("quality.revise", "sample_created", tenant, caseId, revision));
        return object().put("version", target.version());
    }

    private Prepared current(Db03Actor actor, String caseId, String job, long version) {
        var check = authorized(actor, caseId, job);
        var target = check.target();
        var run = found(db.one("quality.runForVersion", actor.tenant(), caseId, version));
        if (!run.text("operator").equals(actor.actor()) || !run.text("target_job_id").equals(job)
                || !run.text("target_attempt_id").equals(target.attemptId())
                || !run.text("sample_ref").equals(check.source().text("sample_ref"))
                || !run.text("rule").equals(check.sample().path("rule").asText())
                || !run.text("release_digest").equals(target.digest())
                || !run.text("environment_id").equals(target.environmentId())
                || run.number("environment_rev") != target.environmentRevision()
                || !run.text("model_id").equals(target.model().id())
                || run.number("model_ver") != target.model().version() || run.number("grant_rev") != check.grant()
                || target.version() != version) throw Failure.mismatch();
        return new Prepared(run, check.sample(), target);
    }

    Object run(Db03Actor actor, JsonNode input) {
        Fields.shape(input, "requestId", "caseId", "targetJobId", "expectedRevision");
        String caseId = Fields.id(input, "caseId");
        String job = Fields.id(input, "targetJobId");
        var receipt = (JsonNode) access.command(actor, "quality.run", input,
                () -> plan(actor, caseId, job, Fields.positive(input, "expectedRevision")));
        long version = Fields.positive(receipt, "version");
        var prepared = db.transaction(() -> current(actor, caseId, job, version));
        var run = prepared.run();
        var result = object().put("caseId", caseId).put("revision", run.number("revision")).put("version", version)
                .put("sampleId", run.text("sample_ref")).put("promotable", false);
        if (!"pending".equals(run.text("state"))) return result.put("state", run.text("state"));
        String answer = models.generate(actor, run.text("origin_key"), "quality", prepared.target().model(),
                prepared.target().prompt() + "\n\n" + prepared.sample().path("question").asText(),
                () -> current(actor, caseId, job, version));
        String state = answer.strip().equals(prepared.sample().path("expected").asText()) ? "matched" : "deviation";
        return db.transaction(() -> {
            var latest = current(actor, caseId, job, version).run();
            if ("pending".equals(latest.text("state")))
                changed(db.update("quality.complete", state, System.currentTimeMillis(), actor.tenant(), caseId,
                        run.number("revision")));
            else if (!latest.text("state").equals(state)) throw Failure.mismatch();
            return result.put("state", state);
        });
    }
}
