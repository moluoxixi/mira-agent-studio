package io.mira.platform;

import static io.mira.platform.Database.id;
import static io.mira.platform.JobFacts.valid;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

final class Conversations {
    @FunctionalInterface
    interface Admission {
        String queue(Actor u, String jobId, long attempt, String agentId);
    }

    private final Deployment deployment;
    private final Database db;
    private final JobFacts facts;
    private final Permissions permissions;
    private final Admission admission;

    Conversations(Deployment deployment, Database db, JobFacts facts, Admission admission) {
        this.deployment = deployment;
        this.db = db;
        this.facts = facts;
        this.permissions = new Permissions(db);
        this.admission = admission;
    }

    private record Submission(
            String id,
            String text,
            boolean followUp,
            String origin,
            long version,
            String hash,
            Long expected) {}

    private static Submission submission(ObjectNode body) {
        boolean followUp = body.has("sessionId");
        String target = followUp ? "sessionId" : "agentId";
        String version = followUp ? "expectedRound" : "agentVersion";
        Long expected = null;
        if (body.has("expectedKnowledgeRevision")) {
            Fields.shape(
                    body, "submissionId", "text", target, version, "expectedKnowledgeRevision");
            expected = Fields.positive(body, "expectedKnowledgeRevision");
        } else Fields.shape(body, "submissionId", "text", target, version);
        String submissionId = Fields.id(body, "submissionId"), text = Fields.string(body, "text");
        if (text.chars().allMatch(c -> Fields.white((char) c))
                || text.codePointCount(0, text.length()) > 5000) throw Failure.invalid();
        String origin = Fields.id(body, target);
        long revision = Fields.positive(body, version);
        String hash =
                Secrets.hash(
                        "web-submit-v1",
                        followUp ? "next" : "first",
                        origin,
                        Long.toString(revision),
                        text);
        if (expected != null)
            hash = Secrets.hash("web-submit-revision-v1", hash, Long.toString(expected));
        return new Submission(submissionId, text, followUp, origin, revision, hash, expected);
    }

    Object handle(String bearer, String op, ObjectNode input) {
        Actor u = deployment.authenticate(bearer).actor();
        if (op.equals("agents") || op.equals("submit")) {
            // Preserve a withdrawal even when a subsequent submission is refused.
            var prior =
                    db.transaction(
                            () -> {
                                permissions.authorize(u);
                                if (op.equals("submit")) {
                                    var known = replay(u, submission(input));
                                    if (known != null) return known;
                                }
                                EnvironmentsRegistry.load(db, u);
                                return null;
                            });
            if (prior != null) return prior;
        }
        return db.transaction(
                () -> {
                    Actor current = deployment.authenticate(bearer).actor();
                    if (!u.tenant().equals(current.tenant())
                            || !u.team().equals(current.team())
                            || !u.actor().equals(current.actor())) throw Failure.forbidden();
                    permissions.authorize(current);
                    return switch (op) {
                        case "agents" -> {
                            Fields.shape(input);
                            yield agents(current);
                        }
                        case "submit" -> accept(current, submission(input));
                        case "status" -> {
                            Fields.shape(input, "jobId");
                            yield status(current, Fields.id(input, "jobId"));
                        }
                        case "list" -> {
                            Fields.shape(input);
                            var items = new ArrayList<Map<String, Object>>();
                            for (Row row :
                                    db.all(
                                            "cvHistory",
                                            current.tenant(),
                                            current.team(),
                                            current.actor())) {
                                var summary = new LinkedHashMap<>(snapshot(row));
                                summary.put("agentId", row.text("agent_id"));
                                summary.put("agentVersion", row.number("agent_ver"));
                                summary.put(
                                        "text",
                                        facts.read(
                                                        current,
                                                        row.text("request_body"),
                                                        "job.submission")
                                                .path("text")
                                                .asText());
                                items.add(summary);
                            }
                            yield Map.of("items", items);
                        }
                        default -> throw Failure.invisible();
                    };
                });
    }

