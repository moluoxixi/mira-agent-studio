package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.protocol.Fields.choice;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.agents.ToolBinding;
import io.mira.platform.assets.PlainText;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;

final class Db03Releases {
    private static final String AGENTS_TRIAL = "agents.trial";
    private static final String AGENTS_DECIDE = "agents.decide";
    static final Map<String, Set<String>> ROUTES = Map.of("agents", Set.of(
            "trial", "readiness", "submit", "decide", "publish", "cancel", "reviewList", "withdraw"));
    private static final long MAX_AGE = 86400000L;
    private final Database db;
    private final Db03Access access;
    private final Db03Agents agents;
    private final AgentContent assets;
    private final Db03Collaborators collaborators;
    private final Db03Runtime runtime;
    private final Db03Model models;
    private final Map<String, Boolean> requirements = new HashMap<>();

    interface Delivery {
        void started(String run, String mode);
        void snapshot(String text);
        boolean received(String answer);
    }

    @FunctionalInterface
    interface TrialCall {
        Object execute(Delivery delivery);
    }

    Db03Releases(Database db, Db03Access access, Db03Agents agents, Db03Runtime runtime,
            Db03Model models, AgentContent assets, Db03Collaborators collaborators) {
        this.db = db;
        this.access = access;
        this.agents = agents;
        this.assets = assets;
        this.collaborators = collaborators;
        this.runtime = runtime;
        this.models = models;
        for (var tenant : access.config().tenants())
            requirements.put(Fields.id(tenant, "tenant"), !tenant.has("requireTests") || Fields.bool(tenant, "requireTests"));
        // A previous process cannot still own the editor connection.
        for (var tenant : requirements.keySet()) {
            for (var row : db.release.list(new ReleaseStore.AgentInterrupted(tenant))) {
                var owner = new Db03Actor(tenant, row.actor(), row.space_id(), "", 0, false);
                db.transaction(
                        () -> {
                            finish(owner, row.run_id(), row.allocation_id(), "failed", null, null);
                            return null;
                        });
            }
        }
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        space(a);
        if ("agents.readiness".equals(op)) {
            Fields.shape(in, "agentId", "draftId", "expectedRevision");
            agents.refreshTools(a, op, in);
            return db.transaction(
                    () -> {
                        access.require(a, "agents.submit");
                        String id = Fields.id(in, "agentId");
                        var row = agents.draft(a, id, Fields.id(in, "draftId"));
                        revision(in, row.draft_rev());
                        var samples = agents.samples(a, id, row.author());
                        var config = assets.config(a, row);
                        String evidence = agents.evidence(a, row, config, samples.revision());
                        var status = check(a, row, samples, config, evidence);
                        var pending = inProgress(a, row, evidence);
                        if (pending != null)
                            status.set(
                                    "review",
                                    summary(
                                            found(
                                                    db.release.read(
                                                            new ReleaseStore.AgentCandidate(
                                                                    a.tenant(),
                                                                    a.space(),
                                                                    pending.review_id())))));
                        return status;
                    });
        }
        if (AGENTS_TRIAL.equals(op) && !in.has("lookupOnly")
                || Set.of("agents.submit", "agents.publish").contains(op)
                || AGENTS_DECIDE.equals(op) && "approved".equals(in.path("decision").textValue()))
            agents.refreshTools(a, op, in);
        return switch (op) {
            case AGENTS_TRIAL -> trial(a, in);
            case "agents.reviewList" ->
                    db.transaction(
                            () -> {
                                Fields.shape(in);
                                access.require(a, op);
                                return Map.of(
                                        "items",
                                        db
                                                .release
                                                .list(
                                                        new ReleaseStore.AgentCandidates(
                                                                a.tenant(), a.space()))
                                                .stream()
                                                .map(row -> panel(a, row))
                                                .toList());
                            });
            default ->
                    access.command(
                            a,
                            op,
                            in,
                            () ->
                                    switch (op) {
                                        case "agents.submit" -> submit(a, in);
                                        case AGENTS_DECIDE, "agents.publish", "agents.cancel" ->
                                                review(a, op, in);
                                        case "agents.withdraw" -> {
                                            write(in, "agentId");
                                            String agent = Fields.id(in, "agentId");
                                            agents.ownSpace(a, agent);
                                            long version = Fields.positive(in, "expectedRevision");
                                            changed(
                                                    db.release.write(
                                                            new ReleaseStore.AgentWithdraw(
                                                                    System.currentTimeMillis(),
                                                                    a.tenant(),
                                                                    agent,
                                                                    version)));
                                            CapabilityEvents.withdraw(
                                                    db, access, a, a.space(), "agent", agent,
                                                    version);
                                            yield Map.of(
                                                    "agentId",
                                                    agent,
                                                    "version",
                                                    version,
                                                    "state",
                                                    "withdrawn");
                                        }
                                        default -> throw Failure.invisible();
                                    });
        };
    }

