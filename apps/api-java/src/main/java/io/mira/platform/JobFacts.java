package io.mira.platform;

import static io.mira.platform.Database.id;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;
import io.mira.platform.Environments.PathBinding;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** Server-only task operations. Callers hold the authority transaction throughout. */
final class JobFacts {
    private final Database db;
    private final Deployment deployment;
    private final Environments environments;
    private final Knowledge knowledge;

    JobFacts(Deployment deployment, Database db, Environments environments, Knowledge knowledge) {
        this.db = db;
        this.deployment = deployment;
        this.environments = environments;
        this.knowledge = knowledge;
    }

    static void valid(boolean ok) {
        if (!ok) throw new Failure(409, "RECONFIRM_REQUIRED");
    }

    String put(Actor u, String schema, Object payload) {
        String key = id();
        long now = System.currentTimeMillis();
        byte[] data = Json.bytes(payload);
        byte[] sealed = deployment.secrets.seal(aad(u, key, schema), data);
        db.update(
                "cvPut",
                u.tenant(),
                u.team(),
                key,
                schema,
                Secrets.hash(data),
                data.length,
                deployment.keyName,
                sealed,
                now,
                now);
        return key;
    }

    private String aad(Actor u, String key, String schema) {
        return String.join("\n", u.tenant(), u.team(), "@jobs:" + schema, key);
    }

    ObjectNode read(Actor u, String key, String schema) {
        Row row = db.one("cvRead", u.tenant(), u.team(), key, schema);
        if (row == null) throw Failure.unavailable();
        return deployment.secrets.open(
                aad(u, key, schema), row.bytes("cipher_body"), row.text("digest"));
    }

    ObjectNode request(Actor u, String jobId) {
        return read(u, job(u, jobId).text("request_body"), "job.submission");
    }

    Row job(Actor u, String jobId) {
        Row row = db.one("cvJob", u.tenant(), u.team(), jobId);
        if (row == null) throw Failure.invisible();
        return row;
    }

    long event(Actor u, String jobId, long attempt, String eventType, Object payload) {
        long seq = job(u, jobId).number("next_seq"), now = System.currentTimeMillis();
        String detail = put(u, "job.event", payload);
        db.update(
                "cvEvent", u.tenant(), u.team(), jobId, seq, attempt, id(), eventType, detail, now);
        valid(db.update("cvSeq", now, u.tenant(), u.team(), jobId, seq) == 1);
        return seq;
    }

    record Path(
            PathBinding entry,
            String declaration,
            String suite,
            String release,
            boolean knowledge,
            String spec) {
        String digest() {
            var b = entry.binding();
            return Secrets.hash(
                    entry.pathId(),
                    Objects.toString(entry.parentPath(), ""),
                    Objects.toString(entry.linkId(), ""),
                    b.agentId(),
                    Long.toString(b.agentVersion()),
                    b.environmentId(),
                    Long.toString(b.environmentVersion()),
                    b.suiteId(),
                    b.suiteVersion(),
                    declaration,
                    suite,
                    release,
                    Boolean.toString(knowledge));
        }
    }

    record Plan(List<Path> paths, long auth, String fingerprint, long knowledgeRevision) {}

    Plan resolve(Actor u, String agentId, long agentVersion) {
        var paths = new ArrayList<Path>();
        var hashes = new ArrayList<String>();
        hashes.add("bindings-v1");
        for (var p : environments.resolvePaths(u, agentId, agentVersion)) {
            var b = p.binding();
            Row row = db.one("cvSuite", u.tenant(), u.team(), b.agentId(), b.agentVersion());
            if (row == null) throw Failure.invisible();
            Path path =
                    new Path(
                            p,
                            row.text("declaration_hash"),
                            row.text("suite_hash"),
                            row.text("release_hash"),
                            row.number("use_kb") == 1,
                            row.text("spec"));
            paths.add(path);
            hashes.add(path.digest());
        }
        if (paths.isEmpty() || !paths.getFirst().entry.pathId().equals("root"))
            throw Failure.unavailable();
        long knowledgeRevision = 0;
        if (paths.stream().anyMatch(Path::knowledge)) {
            if (!u.read()) throw Failure.forbidden();
            Row binding = db.one("current", u.tenant());
            if (binding == null || !knowledge.readyBinding(u)) throw Failure.unavailable();
            knowledgeRevision = binding.number("rev");
        }
        Row auth = db.one("authorized", u.tenant(), u.team(), u.actor(), u.accountId());
        if (auth == null) throw Failure.forbidden();
        return new Plan(
                List.copyOf(paths),
                auth.number("access_rev"),
                Secrets.hash(hashes.toArray(String[]::new)),
                knowledgeRevision);
    }

