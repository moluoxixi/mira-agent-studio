package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.assets.SkillPackage;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.choice;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.write;

final class Db03Releases {
    static final Map<String, Set<String>> ROUTES = Map.of("agents", Set.of(
            "trial", "readiness", "submit", "decide", "publish", "cancel", "reviewList", "withdraw"));
    private static final long MAX_AGE = 86400000L;
    private final Database db;
    private final Db03Access access;
    private final Db03Agents agents;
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

    Db03Releases(Database db, Db03Access access, Db03Agents agents, Db03Runtime runtime, Db03Model models) {
        this.db = db;
        this.access = access;
        this.agents = agents;
        this.runtime = runtime;
        this.models = models;
        for (var tenant : access.config().tenants())
            requirements.put(Fields.id(tenant, "tenant"), !tenant.has("requireTests") || Fields.bool(tenant, "requireTests"));
        // A previous process cannot still own the editor connection.
        for (var tenant : requirements.keySet()) {
            for (var row : db.all("agent.interrupted", tenant)) {
                var owner = new Db03Actor(tenant, row.text("actor"), row.text("space_id"), "", 0, false);
                db.transaction(() -> {
                    finish(owner, row.text("run_id"), row.text("allocation_id"), "failed", null);
                    return null;
                });
            }
        }
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        space(a);
        if (op.equals("agents.readiness")) {
            Fields.shape(in, "agentId", "draftId", "expectedRevision");
            agents.refreshTools(a, op, in);
            return db.transaction(() -> {
                access.require(a, "agents.submit");
                String id = Fields.id(in, "agentId");
                var row = agents.draft(a, id, Fields.id(in, "draftId"));
                revision(in, row.number("draft_rev"));
                var samples = agents.samples(a, id);
                var config = agents.config(a, row);
                String evidence = agents.evidence(a, row, config, samples.revision());
                var status = check(a, row, samples, config, evidence);
                var pending = inProgress(a, row, evidence);
                if (pending != null)
                    status.set("review", summary(found(db.one("agent.candidate", a.tenant(), a.space(), pending.text("review_id")))));
                return status;
            });
        }
        if (Set.of("agents.trial", "agents.submit", "agents.publish").contains(op)
                || op.equals("agents.decide") && "approved".equals(in.path("decision").textValue()))
            agents.refreshTools(a, op, in);
        return switch (op) {
            case "agents.trial" -> trial(a, in);
            case "agents.reviewList" -> db.transaction(() -> {
                Fields.shape(in);
                access.require(a, op);
                return Map.of("items", db.all("agent.candidates", a.tenant(), a.space()).stream().map(row -> panel(a, row)).toList());
            });
            default -> access.command(a, op, in, () -> switch (op) {
                case "agents.submit" -> submit(a, in);
                case "agents.decide", "agents.publish", "agents.cancel" -> review(a, op, in);
                case "agents.withdraw" -> {
                    write(in, "agentId");
                    String agent = Fields.id(in, "agentId");
                    agents.ownSpace(a, agent);
                    long version = Fields.positive(in, "expectedRevision");
                    changed(db.update("agent.withdraw", System.currentTimeMillis(), a.tenant(), agent, version));
                    yield Map.of("agentId", agent, "version", version, "state", "withdrawn");
                }
                default -> throw Failure.invisible();
            });
        };
    }

    private record Trial(String runId, String allocationId, String fingerprint, String expected,
            String prompt, Db03Model.Binding model, boolean stream) {}

    private static void checkSamples(JsonNode in, long revision) {
        if (in.has("expectedSampleRevision") && DomainInput.expected(in, "expectedSampleRevision") != revision)
            throw new Failure(409, "SAMPLE_SET_CHANGED");
    }