    private record Trial(
            String runId,
            String allocationId,
            String fingerprint,
            String expected,
            String prompt,
            Db03Model.Binding model,
            boolean stream,
            long sampleRevision,
            TrialCheck judge) {}

    private static void checkSamples(JsonNode in, long revision) {
        if (in.has("expectedSampleRevision") && Fields.expected(in, "expectedSampleRevision") != revision)
            throw new Failure(409, "SAMPLE_SET_CHANGED");
    }

    private TrialCall trial(Db03Actor a, JsonNode in) {
        write(
                in,
                "agentId",
                "draftId",
                "question",
                "sampleId",
                "delivery",
                "expectedSampleRevision",
                "lookupOnly");
        if (in.has("sampleId") == in.has("question")) throw Failure.invalid();
        var pending = new AtomicReference<Trial>();
        var command =
                (JsonNode)
                        access.resourceCommand(
                                a,
                                AGENTS_TRIAL,
                                in,
                                () -> {
                                    String agent = Fields.id(in, "agentId");
                                    String draftId = Fields.id(in, "draftId");
                                    var row = agents.draft(a, agent, draftId);
                                    long rev = row.draft_rev();
                                    revision(in, rev);
                                    var config = assets.config(a, row);
                                    String mode =
                                            in.has("delivery")
                                                    ? choice(in, "delivery", "whole", "stream")
                                                    : config.path("delivery").asText();
                                    var samples = agents.samples(a, agent, row.author());
                                    checkSamples(in, samples.revision());
                                    String evidence =
                                            agents.evidence(a, row, config, samples.revision());
                                    String sampleId =
                                            in.has("sampleId") ? Fields.id(in, "sampleId") : "";
                                    var sample =
                                            sampleId.isEmpty() ? null : samples.sample(sampleId);
                                    String question =
                                            sample == null
                                                    ? PlainText.require(
                                                            DomainInput.text(in, "question", 5000),
                                                            5000)
                                                    : sample.path("question").asText();
                                    String fingerprint =
                                            sample == null
                                                    ? Secrets.hash(question)
                                                    : Secrets.digest(sample);
                                    String prompt =
                                            assets.instructions(a, a.space(), config)
                                                    + "\n\n"
                                                    + question;
                                    String run = Database.id();
                                    String environment = Fields.id(config, "environmentId");
                                    long now = System.currentTimeMillis();
                                    long envRev = runtime.requireEnvironment(a, environment);
                                    changed(
                                            db.model.write(
                                                    new ModelStore.TestStart(
                                                            a.tenant(),
                                                            run,
                                                            "candidate",
                                                            draftId,
                                                            rev,
                                                            evidence,
                                                            a.actor(),
                                                            a.space(),
                                                            now)));
                                    changed(
                                            db.release.write(
                                                    new ReleaseStore.AgentTrial(
                                                            a.tenant(),
                                                            run,
                                                            draftId,
                                                            rev,
                                                            samples.revision(),
                                                            sampleId,
                                                            fingerprint,
                                                            mode,
                                                            evidence)));
                                    String allocation =
                                            runtime.isolated(a, run, environment, "trial", agent);
                                    changed(
                                            db.model.write(
                                                    new ModelStore.TestAllocate(
                                                            a.tenant(),
                                                            run,
                                                            allocation,
                                                            environment,
                                                            envRev,
                                                            now)));
                                    pending.set(
                                            new Trial(
                                                    run,
                                                    allocation,
                                                    evidence,
                                                    sample == null
                                                            ? null
                                                            : sample.path("contains").asText(),
                                                    prompt,
                                                    AgentContent.binding(a.space(), agent, config),
                                                    "stream".equals(mode),
                                                    samples.revision(),
                                                    sample != null && sample.has("check")
                                                            ? agents.judge(a, sample, run, config)
                                                            : null));
                                    return object().put("runId", run);
                                });
        return delivery -> {
            if (pending.get() != null) run(a, in, pending.get(), delivery);
            return result(a, in, command.path("runId").asText());
        };
    }