    private Object agents(Actor u) {
        var items = new ArrayList<Map<String, Object>>();
        for (Row row : db.all("cvListAgents", u.tenant(), u.team())) {
            String agentId = row.text("agent_id");
            long agentVersion = row.number("agent_ver");
            try {
                var root = facts.resolve(u, agentId, agentVersion).paths().getFirst();
                String key = root.spec();
                var spec = db.one("cvRead", u.tenant(), u.team(), key, "env.agent");
                if (spec == null) throw Failure.unavailable();
                String aad = String.join("\n", u.tenant(), u.team(), "@environments", key);
                ObjectNode data =
                        deployment.secrets.open(
                                aad, spec.bytes("cipher_body"), spec.text("digest"));
                items.add(
                        Map.of(
                                "agentId",
                                agentId,
                                "agentVersion",
                                agentVersion,
                                "name",
                                data.path("name").asText(),
                                "useKnowledge",
                                root.knowledge()));
            } catch (Failure error) {
                if (!List.of(
                                "FORBIDDEN",
                                "NOT_VISIBLE",
                                "CAPABILITY_UNAVAILABLE",
                                "RECONFIRM_REQUIRED")
                        .contains(error.code)) throw error;
            }
        }
        return Map.of("items", items);
    }

    static Map<String, Object> snapshot(Row row) {
        return Map.of(
                "sessionId",
                row.text("session_id"),
                "jobId",
                row.text("job_id"),
                "attempt",
                row.number("current_attempt"),
                "state",
                row.text("state"),
                "revision",
                row.number("rev"),
                "round",
                row.number("round_no"));
    }

    private Map<String, Object> status(Actor u, String jobId) {
        Row job = facts.job(u, jobId);
        if (!u.actor().equals(job.text("owner_id"))) throw Failure.invisible();
        return snapshot(job);
    }

    private Map<String, Object> replay(Actor u, Submission input) {
        Row prior = db.one("cvOnce", u.tenant(), u.team(), u.actor(), input.id);
        if (prior == null) return null;
        if (!input.hash.equals(prior.text("request_hash")))
            throw new Failure(409, "SUBMISSION_CONFLICT");
        return status(u, prior.text("job_id"));
    }

    private Object accept(Actor u, Submission input) {
        var prior = replay(u, input);
        if (prior != null) return prior;
        String session, agentId, tenant = u.tenant(), team = u.team();
        long version, round, now = System.currentTimeMillis();
        JobFacts.Plan plan;
        var body = new LinkedHashMap<String, Object>();
        if (input.followUp) {
            session = input.origin;
            Row previous = db.one("cvExisting", tenant, team, session, u.actor());
            if (previous == null) throw Failure.invisible();
            valid(
                    previous.number("current_round") == input.version
                            && previous.text("state").equals("open"));
            agentId = previous.text("agent_id");
            version = previous.number("agent_ver");
            round = input.version + 1;
            plan = facts.resolve(u, agentId, version);
            facts.recheck(u, session, previous.text("binding_hash"), plan);
            valid(
                    db.update("cvContinue", now, tenant, team, session, u.actor(), input.version)
                            == 1);
            body.put("sessionId", session);
            body.put("expectedRound", input.version);
        } else {
            session = id();
            agentId = input.origin;
            version = input.version;
            round = 1;
            Row latest = db.one("cvVersion", tenant, team, agentId);
            if (latest == null || latest.fields().get("latest") == null) throw Failure.invisible();
            valid(latest.number("latest") == version);
            plan = facts.resolve(u, agentId, version);
            db.update(
                    "cvStart",
                    tenant,
                    team,
                    session,
                    u.actor(),
                    agentId,
                    version,
                    plan.fingerprint(),
                    now,
                    now);
            facts.persist(u, session, plan);
        }
        if (plan.knowledgeRevision() > 0 && input.expected != null)
            valid(plan.knowledgeRevision() == input.expected);
        body.put("knowledgeRevision", plan.knowledgeRevision());
        body.put("submissionId", input.id);
        body.put("text", input.text);
        body.put("agentId", agentId);
        body.put("agentVersion", version);
        String jobId = id(), content = facts.put(u, "job.submission", body);
        String context =
                facts.put(u, "job.context", Map.of("binding", plan.fingerprint(), "round", round));
        db.update(
                "cvCreateJob",
                tenant,
                team,
                jobId,
                session,
                round,
                agentId,
                version,
                plan.auth(),
                context,
                now,
                now);
        db.update(
                "cvSubmit",
                tenant,
                team,
                u.actor(),
                input.id,
                input.hash,
                content,
                session,
                jobId,
                now);
        db.update("cvAttempt", tenant, team, jobId, now, now);
        facts.event(u, jobId, 1, "submitted", Map.of("round", round));
        admission.queue(u, jobId, 1, agentId);
        permissions.audit(u, "job.submit", "allowed", jobId, input.id, input.hash, null, 1L);
        return status(u, jobId);
    }
}