    private TrialCall trial(Db03Actor a, JsonNode in) {
        write(in, "agentId", "draftId", "question", "sampleId", "delivery", "expectedSampleRevision");
        if (in.has("sampleId") == in.has("question")) throw Failure.invalid();
        var pending = new AtomicReference<Trial>();
        var command = (JsonNode) access.command(a, "agents.trial", in, () -> {
            String agent = Fields.id(in, "agentId"), draftId = Fields.id(in, "draftId");
            var row = agents.draft(a, agent, draftId);
            long rev = row.number("draft_rev");
            revision(in, rev);
            var config = agents.config(a, row);
            String mode = in.has("delivery") ? choice(in, "delivery", "whole", "stream") : config.path("delivery").asText();
            var samples = agents.samples(a, agent);
            checkSamples(in, samples.revision());
            String evidence = agents.evidence(a, row, config, samples.revision());
            String sampleId = in.has("sampleId") ? Fields.id(in, "sampleId") : "";
            var sample = sampleId.isEmpty() ? null : samples.sample(sampleId);
            String question = sample == null ? SkillPackage.plain(DomainInput.text(in, "question", 5000), 5000)
                    : sample.path("question").asText();
            String fingerprint = sample == null ? Secrets.hash(question) : Db03Access.digest(sample);
            String prompt = agents.instructions(a, a.space(), config) + "\n\n" + question;
            String run = Database.id(), environment = Fields.id(config, "environmentId");
            long now = System.currentTimeMillis(), envRev = runtime.requireEnvironment(a, environment);
            changed(db.update("test.start", a.tenant(), run, "candidate", draftId, rev, evidence, a.actor(), a.space(), now));
            changed(db.update("agent.trial", a.tenant(), run, draftId, rev, samples.revision(), sampleId,
                    fingerprint, mode, evidence));
            String allocation = runtime.isolated(a, run, environment, "trial", agent);
            changed(db.update("test.allocate", a.tenant(), run, allocation, environment, envRev, now));
            pending.set(new Trial(run, allocation, evidence, sample == null ? null : sample.path("contains").asText(),
                    prompt, Db03Agents.binding(a.space(), agent, config), "stream".equals(mode)));
            return object().put("runId", run);
        });
        return delivery -> {
            if (pending.get() != null) run(a, in, pending.get(), delivery);
            return result(a, in, command.path("runId").asText());
        };
    }

    private Object result(Db03Actor a, JsonNode in, String runId) {
        return db.transaction(() -> {
            access.require(a, "agents.trial");
            agents.draft(a, Fields.id(in, "agentId"), Fields.id(in, "draftId"));
            var row = found(db.one("agent.result", a.tenant(), runId, a.actor(), a.space()));
            var response = object().put("runId", row.text("run_id")).put("state", row.text("state")).put("delivery", row.text("delivery"));
            if (row.text("proof_id") != null)
                response.put("answer", access.content(a, "test-result", row.text("proof_id")).path("answer").asText());
            return response;
        });
    }

    private void run(Db03Actor a, JsonNode in, Trial trial, Delivery delivery) {
        Runnable validate = () -> {
            access.require(a, "agents.trial");
            var row = agents.draft(a, trial.model().agent(), Fields.id(in, "draftId"));
            revision(in, row.number("draft_rev"));
            var samples = agents.samples(a, trial.model().agent());
            if (!trial.fingerprint().equals(agents.evidence(a, row, agents.config(a, row), samples.revision()))) throw conflict();
        };
        String answer = null, state = "failed";
        try {
            if (delivery != null) delivery.started(trial.runId(), trial.stream() ? "stream" : "whole");
            String generated = models.generate(a, trial.runId(), "trial", trial.model(), trial.prompt(), validate,
                    trial.stream() ? partial -> { if (delivery != null) delivery.snapshot(partial); } : null);
            if (delivery != null && !delivery.received(generated)) return;
            answer = generated;
            if (trial.expected() == null || answer.contains(trial.expected())) state = "verified";
        } catch (Failure failure) {
            if (failure.code.equals("DELIVERY_UNKNOWN")) state = "unknown";
            else if (failure.status == 401 || failure.status == 403) state = "rejected";
        } finally {
            String result = answer, outcome = state;
            db.transaction(() -> {
                if (result != null) {
                    try {
                        validate.run();
                        var active = found(db.one("runtime.byOwner", a.tenant(), a.actor(), trial.allocationId()));
                        if (active.number("expires_ms") <= System.currentTimeMillis() || active.text("outcome") != null)
                            throw conflict();
                    } catch (Failure stale) {
                        finish(a, trial.runId(), trial.allocationId(), "rejected", null);
                        return null;
                    }
                }
                finish(a, trial.runId(), trial.allocationId(), outcome, result);
                return null;
            });
        }
    }

    private void finish(Db03Actor a, String run, String allocation, String state, String answer) {
        String proof = answer == null ? null : access.putContent(a, "test-result", object().put("answer", answer));
        long now = System.currentTimeMillis();
        changed(db.update("test.finish", state, now, proof, a.tenant(), run));
        changed(db.update("test.release", now, a.tenant(), run));
        runtime.releaseIsolated(a, allocation, state.equals("verified"));
    }

    private boolean verified(Db03Actor a, Row draft, Db03Agents.Samples samples, JsonNode config, String evidence) {
        var status = check(a, draft, samples, config, evidence);
        if (status.path("needsTrial").asBoolean()) throw new Failure(409, "TEST_REQUIRED");
        return status.path("verified").asBoolean();
    }