    private Object result(Db03Actor a, JsonNode in, String runId) {
        return db.transaction(
                () -> {
                    access.require(a, AGENTS_TRIAL);
                    var draft = agents.draft(a, Fields.id(in, "agentId"), Fields.id(in, "draftId"));
                    if (in.has("lookupOnly")) {
                        revision(in, draft.draft_rev());
                        checkSamples(
                                in, agents.samples(a, draft.agent_id(), draft.author()).revision());
                    }
                    var row =
                            found(
                                    db.release.read(
                                            new ReleaseStore.AgentResult(
                                                    a.tenant(), runId, a.actor(), a.space())));
                    var response =
                            object().put("runId", row.run_id())
                                    .put("state", row.state())
                                    .put("delivery", row.delivery());
                    if (row.proof_id() != null) {
                        var proof = access.content(a, "test-result", row.proof_id());
                        response.put("answer", proof.path("answer").asText());
                        if (proof.has("report")) response.set("report", proof.path("report"));
                    }
                    return response;
                });
    }

    private void validate(Db03Actor a, JsonNode in, Trial trial, boolean live) {
        access.require(a, AGENTS_TRIAL);
        var row = agents.draft(a, trial.model().agent(), Fields.id(in, "draftId"));
        revision(in, row.draft_rev());
        var samples = agents.samples(a, trial.model().agent(), row.author());
        var active =
                found(
                        db.runtime.read(
                                new RuntimeStore.RuntimeByOwner(
                                        a.tenant(), a.actor(), trial.allocationId())));
        if (active.expires_ms() <= System.currentTimeMillis()
                || active.outcome() != null
                || samples.revision() != trial.sampleRevision()) throw conflict();
        if (live
                && !trial.fingerprint()
                        .equals(agents.evidence(a, row, assets.config(a, row), samples.revision())))
            throw conflict();
    }

    private void refresh(Db03Actor a, JsonNode in, Trial trial) {
        agents.refreshTools(a, AGENTS_TRIAL, in, true);
        db.transaction(
                () -> {
                    validate(a, in, trial, true);
                    return null;
                });
    }

    private void run(Db03Actor a, JsonNode in, Trial trial, Delivery delivery) {
        var judge = trial.judge();
        // A model response may outlast a gateway snapshot. Keep structured output private
        // until live authorization has been established again for the next step.
        Runnable recheck = () -> validate(a, in, trial, judge == null);
        String answer = null;
        String state = "failed";
        try {
            if (delivery != null) delivery.started(trial.runId(), trial.stream() ? "stream" : "whole");
            if (judge != null && judge.ok()) {
                String plan =
                        models.generate(
                                a,
                                Secrets.hash("trial.plan", trial.runId()),
                                "trial",
                                trial.model(),
                                trial.prompt() + judge.planPrompt(),
                                recheck);
                refresh(a, in, trial);
                judge.read(plan);
            }
            String generated = "隔离试跑未通过，请查看核对结果。";
            if (judge == null || judge.ok()) {
                generated =
                        models.generate(
                                a,
                                trial.runId(),
                                "trial",
                                trial.model(),
                                trial.prompt() + (judge == null ? "" : judge.rowsPrompt()),
                                recheck,
                                trial.stream()
                                        ? partial -> {
                                            if (judge == null && delivery != null)
                                                delivery.snapshot(partial);
                                        }
                                        : null);
                if (judge != null) {
                    refresh(a, in, trial);
                    judge.grade(generated);
                    if (trial.stream() && delivery != null) delivery.snapshot(generated);
                }
            }
            if (delivery != null && !delivery.received(generated)) return;
            if (judge != null && delivery != null) refresh(a, in, trial);
            answer = generated;
            if (judge != null
                    ? judge.ok()
                    : trial.expected() == null || answer.contains(trial.expected()))
                state = "verified";
        } catch (Failure failure) {
            if ("DELIVERY_UNKNOWN".equals(failure.code)) state = "unknown";
            else if (failure.status == 401 || failure.status == 403) state = "rejected";
        } finally {
            String result = answer;
            String outcome = state;
            db.transaction(
                    () -> {
                        if (result != null) {
                            try {
                                validate(a, in, trial, true);
                            } catch (Failure stale) {
                                finish(
                                        a,
                                        trial.runId(),
                                        trial.allocationId(),
                                        "rejected",
                                        null,
                                        null);
                                return null;
                            }
                        }
                        finish(a, trial.runId(), trial.allocationId(), outcome, result, judge);
                        return null;
                    });
        }
    }