    void persist(Actor u, String session, Plan plan) {
        for (Path p : plan.paths) {
            var entry = p.entry;
            var b = entry.binding();
            db.update(
                    "cvPath",
                    u.tenant(),
                    u.team(),
                    session,
                    entry.pathId(),
                    entry.parentPath(),
                    entry.linkId(),
                    b.agentId(),
                    b.agentVersion(),
                    b.environmentId(),
                    b.environmentVersion(),
                    b.suiteId(),
                    b.suiteVersion(),
                    p.declaration,
                    p.suite,
                    plan.auth,
                    System.currentTimeMillis());
        }
    }

    void recheck(Actor u, String session, String fingerprint, Plan plan) {
        List<Row> rows = db.all("cvPaths", u.tenant(), u.team(), session);
        valid(fingerprint.equals(plan.fingerprint) && rows.size() == plan.paths.size());
        for (var p : plan.paths) {
            var entry = p.entry;
            var b = entry.binding();
            valid(
                    rows.stream()
                            .anyMatch(
                                    r ->
                                            entry.pathId().equals(r.text("path_id"))
                                                    && b.agentId().equals(r.text("agent_id"))
                                                    && b.agentVersion() == r.number("agent_ver")
                                                    && Objects.equals(
                                                            entry.parentPath(),
                                                            r.text("parent_path"))
                                                    && Objects.equals(
                                                            entry.linkId(), r.text("link_id"))
                                                    && b.environmentId()
                                                            .equals(r.text("environment_id"))
                                                    && b.environmentVersion() == r.number("env_ver")
                                                    && b.suiteId().equals(r.text("suite_id"))
                                                    && b.suiteVersion().equals(r.text("suite_ver"))
                                                    && p.declaration.equals(
                                                            r.text("declaration_hash"))
                                                    && p.suite.equals(r.text("suite_hash"))
                                                    && plan.auth == r.number("auth_rev")));
        }
    }

    void verify(Actor u, String jobId) {
        Row job = job(u, jobId);
        Actor owner = deployment.principal(u.tenant(), u.team(), job.text("owner_id")).actor();
        Plan plan = resolve(owner, job.text("agent_id"), job.number("agent_ver"));
        valid(
                "open".equals(job.text("session_state"))
                        && job.number("round_no") == job.number("current_round")
                        && plan.auth == job.number("auth_rev"));
        if (plan.knowledgeRevision > 0) {
            var revision = request(owner, jobId).path("knowledgeRevision");
            valid(revision.isIntegralNumber() && revision.longValue() == plan.knowledgeRevision);
        }
        recheck(owner, job.text("session_id"), job.text("binding_hash"), plan);
    }

    // Only never-claimed attempts may finish without a separate release receipt.
    void finish(Actor u, String jobId, long attempt, String state, String proof) {
        if (!List.of("cancelled", "rejected", "error").contains(state)) throw Failure.invalid();
        long now = System.currentTimeMillis(),
                seq = event(u, jobId, attempt, "closed", Map.of("state", state));
        valid(
                db.update(
                                "cvFinish",
                                state,
                                now,
                                proof,
                                seq,
                                now,
                                now,
                                u.tenant(),
                                u.team(),
                                jobId,
                                attempt)
                        == 1);
        close(u, jobId, attempt, state, "", now);
    }

    void close(Actor u, String jobId, long attempt, String state, String text, long now) {
        valid(db.update("cvClose", now, now, u.tenant(), u.team(), jobId, attempt) == 1);
        String body = put(u, "job.answer", Map.of("text", text));
        db.update(
                "cvSnapshot",
                u.tenant(),
                u.team(),
                jobId,
                attempt,
                body,
                text.length(),
                Secrets.hash(text),
                now,
                state.equals("done") ? "delivered" : "blocked",
                now,
                now);
        String envelope =
                put(u, "job.notice", Map.of("jobId", jobId, "attempt", attempt, "state", state));
        String digest =
                db.one("cvRead", u.tenant(), u.team(), envelope, "job.notice").text("digest");
        db.update(
                "cvOut",
                u.tenant(),
                u.team(),
                id(),
                jobId,
                attempt,
                digest,
                envelope,
                now,
                now,
                now);
    }
}