    private ObjectNode check(Db03Actor a, Row draft, Db03Agents.Samples samples, JsonNode config, String evidence) {
        boolean required = requirements.get(a.tenant());
        var results = db.all("agent.evidence", a.tenant(), draft.text("draft_id"), draft.number("draft_rev"),
                samples.revision(), config.path("delivery").asText(), evidence, a.space(), System.currentTimeMillis() - MAX_AGE);
        int missing = 0;
        for (var sample : samples.items()) {
            boolean mustPass = sample.has("required") ? sample.path("required").booleanValue() : required;
            if (!mustPass) continue;
            String fingerprint = Db03Access.digest(sample);
            if (results.stream().noneMatch(r -> r.text("sample_id").equals(sample.path("id").asText())
                    && r.text("fingerprint").equals(fingerprint))) missing++;
        }
        return object().put("draftRevision", draft.number("draft_rev")).put("sampleRevision", samples.revision())
                .put("delivery", config.path("delivery").asText()).put("missingRequired", missing)
                .put("needsTrial", missing > 0 || required && results.isEmpty())
                .put("verified", missing == 0 && !results.isEmpty());
    }

    private long allocate(Db03Actor a, String agent) {
        long next = agents.ownSpace(a, agent).number("next_version");
        changed(db.update("agent.number", a.tenant(), a.space(), agent, next));
        return next;
    }

    private Row inProgress(Db03Actor actor, Row row, String evidence) {
        return db.one("agent.reviewInProgress", actor.tenant(), actor.space(), actor.actor(),
                row.text("draft_id"), row.number("draft_rev"), evidence);
    }

    private Object submit(Db03Actor a, JsonNode in) {
        write(in, "agentId", "draftId", "reserve", "expectedSampleRevision");
        String id = Fields.id(in, "agentId"), draftId = Fields.id(in, "draftId");
        var row = agents.draft(a, id, draftId);
        revision(in, row.number("draft_rev"));
        var samples = agents.samples(a, id);
        checkSamples(in, samples.revision());
        var config = agents.config(a, row);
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
            if (Set.of("submit_outbound", "cancel_outbound", "purchase_fulfillment").contains(tool.textValue())) votes = 2;
        String digest = Secrets.hash(evidence, Boolean.toString(verified), String.valueOf(reserved), Integer.toString(votes));
        changed(db.update("review.start", a.tenant(), review, a.space(), "agent", id, digest, a.actor(), System.currentTimeMillis()));
        changed(db.update("agent.submit", a.tenant(), review, draftId, row.number("draft_rev"), id, reserved,
                samples.revision(), evidence, verified ? 1 : 0, votes));
        return summary(found(db.one("agent.candidate", a.tenant(), a.space(), review)));
    }

    private ObjectNode panel(Db03Actor a, Row row) {
        var votes = db.all("agent.votes", a.tenant(), row.text("review_id"));
        String person = access.person(a.tenant(), a.actor());
        var config = agents.config(a, row);
        var result = summary(row).put("votesCast", votes.size())
                .put("canDecide", "pending".equals(row.text("state")) && access.permissions(a).contains("agents.decide")
                        && !person.equals(access.person(a.tenant(), row.text("author")))
                        && votes.stream().noneMatch(v -> person.equals(v.text("person_hash"))))
                .put("delivery", Fields.string(config, "delivery")).put("execution", Fields.string(config, "execution"))
                .put("knowledge", config.has("knowledgeRevision")).put("collaborators", config.path("collaborators").size());
        int inventory = 0;
        for (var edge : config.path("collaborators")) if (edge.path("inventory").asBoolean(false)) inventory++;
        result.put("inventoryReviewers", inventory);
        var tools = result.putArray("tools");
        config.path("tools").forEach(tools::add);
        return result;
    }

    private ObjectNode summary(Row row) {
        var response = object().put("reviewId", row.text("review_id")).put("digest", row.text("digest"))
                .put("agentId", row.text("agent_id")).put("draftId", row.text("draft_id"))
                .put("draftRevision", row.number("draft_rev")).put("author", row.text("author"))
                .put("title", row.text("title")).put("revision", row.number("revision")).put("state", row.text("state"))
                .put("verified", row.number("verified") == 1).put("votesRequired", row.number("votes"));
        if (row.fields().get("reserved_version") != null) response.put("reservedVersion", row.number("reserved_version"));
        if (row.fields().get("published_version") != null) response.put("version", row.number("published_version"));
        return response;
    }