    private void finish(
            Db03Actor a,
            String run,
            String allocation,
            String state,
            String answer,
            TrialCheck judge) {
        String proof = null;
        if (answer != null) {
            var value = object().put("answer", answer);
            if (judge != null) judge.evidence(value);
            proof = access.putContent(a, "test-result", value);
        }
        long now = System.currentTimeMillis();
        changed(db.model.write(new ModelStore.TestFinish(state, now, proof, a.tenant(), run)));
        changed(db.model.write(new ModelStore.TestRelease(now, a.tenant(), run)));
        runtime.releaseIsolated(a, allocation, "verified".equals(state));
    }

    private boolean verified(
            Db03Actor a,
            Projections.DraftRevision draft,
            Db03Agents.Samples samples,
            JsonNode config,
            String evidence) {
        var status = check(a, draft, samples, config, evidence);
        if (status.path("needsTrial").asBoolean()) throw new Failure(409, "TEST_REQUIRED");
        return status.path("verified").asBoolean();
    }

    private ObjectNode check(
            Db03Actor a,
            Projections.DraftRevision draft,
            Db03Agents.Samples samples,
            JsonNode config,
            String evidence) {
        boolean required =
                requirements.get(a.tenant())
                        || access.config().capabilities().contains("upgrade")
                                && db.upgrade.read(
                                                new UpgradeStore.UpgradeTrial(
                                                        a.tenant(), space(a), draft.draft_id()))
                                        != null;
        var results =
                db.release.list(
                        new ReleaseStore.AgentEvidence(
                                a.tenant(),
                                draft.draft_id(),
                                draft.draft_rev(),
                                samples.revision(),
                                config.path("delivery").asText(),
                                evidence,
                                a.space(),
                                System.currentTimeMillis() - MAX_AGE));
        int missing = 0;
        for (var sample : samples.items()) {
            boolean mustPass = sample.has("required") ? sample.path("required").booleanValue() : required;
            if (!mustPass) continue;
            String fingerprint = Secrets.digest(sample);
            if (results.stream()
                    .noneMatch(
                            r ->
                                    r.sample_id().equals(sample.path("id").asText())
                                            && r.proof_id() != null
                                            && r.fingerprint().equals(fingerprint)
                                            && (!sample.has("check")
                                                    || TrialCheck.verified(
                                                            access.content(
                                                                    a, "test-result", r.proof_id()),
                                                            r.run_id(),
                                                            sample)))) missing++;
        }
        return object().put("draftRevision", draft.draft_rev())
                .put("sampleRevision", samples.revision())
                .put("delivery", config.path("delivery").asText())
                .put("missingRequired", missing)
                .put("needsTrial", missing > 0 || required && results.isEmpty())
                .put("verified", missing == 0 && !results.isEmpty());
    }

    private long allocate(Db03Actor a, String agent) {
        long next = agents.ownSpace(a, agent).next_version();
        changed(db.release.write(new ReleaseStore.AgentNumber(a.tenant(), a.space(), agent, next)));
        return next;
    }

    private ReleaseStore.AgentReviewInProgressView inProgress(
            Db03Actor actor, ReleaseStore.AgentDraftView row, String evidence) {
        return db.release.read(
                new ReleaseStore.AgentReviewInProgress(
                        actor.tenant(),
                        actor.space(),
                        actor.actor(),
                        row.draft_id(),
                        row.draft_rev(),
                        evidence));
    }

