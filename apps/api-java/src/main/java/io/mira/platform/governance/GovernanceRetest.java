package io.mira.platform.governance;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.Fields.choice;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.jobs.Jobs;
import io.mira.platform.jobs.Jobs.QualityTarget;
import io.mira.platform.model.ModelService;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.List;

/** A synthetic check is evidence for one rule only. It never authorizes a release. */
final class GovernanceRetest {
    private final GovernanceStore governanceStore;

    private record Check(
            GovernanceStore.QualityEvaluationView source,
            ObjectNode sample,
            QualityTarget target,
            long grant) {}

    private record Prepared(
            GovernanceStore.QualityRunForVersionView run,
            ObjectNode sample,
            QualityTarget target) {}

    private final Database db;
    private final Access access;
    private final Jobs jobs;
    private final ModelService models;

    GovernanceRetest(Database db, Access access, Jobs jobs, ModelService models) {
        this.db = db;
        this.governanceStore = new GovernanceStore(this.db);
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

    private GovernanceStore.QualityEvaluationView source(Actor actor, String caseId) {
        var row =
                found(
                        governanceStore.read(
                                new GovernanceStore.QualityEvaluation(actor.tenant(), caseId)));
        String job = row.job_id();
        var original = jobs.requireJob(actor, job);
        if (!actor.actor().equals(row.actor())
                || !"succeeded".equals(original.state())
                || !row.attempt_id().equals(original.attempt_id())
                || row.version() != original.version()
                || !row.basis_id().equals(original.basis_id())) throw Failure.mismatch();
        var feedback = access.content(actor, "quality.feedback", row.content_id());
        if (!Secrets.digest(jobs.answer(actor, job)).equals(feedback.path("answerDigest").asText()))
            throw Failure.mismatch();
        return row;
    }

    private ObjectNode sample(Actor actor, GovernanceStore.QualityEvaluationView row) {
        if (!"sample_created".equals(row.state()) || row.sample_ref() == null) throw conflict();
        var source = access.content(actor, "quality.synthetic", row.sample_ref());
        var expected = synthetic(source, row.category());
        if (!source.equals(expected)) throw Failure.mismatch();
        return expected;
    }

    Object history(Actor actor, JsonNode input) {
        return db.transaction(
                () -> {
                    access.require(actor, "quality.history");
                    Fields.shape(input, "caseId");
                    String caseId = Fields.id(input, "caseId");
                    var row = source(actor, caseId);
                    var result =
                            object().put("caseId", caseId)
                                    .put("originalVersion", row.version())
                                    .put("attemptId", row.attempt_id())
                                    .put("basisId", row.basis_id())
                                    .put("state", row.state())
                                    .put("revision", row.revision())
                                    .put("decision", row.decision())
                                    .put("promotable", false);
                    if (row.score() != null) result.put("score", row.score());
                    else result.putNull("score");
                    var runs = result.putArray("runs");
                    if (row.sample_ref() == null) return result;
                    var sample = sample(actor, row);
                    result.put("rule", sample.path("rule").asText())
                            .put("question", sample.path("question").asText())
                            .put("expected", sample.path("expected").asText());
                    for (var run :
                            governanceStore.list(
                                    new GovernanceStore.QualityRuns(actor.tenant(), caseId))) {
                        var target = jobs.requireJob(actor, run.target_job_id());
                        if (!target.attempt_id().equals(run.target_attempt_id())
                                || target.version() != run.version()) throw Failure.mismatch();
                        var item =
                                runs.addObject()
                                        .put("version", run.version())
                                        .put("state", run.state())
                                        .put("modelId", run.model_id())
                                        .put("modelVersion", run.model_ver())
                                        .put("environmentId", run.environment_id())
                                        .put("environmentRevision", run.environment_rev())
                                        .put("createdMs", run.created_ms());
                        if ("pending".equals(run.state())) {
                            current(actor, caseId, run.target_job_id(), run.version());
                            item.put("targetJobId", run.target_job_id());
                        }
                    }
                    return result;
                });
    }

    private Check authorized(Actor actor, String caseId, String job) {
        for (String permission : List.of("quality.run", "quality.retest", "agents.trial", "models.use"))
            access.require(actor, permission);
        var source = source(actor, caseId);
        var sample = sample(actor, source);
        var target = jobs.quality(actor, job);
        if (!target.agentId().equals(source.agent_id())) throw Failure.forbidden();
        long grant = models.authorize(actor, target.model(), "quality").revision();
        return new Check(source, sample, target, grant);
    }

    private ObjectNode plan(Actor actor, String caseId, String job, long revision) {
        String tenant = actor.tenant();
        var check = authorized(actor, caseId, job);
        var row = check.source();
        var target = check.target();
        if (revision != row.revision() || revision >= 103) throw conflict();
        var previous =
                governanceStore.read(
                        new GovernanceStore.QualityRunForVersion(tenant, caseId, target.version()));
        if (previous != null) {
            if (!"pending".equals(previous.state()) || !job.equals(previous.target_job_id()))
                throw conflict();
            return object().put("version", target.version());
        }
        changed(
                governanceStore.write(
                        new GovernanceStore.QualityPlan(
                                tenant,
                                caseId,
                                revision + 1,
                                Database.id(),
                                actor.actor(),
                                row.sample_ref(),
                                check.sample().path("rule").asText(),
                                job,
                                target.attemptId(),
                                target.agentId(),
                                target.version(),
                                target.digest(),
                                target.environmentId(),
                                target.environmentRevision(),
                                target.model().id(),
                                target.model().version(),
                                check.grant(),
                                System.currentTimeMillis())));
        changed(
                governanceStore.write(
                        new GovernanceStore.QualityRevise(
                                "sample_created", tenant, caseId, revision)));
        return object().put("version", target.version());
    }

    private Prepared current(Actor actor, String caseId, String job, long version) {
        var check = authorized(actor, caseId, job);
        var target = check.target();
        var run =
                found(
                        governanceStore.read(
                                new GovernanceStore.QualityRunForVersion(
                                        actor.tenant(), caseId, version)));
        if (!run.operator().equals(actor.actor())
                || !run.target_job_id().equals(job)
                || !run.target_attempt_id().equals(target.attemptId())
                || !run.sample_ref().equals(check.source().sample_ref())
                || !run.rule().equals(check.sample().path("rule").asText())
                || !run.release_digest().equals(target.digest())
                || !run.environment_id().equals(target.environmentId())
                || run.environment_rev() != target.environmentRevision()
                || !run.model_id().equals(target.model().id())
                || run.model_ver() != target.model().version()
                || run.grant_rev() != check.grant()
                || target.version() != version) throw Failure.mismatch();
        return new Prepared(run, check.sample(), target);
    }

    Object run(Actor actor, JsonNode input) {
        Fields.shape(input, "requestId", "caseId", "targetJobId", "expectedRevision");
        String caseId = Fields.id(input, "caseId");
        String job = Fields.id(input, "targetJobId");
        var receipt = (JsonNode) access.command(actor, "quality.run", input,
                () -> plan(actor, caseId, job, Fields.positive(input, "expectedRevision")));
        long version = Fields.positive(receipt, "version");
        var prepared = db.transaction(() -> current(actor, caseId, job, version));
        var run = prepared.run();
        var result =
                object().put("caseId", caseId)
                        .put("revision", run.revision())
                        .put("version", version)
                        .put("sampleId", run.sample_ref())
                        .put("promotable", false);
        if (!"pending".equals(run.state())) return result.put("state", run.state());
        String answer =
                models.generate(
                        actor,
                        run.origin_key(),
                        "quality",
                        prepared.target().model(),
                        prepared.target().prompt()
                                + "\n\n"
                                + prepared.sample().path("question").asText(),
                        () -> current(actor, caseId, job, version));
        String state = answer.strip().equals(prepared.sample().path("expected").asText()) ? "matched" : "deviation";
        return db.transaction(
                () -> {
                    var latest = current(actor, caseId, job, version).run();
                    if ("pending".equals(latest.state()))
                        changed(
                                governanceStore.write(
                                        new GovernanceStore.QualityComplete(
                                                state,
                                                System.currentTimeMillis(),
                                                actor.tenant(),
                                                caseId,
                                                run.revision())));
                    else if (!latest.state().equals(state)) throw Failure.mismatch();
                    return result.put("state", state);
                });
    }
}
