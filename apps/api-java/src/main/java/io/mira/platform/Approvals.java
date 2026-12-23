package io.mira.platform;

import static io.mira.platform.Fields.*;
import static io.mira.platform.Secrets.hash;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;

/**
 * Stage-one decisions only. Execution, claimed leases and mid-run waits use a separate protocol.
 */
final class Approvals {
    private record Rule(String assignee, long ttl) {}

    private record Command(
            String job, long rev, String command, String action, String approval, String digest) {}

    private final Deployment deployment;
    private final Database db;
    private final JobFacts facts;
    private final Permissions permissions;

    Approvals(Deployment deployment, Database db, JobFacts facts) {
        this.deployment = deployment;
        this.db = db;
        this.facts = facts;
        this.permissions = new Permissions(db);
    }

    private static Failure stale() {
        return new Failure(409, "RECONFIRM_REQUIRED");
    }

    private static void current(boolean ok) {
        if (!ok) throw stale();
    }

    private static void allowed(boolean ok) {
        if (!ok) throw Failure.forbidden();
    }

    private static Map<String, Rule> policy(Actor u) {
        var rules = new HashMap<String, Rule>();
        String file = System.getenv("MIRA_APPROVAL_POLICY");
        if (file == null || file.isEmpty()) return rules;
        try {
            var cfg = Json.object(Files.readAllBytes(Path.of(file)));
            shape(cfg, "version", "rules");
            if (positive(cfg, "version") != 1 || !cfg.get("rules").isArray())
                throw Failure.invalid();
            var keys = new HashSet<String>();
            for (var r : cfg.get("rules")) {
                shape(r, "tenant", "team", "agentId", "assignee", "ttlSeconds");
                String tenant = local(r, "tenant"),
                        team = local(r, "team"),
                        agent = id(r, "agentId"),
                        assignee = id(r, "assignee");
                long ttl = positive(r, "ttlSeconds") * 1000L;
                if (ttl > 9_007_199_254_740_991L - System.currentTimeMillis()
                        || !keys.add(tenant + "/" + team + "/" + agent)) throw Failure.invalid();
                if (tenant.equals(u.tenant()) && team.equals(u.team()))
                    rules.put(agent, new Rule(assignee, ttl));
            }
            return rules;
        } catch (IOException | RuntimeException ex) {
            throw Failure.unavailable();
        }
    }

    private static Command command(String op, ObjectNode body) {
        if (!Set.of("decide", "retry", "cancel").contains(op)) throw Failure.invisible();
        boolean decide = op.equals("decide");
        if (decide)
            shape(body, "jobId", "expectedRevision", "commandId", "approvalRequestId", "decision");
        else shape(body, "jobId", "expectedRevision", "commandId");
        String job = id(body, "jobId"), command = id(body, "commandId");
        long rev = positive(body, "expectedRevision");
        String approval = decide ? id(body, "approvalRequestId") : null;
        String action = decide ? string(body, "decision") : op;
        if (decide && !Set.of("approve", "reject").contains(action)) throw Failure.invalid();
        return new Command(
                job,
                rev,
                command,
                action,
                approval,
                hash("job.command.v1", job, "" + rev, action, approval == null ? "" : approval));
    }

    private Row job(Actor u, String id) {
        Row row = db.one("cvJob", u.tenant(), u.team(), id);
        if (row == null) throw Failure.invisible();
        return row;
    }

    private boolean available(Actor u, Row job) {
        return db.one(
                        "apAvailable",
                        u.tenant(),
                        u.team(),
                        job.text("job_id"),
                        job.number("current_attempt"))
                != null;
    }

    private long assigneeRevision(Actor u, String assignee, boolean enroll) {
        var reviewer = deployment.principal(u.tenant(), u.team(), assignee).actor();
        allowed(reviewer.admin());
        if (enroll) permissions.authorize(reviewer);
        var grant = db.one("authorized", u.tenant(), u.team(), assignee, reviewer.accountId());
        allowed(
                grant != null
                        && db.one("dirStale", u.tenant(), assignee, System.currentTimeMillis())
                                == null);
        return grant.number("access_rev");
    }