    private Object submit(Db03Actor a, JsonNode in) {
        write(in, "agentId", "draftId", "reserve", "expectedSampleRevision");
        String id = Fields.id(in, "agentId");
        String draftId = Fields.id(in, "draftId");
        var row = agents.draft(a, id, draftId);
        revision(in, row.draft_rev());
        var samples = agents.samples(a, id, row.author());
        checkSamples(in, samples.revision());
        var config = assets.config(a, row);
        String evidence = agents.evidence(a, row, config, samples.revision());
        boolean verified = verified(a, row, samples, config, evidence);
        if (inProgress(a, row, evidence) != null) throw new Failure(409, "REVIEW_PENDING");
        Long reserved = null;
        if (Fields.bool(in, "reserve")) {
            access.require(a, "agents.reserve");
            reserved = allocate(a, id);
        }
        String review = Database.id();
        int votes = 1;
        for (var tool : config.path("tools"))
            votes = Math.max(votes, tool.path("policy").path("reviews").intValue());
        String digest = Secrets.hash(evidence, Boolean.toString(verified), String.valueOf(reserved), Integer.toString(votes));
        changed(
                db.content.write(
                        new ContentStore.ReviewStart(
                                a.tenant(),
                                review,
                                a.space(),
                                "agent",
                                id,
                                digest,
                                a.actor(),
                                System.currentTimeMillis())));
        changed(
                db.release.write(
                        new ReleaseStore.AgentSubmit(
                                a.tenant(),
                                review,
                                draftId,
                                row.draft_rev(),
                                id,
                                reserved,
                                samples.revision(),
                                evidence,
                                verified ? 1 : 0,
                                votes)));
        return summary(
                found(
                        db.release.read(
                                new ReleaseStore.AgentCandidate(a.tenant(), a.space(), review))));
    }

    private ObjectNode panel(Db03Actor a, ReleaseStore.AgentCandidateView row) {
        var votes = db.release.list(new ReleaseStore.AgentVotes(a.tenant(), row.review_id()));
        String person = access.person(a.tenant(), a.actor());
        var config = assets.config(a, row);
        var result =
                summary(row)
                        .put("votesCast", votes.size())
                        .put(
                                "canDecide",
                                "pending".equals(row.state())
                                        && access.permissions(a).contains(AGENTS_DECIDE)
                                        && !person.equals(access.person(a.tenant(), row.author()))
                                        && votes.stream()
                                                .noneMatch(v -> person.equals(v.person_hash())))
                        .put("delivery", Fields.string(config, "delivery"))
                        .put("execution", Fields.string(config, "execution"))
                        .put("knowledge", config.has("knowledgeRevision"))
                        .put("collaborators", config.path("collaborators").size());
        int inventory = 0;
        for (var edge : config.path("collaborators")) if (edge.path("inventory").asBoolean(false)) inventory++;
        result.put("inventoryReviewers", inventory);
        var tools = result.putArray("tools");
        config.path("tools").forEach(tools::add);
        return result;
    }

    private ObjectNode summary(ReleaseStore.AgentCandidateView row) {
        var response =
                object().put("reviewId", row.review_id())
                        .put("digest", row.digest())
                        .put("agentId", row.agent_id())
                        .put("draftId", row.draft_id())
                        .put("draftRevision", row.draft_rev())
                        .put("author", row.author())
                        .put("title", row.title())
                        .put("revision", row.revision())
                        .put("state", row.state())
                        .put("verified", row.verified() == 1)
                        .put("votesRequired", row.votes());
        if (row.reserved_version() != null) response.put("reservedVersion", row.reserved_version());
        if (row.published_version() != null) response.put("version", row.published_version());
        return response;
    }