    private Object review(Db03Actor a, String op, JsonNode in) {
        if (op.equals("agents.decide")) write(in, "reviewId", "digest", "decision");
        else write(in, "reviewId", "digest");
        String id = Fields.id(in, "reviewId");
        var row = found(db.one("agent.candidate", a.tenant(), a.space(), id));
        long next = revision(in, row.number("revision"));
        if (!row.text("digest").equals(Fields.string(in, "digest")) || row.fields().get("published_version") != null)
            throw conflict();
        long now = System.currentTimeMillis();
        if (op.equals("agents.cancel")) {
            changed(db.update("agent.cancel", now, a.tenant(), id, a.actor()));
        } else if (op.equals("agents.decide")) {
            if (!"pending".equals(row.text("state"))) throw conflict();
            String person = access.person(a.tenant(), a.actor());
            if (person.equals(access.person(a.tenant(), row.text("author")))) throw Failure.forbidden();
            var votes = db.all("agent.votes", a.tenant(), id);
            if (votes.stream().anyMatch(v -> person.equals(v.text("person_hash")))) throw Failure.forbidden();
            String decision = choice(in, "decision", "approved", "rejected");
            if (decision.equals("approved")) recheck(a, row);
            changed(db.update("agent.vote", a.tenant(), id, a.actor(), person, access.member(a, a.space()), decision, now));
            if (decision.equals("rejected") || votes.size() + 1 == row.number("votes"))
                changed(db.update("review.decide", decision, a.actor(), now, a.tenant(), a.space(), id,
                        "agent", row.text("digest"), a.actor()));
        } else {
            if (!"approved".equals(row.text("state"))) throw conflict();
            if (!a.actor().equals(row.text("author"))) throw Failure.forbidden();
            var votes = db.all("agent.votes", a.tenant(), id);
            if (votes.size() != row.number("votes")) throw conflict();
            for (var vote : votes) {
                String reviewer = vote.text("reviewer");
                var current = db.one("grant.member", a.tenant(), a.space(), reviewer);
                if (current == null || vote.number("membership_epoch") != current.number("membership_epoch")
                        || !"approved".equals(vote.text("decision")) || !access.eligible(a.tenant(), reviewer, "agents.decide")
                        || !access.person(a.tenant(), reviewer).equals(vote.text("person_hash"))
                        || access.person(a.tenant(), a.actor()).equals(vote.text("person_hash"))) throw Failure.forbidden();
            }
            var config = recheck(a, row);
            String agent = row.text("agent_id");
            long version = row.fields().get("reserved_version") == null ? allocate(a, agent) : row.number("reserved_version");
            var model = Db03Agents.binding(a.space(), agent, config);
            models.authorize(a, model, "chat");
            String env = Fields.id(config, "environmentId");
            long envRev = runtime.requireEnvironment(a, env);
            changed(db.update("agent.publish", a.tenant(), agent, version, id, row.text("title"), row.text("content_id"),
                    row.text("draft_digest"), a.actor(), access.member(a, a.space()), a.identityEpoch(),
                    model.id(), model.version(), env, envRev, now));
            dependency(a, agent, version, "environment", env, envRev);
            dependency(a, agent, version, "model", model.id(), model.version());
            if (!config.path("collaborators").isEmpty()) agents.collaboration().freeze(a, agent, version, config);
            if (config.has("soul")) dependency(a, agent, version, "soul",
                    Fields.id(config.path("soul"), "id"), Fields.positive(config.path("soul"), "version"));
            for (var skill : config.path("skills"))
                dependency(a, agent, version, "skill", Fields.id(skill, "id"), Fields.positive(skill, "version"));
            for (var tool : config.path("tools")) dependency(a, agent, version, "tool", tool.asText(), 1);
            if (config.has("knowledgeRevision"))
                dependency(a, agent, version, "knowledge", "tenant", Fields.positive(config, "knowledgeRevision"));
        }
        changed(db.update("agent.advance", a.tenant(), id, next - 1));
        return summary(found(db.one("agent.candidate", a.tenant(), a.space(), id)));
    }

    private ObjectNode recheck(Db03Actor a, Row row) {
        if (row.number("archived") != 0 || System.currentTimeMillis() >= row.number("submitted_ms") + MAX_AGE)
            throw conflict();
        var config = agents.config(a, row);
        var samples = agents.samples(a, row.text("agent_id"));
        String current = agents.evidence(a, row, config, samples.revision());
        if (!row.text("evidence").equals(current)) throw new Failure(409, "STALE_CANDIDATE");
        if (verified(a, row, samples, config, current) != (row.number("verified") == 1)) throw conflict();
        return config;
    }

    private void dependency(Db03Actor a, String agent, long version, String kind, String id, long rev) {
        changed(db.update("agent.dependency", a.tenant(), agent, version, kind, id, rev,
                Secrets.hash(a.space(), kind, id, Long.toString(rev))));
    }
}