    private String basis(
            Actor u,
            Row job,
            String approval,
            long attempt,
            Rule rule,
            long access,
            long now,
            long expires) {
        return hash(
                "job.approval.v1",
                u.tenant(),
                u.team(),
                approval,
                job.text("job_id"),
                "" + attempt,
                job.text("actor"),
                "" + job.number("auth_rev"),
                job.text("agent_id"),
                "" + job.number("agent_ver"),
                job.text("binding_hash"),
                job.text("request_hash"),
                job.text("request_body"),
                rule.assignee,
                "" + access,
                "" + rule.ttl,
                "" + now,
                "" + expires);
    }

    /** Called after submission and attempt insertion, inside the submitting transaction. */
    String queue(Actor u, String id, long attempt, String agentId) {
        var rule = policy(u).get(agentId);
        var job = job(u, id);
        current(
                job.text("actor").equals(u.actor())
                        && job.text("agent_id").equals(agentId)
                        && job.number("current_attempt") == attempt
                        && job.fields().get("closed_ms") == null
                        && job.text("state").equals("queued")
                        && available(u, job));
        if (rule == null) {
            current(db.one("apRequired", u.tenant(), u.team(), id) == null);
            return "queued";
        }
        allowed(!rule.assignee.equals(u.actor()));
        long access = assigneeRevision(u, rule.assignee, true);
        long now = System.currentTimeMillis(), expires = now + rule.ttl;
        String approval = Database.id(),
                stamp = basis(u, job, approval, attempt, rule, access, now, expires);
        String basis =
                facts.put(
                        u,
                        "job.approval",
                        Map.of(
                                "stamp",
                                stamp,
                                "requestBody",
                                job.text("request_body"),
                                "requestHash",
                                job.text("request_hash")));
        current(
                db.update("apState", "approval", now, u.tenant(), u.team(), id, attempt, "queued")
                        == 1);
        db.update(
                "apOpen",
                u.tenant(),
                u.team(),
                approval,
                id,
                attempt,
                u.actor(),
                rule.assignee,
                stamp,
                basis,
                now,
                expires,
                now,
                now);
        facts.event(
                u,
                id,
                attempt,
                "approval.requested",
                Map.of(
                        "approvalRequestId",
                        approval,
                        "assignee",
                        rule.assignee,
                        "expiresAt",
                        expires));
        return "approval";
    }

    /**
     * A queue entry alone grants no authority to execute. Recheck the original decision and
     * command.
     */
    String executionProof(Actor u, String id, long attempt) {
        var job = job(u, id);
        current(job.number("current_attempt") == attempt && job.fields().get("closed_ms") == null);
        var rule = policy(u).get(job.text("agent_id"));
        if (rule == null) {
            current(db.one("apRequired", u.tenant(), u.team(), id) == null);
            return hash(
                    "job.auto.v1",
                    u.tenant(),
                    u.team(),
                    id,
                    "" + attempt,
                    job.text("request_hash"));
        }
        var rows = db.all("apExecution", u.tenant(), u.team(), id, attempt);
        current(rows.size() == 1);
        var r = rows.getFirst();
        allowed(validReviewer(u, job, r, rule));
        long now = System.currentTimeMillis();
        current(r.number("decided_ms") <= now && now < r.number("expires_ms"));
        String digest =
                hash(
                        "job.command.v1",
                        id,
                        "" + r.number("expected_rev"),
                        "approve",
                        r.text("approval_id"));
        String proof =
                hash(
                        "job.command.proof",
                        u.tenant(),
                        u.team(),
                        rule.assignee,
                        r.text("command_id"),
                        digest);
        var receipt = facts.read(u, r.text("result_ref"), "job.command");
        current(
                digest.equals(r.text("request_hash"))
                        && proof.equals(r.text("proof_ref"))
                        && id.equals(receipt.path("jobId").textValue())
                        && attempt == receipt.path("attempt").asLong()
                        && "queued".equals(receipt.path("state").textValue())
                        && receipt.path("revision").asLong() == r.number("expected_rev") + 1);
        return proof;
    }

    Object handle(String bearer, String op, ObjectNode body) {
        Object result =
                db.transaction(
                        () -> {
                            var u = deployment.authenticate(bearer).actor();
                            permissions.authorize(u);
                            if (op.equals("pending")) {
                                allowed(u.admin());
                                shape(body);
                                return pending(u);
                            }
                            return apply(u, command(op, body));
                        });
        // Commit a timeout or withdrawal even though this command must refresh.
        if (result instanceof Failure failure) throw failure;
        return result;
    }