    private Object review(Db03Actor a, String op, JsonNode in) {
        if (AGENTS_DECIDE.equals(op)) write(in, "reviewId", "digest", "decision");
        else write(in, "reviewId", "digest");
        String id = Fields.id(in, "reviewId");
        var row =
                found(db.release.read(new ReleaseStore.AgentCandidate(a.tenant(), a.space(), id)));
        long next = revision(in, row.revision());
        if (!row.digest().equals(Fields.string(in, "digest")) || row.published_version() != null)
            throw conflict();
        long now = System.currentTimeMillis();
        if ("agents.cancel".equals(op)) {
            changed(db.release.write(new ReleaseStore.AgentCancel(now, a.tenant(), id, a.actor())));
        } else if (AGENTS_DECIDE.equals(op)) {
            if (!"pending".equals(row.state())) throw conflict();
            String person = access.person(a.tenant(), a.actor());
            if (person.equals(access.person(a.tenant(), row.author()))) throw Failure.forbidden();
            var votes = db.release.list(new ReleaseStore.AgentVotes(a.tenant(), id));
            if (votes.stream().anyMatch(v -> person.equals(v.person_hash())))
                throw Failure.forbidden();
            String decision = choice(in, "decision", "approved", "rejected");
            if ("approved".equals(decision)) recheck(a, row);
            changed(
                    db.release.write(
                            new ReleaseStore.AgentVote(
                                    a.tenant(),
                                    id,
                                    a.actor(),
                                    person,
                                    access.member(a, a.space()),
                                    decision,
                                    now)));
            if ("rejected".equals(decision) || votes.size() + 1 == row.votes())
                changed(
                        db.content.write(
                                new ContentStore.ReviewDecide(
                                        decision,
                                        a.actor(),
                                        now,
                                        a.tenant(),
                                        a.space(),
                                        id,
                                        "agent",
                                        row.digest(),
                                        a.actor())));
        } else {
            if (!"approved".equals(row.state())) throw conflict();
            if (!a.actor().equals(row.author())) throw Failure.forbidden();
            var votes = db.release.list(new ReleaseStore.AgentVotes(a.tenant(), id));
            if (votes.size() != row.votes()) throw conflict();
            for (var vote : votes) {
                String reviewer = vote.reviewer();
                var current =
                        db.release.read(
                                new ReleaseStore.GrantMember(a.tenant(), a.space(), reviewer));
                if (current == null
                        || vote.membership_epoch() != current.membership_epoch()
                        || !"approved".equals(vote.decision())
                        || !access.eligible(a.tenant(), reviewer, AGENTS_DECIDE)
                        || !access.person(a.tenant(), reviewer).equals(vote.person_hash())
                        || access.person(a.tenant(), a.actor()).equals(vote.person_hash()))
                    throw Failure.forbidden();
            }
            var config = recheck(a, row);
            String agent = row.agent_id();
            long version =
                    row.reserved_version() == null ? allocate(a, agent) : row.reserved_version();
            var model = AgentContent.binding(a.space(), agent, config);
            models.authorize(a, model, "chat");
            String env = Fields.id(config, "environmentId");
            long envRev = runtime.requireEnvironment(a, env);
            if (CapabilityEvents.enabled(access))
                CapabilityEvents.local(
                                access, a, "agent", agent, version, row.title(), row.draft_digest())
                        .write(db, true, false, now);
            changed(
                    db.release.write(
                            new ReleaseStore.AgentPublish(
                                    a.tenant(),
                                    agent,
                                    version,
                                    id,
                                    row.title(),
                                    row.content_id(),
                                    row.draft_digest(),
                                    a.actor(),
                                    access.member(a, a.space()),
                                    a.identityEpoch(),
                                    model.id(),
                                    model.version(),
                                    env,
                                    envRev,
                                    now)));
            dependency(a, agent, version, "environment", env, envRev);
            dependency(a, agent, version, "model", model.id(), model.version());
            collaborators.freeze(a, agent, version, config);
            if (config.has("soul")) dependency(a, agent, version, "soul",
                    Fields.id(config.path("soul"), "id"), Fields.positive(config.path("soul"), "version"));
            for (var skill : config.path("skills"))
                dependency(a, agent, version, "skill", Fields.id(skill, "id"), Fields.positive(skill, "version"));
            for (var tool : config.path("tools"))
                dependency(
                        a,
                        agent,
                        version,
                        "tool",
                        ToolBinding.key(tool),
                        tool.path("toolVersion").asLong());
            if (config.has("knowledgeRevision"))
                dependency(a, agent, version, "knowledge", "tenant", Fields.positive(config, "knowledgeRevision"));
        }
        changed(db.release.write(new ReleaseStore.AgentAdvance(a.tenant(), id, next - 1)));
        return summary(
                found(db.release.read(new ReleaseStore.AgentCandidate(a.tenant(), a.space(), id))));
    }

    private ObjectNode recheck(Db03Actor a, ReleaseStore.AgentCandidateView row) {
        if (row.archived() != 0 || System.currentTimeMillis() >= row.submitted_ms() + MAX_AGE)
            throw conflict();
        var config = assets.config(a, row);
        var samples = agents.samples(a, row.agent_id(), row.author());
        String current = agents.evidence(a, row, config, samples.revision());
        if (!row.evidence().equals(current)) throw new Failure(409, "STALE_CANDIDATE");
        if (verified(a, row, samples, config, current) != (row.verified() == 1)) throw conflict();
        return config;
    }

    private void dependency(Db03Actor a, String agent, long version, String kind, String id, long rev) {
        changed(
                db.release.write(
                        new ReleaseStore.AgentDependency(
                                a.tenant(),
                                agent,
                                version,
                                kind,
                                id,
                                rev,
                                Secrets.hash(a.space(), kind, id, Long.toString(rev)))));
    }
}