    private boolean validReviewer(Actor u, Row job, Row r, Rule rule) {
        if (rule == null
                || !rule.assignee.equals(r.text("assignee"))
                || !r.text("applicant").equals(job.text("actor"))
                || rule.assignee.equals(job.text("actor"))) return false;
        try {
            long rev = assigneeRevision(u, rule.assignee, false);
            String stamp =
                    basis(
                            u,
                            job,
                            r.text("approval_id"),
                            r.number("attempt"),
                            rule,
                            rev,
                            r.number("opened_ms"),
                            r.number("expires_ms"));
            var data = facts.read(u, r.text("basis"), "job.approval");
            return stamp.equals(r.text("basis_hash"))
                    && stamp.equals(data.path("stamp").textValue())
                    && job.text("request_body").equals(data.path("requestBody").textValue())
                    && job.text("request_hash").equals(data.path("requestHash").textValue());
        } catch (Failure e) {
            if (e.status == 403) return false;
            throw e;
        }
    }

    private void closeRequest(Actor u, Row row, String state, String proof, long now) {
        current(
                db.update(
                                "apResolve",
                                state,
                                proof,
                                now,
                                now,
                                u.tenant(),
                                u.team(),
                                row.text("job_id"),
                                row.number("attempt"),
                                row.text("approval_id"))
                        == 1);
    }

    private void invalidate(Actor u, Row r, String why, long now) {
        String job = r.text("job_id"), approval = r.text("approval_id");
        long attempt = r.number("attempt");
        String proof = hash("job.approval.close", approval, why);
        closeRequest(u, r, why, proof, now);
        facts.event(u, job, attempt, "approval." + why, Map.of("approvalRequestId", approval));
        facts.finish(u, job, attempt, "error", proof);
    }

    private Object pending(Actor u) {
        var rules = policy(u);
        var items = new ArrayList<Object>();
        for (var r : db.all("apPending", u.tenant(), u.team())) {
            String id = r.text("job_id");
            var job = job(u, id);
            if (!job.text("state").equals("approval") || !available(u, job)) continue;
            long now = System.currentTimeMillis();
            if (r.number("expires_ms") <= now) {
                invalidate(u, r, "expired", now);
                continue;
            }
            if (!validReviewer(u, job, r, rules.get(job.text("agent_id")))) {
                invalidate(u, r, "invalid", now);
                continue;
            }
            if (!r.text("assignee").equals(u.actor())) continue;
            try {
                facts.verify(u, id);
                var original = facts.request(u, id);
                items.add(
                        Map.of(
                                "approvalRequestId",
                                r.text("approval_id"),
                                "jobId",
                                id,
                                "requester",
                                r.text("applicant"),
                                "text",
                                string(original, "text"),
                                "agentId",
                                job.text("agent_id"),
                                "agentVersion",
                                job.number("agent_ver"),
                                "attempt",
                                r.number("attempt"),
                                "revision",
                                job.number("rev"),
                                "expiresAt",
                                r.number("expires_ms")));
            } catch (Failure ignored) {
                // An inaccessible source hides this request without revealing it to other
                // reviewers.
            }
        }
        return Map.of("items", items);
    }

    private Object apply(Actor u, Command c) {
        var job = job(u, c.job);
        long attempt = job.number("current_attempt");
        Row r = null;
        if (c.approval != null) {
            allowed(u.admin());
            r = db.one("apRequest", u.tenant(), u.team(), c.job, c.approval);
            if (r == null) throw Failure.invisible();
            allowed(
                    r.text("assignee").equals(u.actor())
                            && r.text("applicant").equals(job.text("actor"))
                            && !job.text("actor").equals(u.actor()));
        } else allowed(job.text("actor").equals(u.actor()));
        var prior = db.one("apCommand", u.tenant(), u.team(), u.actor(), c.command);
        var rule = r == null ? null : policy(u).get(job.text("agent_id"));
        if (prior != null) {
            // The receipt remains readable after the next round or a suite
            // withdrawal. Identity and the original grant still have to match.
            allowed(!job.text("session_state").equals("archived"));
            if (r != null) allowed(validReviewer(u, job, r, rule));
            else {
                var grant = db.one("authorized", u.tenant(), u.team(), u.actor(), u.accountId());
                allowed(grant != null && grant.number("access_rev") == job.number("auth_rev"));
            }
            if (!c.digest.equals(prior.text("request_hash")) || !c.job.equals(prior.text("job_id")))
                throw new Failure(409, "SUBMISSION_CONFLICT");
            var result = facts.read(u, prior.text("result_ref"), "job.command");
            allowed(
                    c.job.equals(result.path("jobId").textValue())
                            && result.path("revision").asLong() == c.rev + 1);
            return Map.of(
                    "jobId",
                    c.job,
                    "attempt",
                    result.get("attempt"),
                    "state",
                    result.get("state"),
                    "revision",
                    result.get("revision"));
        }
        if (c.action.equals("cancel")) {
            var grant = db.one("authorized", u.tenant(), u.team(), u.actor(), u.accountId());
            allowed(grant != null && grant.number("access_rev") == job.number("auth_rev"));
            current(
                    "open".equals(job.text("session_state"))
                            && job.number("current_round") == job.number("round_no"));
        } else facts.verify(u, c.job);
        current(job.number("rev") == c.rev && available(u, job));
        String proof =
                hash("job.command.proof", u.tenant(), u.team(), u.actor(), c.command, c.digest);
        boolean open = job.fields().get("closed_ms") == null;
        if (r != null) {
            current(
                    open
                            && job.text("state").equals("approval")
                            && r.text("state").equals("pending")
                            && r.number("attempt") == attempt);
            boolean active = validReviewer(u, job, r, rule);
            long now = System.currentTimeMillis();
            current(now >= r.number("opened_ms"));
            if (!active || now >= r.number("expires_ms")) {
                invalidate(u, r, active ? "expired" : "invalid", now);
                return stale();
            }
            boolean approve = c.action.equals("approve");
            String state = approve ? "approved" : "rejected";
            closeRequest(u, r, state, proof, now);
            facts.event(
                    u,
                    c.job,
                    attempt,
                    state,
                    Map.of("approvalRequestId", c.approval, "by", u.actor()));
            if (approve) {
                current(
                        db.update(
                                        "apState",
                                        "queued",
                                        now,
                                        u.tenant(),
                                        u.team(),
                                        c.job,
                                        attempt,
                                        "approval")
                                == 1);
                current(
                        db.update("apAdvance", now, u.tenant(), u.team(), c.job, attempt, c.rev)
                                == 1);
            } else facts.finish(u, c.job, attempt, "rejected", proof);
        } else if (c.action.equals("cancel")) {
            current(open && Set.of("approval", "queued").contains(job.text("state")));
            long now = System.currentTimeMillis();
            int n = db.update("apWithdraw", proof, now, now, u.tenant(), u.team(), c.job, attempt);
            current(n == (job.text("state").equals("approval") ? 1 : 0));
            facts.finish(u, c.job, attempt, "cancelled", proof);
        } else {
            current(!open && db.one("apTerminal", u.tenant(), u.team(), c.job, attempt) != null);
            long now = System.currentTimeMillis();
            current(db.update("apReopen", now, u.tenant(), u.team(), c.job, attempt, c.rev) == 1);
            db.update("apAttempt", u.tenant(), u.team(), c.job, attempt + 1, now, now);
            facts.event(u, c.job, attempt + 1, "retried", Map.of("previousAttempt", attempt));
            queue(u, c.job, attempt + 1, job.text("agent_id"));
        }
        var after = job(u, c.job);
        current(after.number("rev") == c.rev + 1);
        var receipt =
                Map.of(
                        "jobId",
                        c.job,
                        "attempt",
                        after.number("current_attempt"),
                        "revision",
                        after.number("rev"),
                        "state",
                        after.text("state"));
        String key = facts.put(u, "job.command", receipt);
        db.update(
                "apReceipt",
                u.tenant(),
                u.team(),
                u.actor(),
                c.command,
                c.job,
                attempt,
                c.action,
                c.approval,
                c.rev,
                c.digest,
                key,
                System.currentTimeMillis());
        return receipt;
    }
}
