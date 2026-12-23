package io.mira.platform;

import static io.mira.platform.AuthorizationStore.*;
import static io.mira.platform.Fields.*;
import static io.mira.platform.JobFacts.valid;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;
import io.mira.platform.EnterpriseIdentity.Person;

import java.security.MessageDigest;
import java.util.*;

final class AgentWork {
    private final EnterpriseIdentity identity;
    private final AuthorizationStore store;
    private final Deployment deployment;
    private final Database db;
    private final JobFacts facts;
    private final Approvals approvals;
    private final JsonNode controller;
    private final String tenant, team;

    AgentWork(
            EnterpriseIdentity identity,
            Deployment deployment,
            Database db,
            JobFacts facts,
            Approvals approvals) {
        this.identity = identity;
        this.store = identity.store;
        this.db = db;
        this.facts = facts;
        this.approvals = approvals;
        this.deployment = deployment;
        controller = store.config.path("controller");
        tenant = store.tenant;
        team = store.team;
    }

    boolean linked(ObjectNode t) {
        return !string(t, "chain").equals("workbench");
    }

    private record Evidence(Actor owner, Row job, String approval) {}

    private Evidence evidence(Person p, String job, long attempt) {
        valid(controller.isObject() && p.actions().contains("platform.run"));
        var u = deployment.principal(tenant, team, p.actor()).actor();
        new Permissions(db).authorize(u);
        var row = facts.job(u, job);
        valid(
                row.text("owner_id").equals(p.actor())
                        && row.number("current_attempt") == attempt
                        && row.fields().get("closed_ms") == null);
        facts.verify(u, job);
        return new Evidence(u, row, approvals.executionProof(u, job, attempt));
    }

    private record Plan(List<Row> paths, String chain) {}

    private Plan plan(Person p, Evidence e, String step, String action, String digest) {
        var paths = db.all("cvPaths", tenant, team, e.job.text("session_id"));
        var targets =
                paths.stream()
                        .filter(
                                r ->
                                        r.text("agent_id").equals(step)
                                                && ("root".equals(r.text("path_id"))
                                                        || "root".equals(r.text("parent_path"))))
                        .toList();
        valid(targets.size() == 1);
        var root =
                paths.stream()
                        .filter(r -> r.text("path_id").equals("root"))
                        .findFirst()
                        .orElseThrow(Failure::unavailable);
        var target = targets.getFirst();
        var plan = root == target ? List.of(root) : List.of(root, target);
        for (var path : plan) {
            var rights =
                    controller
                            .get("grants")
                            .valueStream()
                            .filter(
                                    x ->
                                            id(x, "agentId").equals(path.text("agent_id"))
                                                    && positive(x, "agentVersion")
                                                            == path.number("agent_ver"))
                            .toList();
            allow(
                    rights.size() == 1
                            && positive(rights.getFirst(), "until") > now()
                            && p.actions().contains(action)
                            && rights.getFirst()
                                    .path("actions")
                                    .valueStream()
                                    .anyMatch(a -> action.equals(a.asText())));
        }
        return new Plan(
                plan,
                hash(
                        text(
                                List.of(
                                        id(controller, "id"),
                                        e.job.text("binding_hash"),
                                        e.job.text("job_id"),
                                        e.job.number("current_attempt"),
                                        e.approval,
                                        target.text("path_id"),
                                        digest))));
    }

    private List<Row> runs(String job, long attempt) {
        return db.all("azRuns", tenant, team, job, attempt, id(controller, "id"));
    }

    private Object summary(List<Row> runs) {
        return Map.of(
                "leaseId",
                runs.getFirst().text("lease_id"),
                "expiresAt",
                runs.getFirst().number("expires_ms"),
                "runs",
                runs.stream()
                        .map(
                                r ->
                                        Map.of(
                                                "runId",
                                                r.text("run_id"),
                                                "agentId",
                                                r.text("agent_id"),
                                                "agentVersion",
                                                r.number("agent_ver"),
                                                "suiteId",
                                                r.text("suite_id"),
                                                "suiteVersion",
                                                r.text("suite_ver"),
                                                "environmentId",
                                                r.text("environment_id"),
                                                "environmentVersion",
                                                r.number("env_ver")))
                        .toList());
    }

    private Object restored(Person p, ObjectNode x, String job, long attempt) {
        shape(x, "op", "jobId", "attempt", "leaseId", "runId", "instanceId", "checkpoint");
        String lease = id(x, "leaseId"),
                run = id(x, "runId"),
                instance = id(x, "instanceId"),
                checkpoint = id(x, "checkpoint");
        require(checkpoint.length() == 43);
        return db.transaction(
                () -> {
                    var e = evidence(p, job, attempt);
                    var prior =
                            db.one(
                                    "azResumePrior",
                                    tenant,
                                    team,
                                    job,
                                    attempt - 1,
                                    id(controller, "id"));
                    var rows = runs(job, attempt);
                    valid(
                            rows.size() == 1
                                    && prior != null
                                    && prior.text("state").equals("consumed")
                                    && prior.number("next_attempt") == attempt
                                    && checkpoint.equals(prior.text("save_ref")));
                    var current = rows.getFirst();
                    valid(
                            run.equals(current.text("run_id"))
                                    && lease.equals(current.text("lease_id"))
                                    && current.text("state").equals("active")
                                    && current.fields().get("ended_ms") == null
                                    && current.number("expires_ms") > System.currentTimeMillis());
                    String task = current.text("wait_id"),
                            proof =
                                    hash(
                                            text(
                                                    List.of(
                                                            "restored",
                                                            job,
                                                            attempt,
                                                            lease,
                                                            run,
                                                            checkpoint,
                                                            instance)));
                    if (db.update(
                                    "azMountAccept",
                                    proof,
                                    System.currentTimeMillis(),
                                    tenant,
                                    team,
                                    job,
                                    task)
                            == 1) {
                        facts.event(
                                e.owner,
                                job,
                                attempt,
                                "session.restored",
                                Map.of(
                                        "step",
                                        task,
                                        "run",
                                        run,
                                        "checkpoint",
                                        checkpoint,
                                        "proof",
                                        proof));
                    } else {
                        var saved = db.one("azMountEvidence", tenant, team, job, task);
                        valid(saved != null && proof.equals(saved.text("proof_ref")));
                    }
                    return Map.of("restored", true);
                });
    }

    private void resume(
            Person p, ObjectNode x, String job, long attempt, String agent, String digest) {
        var prior = x.get("resume");
        shape(prior, "task", "runId", "checkpoint", "releaseRef");
        String task = id(prior, "task"),
                checkpoint = id(prior, "checkpoint"),
                release = id(prior, "releaseRef");
        require(checkpoint.length() == 43 && release.length() == 43);
        long previous = attempt - 1, at = System.currentTimeMillis();
        valid(
                previous == 1
                        && !x.has("completion")
                        && string(x, "action").equals("stock.read")
                        && !task.equals(id(x, "id")));
        var old = db.one("azResumePrior", tenant, team, job, previous, id(controller, "id"));
        valid(
                old != null
                        && id(prior, "runId").equals(old.text("run_id"))
                        && checkpoint.equals(old.text("save_ref"))
                        && release.equals(old.text("outcome_ref"))
                        && task.equals(old.text("wait_id"))
                        && db.one("apRequired", tenant, team, job) == null);
        var draft =
                store.row(
                        """
                        SELECT chain,state FROM business_task WHERE id=? AND execution=? AND attempt=? AND step=?
                          AND action='stock.read' AND origin_hash=? AND session=? AND revision IN (1,2)
                          AND NOT EXISTS (SELECT 1 FROM dispatch_permit WHERE task=business_task.id)
                        """,
                        task,
                        job,
                        previous,
                        agent,
                        digest,
                        p.session());
        valid(draft != null && Secrets.hash(id(draft, "chain")).equals(old.text("request_hash")));
        if (old.text("state").equals("ready")) {
            var before = evidence(p, job, previous);
            valid(
                    db.one("azSingle", tenant, team, job) != null
                            && plan(p, before, agent, "stock.read", digest)
                                    .chain
                                    .equals(id(draft, "chain")));
            String result =
                    facts.put(
                            before.owner, "job.tool", Map.of("task", task, "state", "superseded"));
            valid(
                    db.update(
                                    "azResolveSteps",
                                    "skipped",
                                    result,
                                    checkpoint,
                                    at,
                                    tenant,
                                    team,
                                    job)
                            == 1);
            valid(db.update("azConsumePrior", at, tenant, team, job, previous, task) == 1);
            valid(db.update("azSupersede", at, at, tenant, team, job, previous) == 1);
            db.update("apAttempt", tenant, team, job, attempt, at, at);
            valid(db.update("azMove", at, tenant, team, job, previous) == 1);
            facts.event(
                    before.owner,
                    job,
                    attempt,
                    "session.resuming",
                    Map.of("prior", task, "step", id(x, "id")));
        } else valid(old.text("state").equals("consumed") && old.number("next_attempt") == attempt);
        if (string(draft, "state").equals("draft"))
            valid(
                    store.run(
                                    "UPDATE business_task SET"
                                        + " state='cancelled',settled=1,revision=revision+1 WHERE"
                                        + " id=? AND state='draft' AND revision=1",
                                    task)
                            == 1);
        else
            valid(
                    old.text("state").equals("consumed")
                            && string(draft, "state").equals("cancelled"));
    }

    Object request(String auth, ObjectNode x) {
        if (!controller.isObject()
                || !MessageDigest.isEqual(
                        auth.getBytes(UTF_8),
                        basic(id(controller, "id"), id(controller, "key")).getBytes(UTF_8)))
            throw new Failure(401, "UNAUTHENTICATED");
        String job = id(x, "jobId");
        long attempt = positive(x, "attempt");
        var origin =
                store.row(
                        "SELECT * FROM agent_origin WHERE job=? AND tenant=? AND team=?",
                        job,
                        tenant,
                        team);
        if (origin == null) throw Failure.invisible();
        settle();
        if (string(x, "op").equals("restored"))
            return restored(identity.current(string(origin, "session")), x, job, attempt);
        if (string(x, "op").equals("propose")) {
            var p = identity.current(string(origin, "session"));
            boolean receipt = x.has("completion");
            if (receipt) require(string(x, "completion").equals("receipt"));
            shape(
                    x.deepCopy().without(List.of("completion", "resume")),
                    "op",
                    "jobId",
                    "attempt",
                    "id",
                    "agentId",
                    "action",
                    "args");
            String args = BusinessTasks.normalize(p, x),
                    action = string(x, "action"),
                    agent = id(x, "agentId"),
                    task = id(x, "id");
            String digest =
                    hash(text(receipt ? List.of(action, args, "receipt") : List.of(action, args)));
            return store.transaction(
                    () ->
                            db.transaction(
                                    () -> {
                                        if (x.has("resume"))
                                            resume(p, x, job, attempt, agent, digest);
                                        else {
                                            var old =
                                                    db.one(
                                                            "azResumePrior",
                                                            tenant,
                                                            team,
                                                            job,
                                                            attempt - 1,
                                                            id(controller, "id"));
                                            valid(
                                                    old == null
                                                            || old.fields().get("next_attempt")
                                                                    == null);
                                        }
                                        var e = evidence(p, job, attempt);
                                        var plan = plan(p, e, agent, action, digest);
                                        String session = e.job.text("session_id"),
                                                manifest = Secrets.hash(plan.chain);
                                        long at = System.currentTimeMillis();
                                        var rows = runs(job, attempt);
                                        if (!rows.isEmpty()) {
                                            var first = rows.getFirst();
                                            valid(
                                                    rows.size() == plan.paths.size()
                                                            && first.text("wait_id").equals(task)
                                                            && first.text("manifest_hash")
                                                                    .equals(manifest)
                                                            && first.fields().get("ended_ms")
                                                                    == null
                                                            && first.number("expires_ms") > at);
                                        } else {
                                            valid(
                                                    db.update(
                                                                    x.has("resume")
                                                                            ? "azResumeClaim"
                                                                            : "azClaim",
                                                                    at,
                                                                    at,
                                                                    tenant,
                                                                    team,
                                                                    job,
                                                                    attempt,
                                                                    at)
                                                            == 1);
                                            db.update(
                                                    "rjJobLease",
                                                    tenant,
                                                    team,
                                                    job,
                                                    attempt,
                                                    1,
                                                    random(),
                                                    id(controller, "id"),
                                                    at,
                                                    at + 300000,
                                                    at,
                                                    at);
                                            String root = random();
                                            for (var path : plan.paths) {
                                                String pathId = path.text("path_id"),
                                                        child =
                                                                pathId.equals("root")
                                                                        ? null
                                                                        : random();
                                                if (child != null) {
                                                    db.update(
                                                            "azStep",
                                                            tenant,
                                                            team,
                                                            job,
                                                            child,
                                                            "delegate",
                                                            manifest,
                                                            at,
                                                            at);
                                                    db.update(
                                                            "azDelegate",
                                                            tenant,
                                                            team,
                                                            child,
                                                            session,
                                                            job,
                                                            child,
                                                            pathId,
                                                            Secrets.hash(pathId),
                                                            manifest,
                                                            at,
                                                            at);
                                                }
                                                db.update(
                                                        "azRun",
                                                        tenant,
                                                        team,
                                                        child == null ? root : random(),
                                                        session,
                                                        job,
                                                        attempt,
                                                        child == null ? null : root,
                                                        child,
                                                        pathId,
                                                        random(),
                                                        at,
                                                        at);
                                            }
                                            db.update(
                                                    "azStep", tenant, team, job, task, "tool",
                                                    manifest, at, at);
                                            String requirements =
                                                    facts.put(
                                                            e.owner,
                                                            "job.handover",
                                                            Map.of(
                                                                    "step",
                                                                    task,
                                                                    "chain",
                                                                    plan.chain,
                                                                    "paths",
                                                                    plan.paths.stream()
                                                                            .map(
                                                                                    row ->
                                                                                            row
                                                                                                    .text(
                                                                                                            "path_id"))
                                                                            .toList()));
                                            db.update(
                                                    "azWait",
                                                    tenant,
                                                    team,
                                                    task,
                                                    job,
                                                    attempt,
                                                    p.actor(),
                                                    e.job.number("auth_rev"),
                                                    requirements,
                                                    manifest,
                                                    at,
                                                    at);
                                            facts.event(
                                                    e.owner,
                                                    job,
                                                    attempt,
                                                    "tool.proposed",
                                                    Map.of("step", task, "agent", agent));
                                        }
                                        store.run(
                                                """
                                                INSERT OR IGNORE INTO business_task(id,tenant,team,actor,session,action,args,origin_hash,chain,state,created,execution,attempt,step,occurrence)
                                                VALUES(?,?,?,?,?,?,?,?,?,'draft',?,?,?,?,?)
                                                """,
                                                task,
                                                tenant,
                                                team,
                                                p.actor(),
                                                p.session(),
                                                action,
                                                args,
                                                digest,
                                                plan.chain,
                                                at,
                                                job,
                                                attempt,
                                                agent,
                                                x.has("resume") ? 2 : 1);
                                        valid(
                                                store.row(
                                                                "SELECT 1 FROM business_task WHERE"
                                                                    + " id=? AND execution=? AND"
                                                                    + " chain=? AND session=? AND"
                                                                    + " state='draft'",
                                                                task,
                                                                job,
                                                                plan.chain,
                                                                p.session())
                                                        != null);
                                        if (receipt) {
                                            valid(
                                                    action.equals("stock.submit")
                                                            && db.one("azSingle", tenant, team, job)
                                                                    != null);
                                            store.run(
                                                    "INSERT OR IGNORE INTO agent_answer(task)"
                                                            + " VALUES(?)",
                                                    task);
                                        }
                                        return summary(runs(job, attempt));
                                    }));
        }
        require(string(x, "op").equals("release"));
        shape(x, "op", "jobId", "attempt", "runId", "leaseId", "checkpoint", "releaseRef");
        String run = id(x, "runId"),
                lease = id(x, "leaseId"),
                checkpoint = id(x, "checkpoint"),
                release = id(x, "releaseRef");
        require(checkpoint.length() == 43 && release.length() == 43);
        var t =
                store.row(
                        "SELECT * FROM business_task WHERE tenant=? AND team=? AND execution=? AND"
                                + " attempt=? AND chain<>'workbench' AND session=?",
                        tenant,
                        team,
                        job,
                        attempt,
                        string(origin, "session"));
        valid(t != null);
        var result =
                db.transaction(
                        () -> {
                            // Releasing this lease does not confer business access.
                            String actor = id(t, "actor");
                            var owner = deployment.principal(tenant, team, actor).actor();
                            var original = facts.job(owner, job);
                            valid(
                                    original.text("owner_id").equals(actor)
                                            && original.number("current_attempt") == attempt);
                            var row =
                                    runs(job, attempt).stream()
                                            .filter(r -> r.text("run_id").equals(run))
                                            .findFirst()
                                            .orElse(null);
                            long at = System.currentTimeMillis();
                            String task = id(t, "id");
                            valid(
                                    row != null
                                            && row.text("wait_id").equals(task)
                                            && row.text("lease_id").equals(lease)
                                            && row.text("manifest_hash")
                                                    .equals(Secrets.hash(id(t, "chain"))));
                            if ("released".equals(row.text("state"))) {
                                valid(
                                        checkpoint.equals(row.text("save_ref"))
                                                && release.equals(row.text("outcome_ref")));
                                return Map.of(
                                        "saved",
                                        true,
                                        "complete",
                                        row.fields().get("ended_ms") != null);
                            }
                            valid(
                                    row.fields().get("ended_ms") == null
                                            && row.number("expires_ms") > at
                                            && "active".equals(row.text("state")));
                            String progress =
                                    facts.put(
                                            owner,
                                            "job.checkpoint",
                                            Map.of(
                                                    "run",
                                                    run,
                                                    "path",
                                                    row.text("path_id"),
                                                    "checkpoint",
                                                    checkpoint,
                                                    "release",
                                                    release));
                            db.update(
                                    "azSeal",
                                    tenant,
                                    team,
                                    run,
                                    job,
                                    attempt,
                                    task,
                                    progress,
                                    checkpoint,
                                    at,
                                    at);
                            valid(
                                    db.update(
                                                    "azRelease",
                                                    release,
                                                    at,
                                                    tenant,
                                                    team,
                                                    job,
                                                    attempt,
                                                    run)
                                            == 1);
                            boolean complete =
                                    db.update("azPause", at, tenant, team, job, attempt) == 1;
                            if (complete) {
                                valid(
                                        db.update(
                                                        "azEndLease",
                                                        at,
                                                        at,
                                                        tenant,
                                                        team,
                                                        job,
                                                        attempt,
                                                        lease,
                                                        at)
                                                == 1);
                                valid(
                                        db.update(
                                                        "azWaitState",
                                                        "ready",
                                                        at,
                                                        tenant,
                                                        team,
                                                        job,
                                                        attempt,
                                                        task,
                                                        "collecting")
                                                == 1);
                                facts.event(
                                        owner, job, attempt, "tool.handover", Map.of("step", task));
                            }
                            return Map.of("saved", true, "complete", complete);
                        });
        if (result.get("complete")) settle();
        return result;
    }

    boolean validate(Person p, ObjectNode t, boolean continuing, boolean observe) {
        return db.transaction(
                () -> {
                    String job = id(t, "execution"), task = id(t, "id");
                    long attempt = positive(t, "attempt");
                    var e = evidence(p, job, attempt);
                    var plan = plan(p, e, id(t, "step"), string(t, "action"), id(t, "origin_hash"));
                    var rows = runs(job, attempt);
                    valid(
                            plan.chain.equals(id(t, "chain"))
                                    && rows.size() == plan.paths.size()
                                    && db.one("azValidate", tenant, team, job, attempt, task, task)
                                            != null);
                    for (int i = 0; i < rows.size(); i++)
                        valid(
                                rows.get(i)
                                                .text("path_id")
                                                .equals(plan.paths.get(i).text("path_id"))
                                        && rows.get(i)
                                                .text("manifest_hash")
                                                .equals(Secrets.hash(plan.chain)));
                    boolean complete =
                            e.job.text("state").equals("paused")
                                    && rows.stream()
                                            .allMatch(
                                                    r ->
                                                            r.text("wait_state").equals("ready")
                                                                    && r.text("state")
                                                                            .equals("released")
                                                                    && r.text("save_ref") != null
                                                                    && r.text("outcome_ref") != null
                                                                    && r.fields().get("ended_ms")
                                                                            != null);
                    if (!observe)
                        valid(
                                complete
                                        || (!continuing
                                                && e.job.text("state").equals("running")
                                                && rows.stream()
                                                        .allMatch(
                                                                r ->
                                                                        r.fields().get("ended_ms")
                                                                                        == null
                                                                                && r.number(
                                                                                                "expires_ms")
                                                                                        > System
                                                                                                .currentTimeMillis()
                                                                                && r.text("state")
                                                                                        .equals(
                                                                                                "active"))));
                    return complete;
                });
    }

    void settle() {
        store.run(
                """
                UPDATE business_task SET state='cancelled',revision=revision+1 WHERE tenant=? AND team=?
                 AND chain<>'workbench' AND settled=0 AND state IN ('draft','waiting','ready','expired')
                 AND NOT EXISTS(SELECT 1 FROM web_session s WHERE s.session=business_task.session AND s.revision=? AND s.revoked IS NULL AND s.expires>?)
                """,
                tenant,
                team,
                store.revision,
                now());
        var pending =
                store.rows(
                        "SELECT * FROM business_task WHERE tenant=? AND team=? AND"
                                + " chain<>'workbench' AND settled=0 AND state IN"
                                + " ('cancelled','finished')",
                        tenant,
                        team);
        for (var item : pending) finish(item);
    }

    String answer(ObjectNode t, Person p) {
        if (!linked(t)
                || !string(t, "state").equals("finished")
                || !p.actions().containsAll(List.of("stock.receipt", "platform.run"))) return null;
        var row = store.row("SELECT * FROM answer_evidence WHERE task=?", id(t, "id"));
        if (row == null) return null;
        return row.path("settled").asInt() == 1
                ? "closed"
                : row.path("eligible").asInt() == 1 ? "available" : "awaiting_receipt";
    }

    void complete(Person p, ObjectNode t, long revision) {
        String state = answer(t, p);
        claim("available".equals(state) || "closed".equals(state));
        if ("closed".equals(state)) return;
        store.transaction(
                () -> {
                    valid(
                            identity.local(p.session()) != null
                                    && validate(p, t, true, false)
                                    && db.one("azSingle", tenant, team, id(t, "execution"))
                                            != null);
                    String task = id(t, "id");
                    var row =
                            store.row(
                                    "SELECT * FROM answer_evidence WHERE task=? AND eligible=1",
                                    task);
                    valid(row != null);
                    String digest = hash(string(row, "receipt_result"));
                    valid(
                            store.run(
                                                    "UPDATE agent_answer SET"
                                                        + " decision=?,revision=?,accepted=? WHERE"
                                                        + " task=? AND decision IS NULL",
                                                    digest,
                                                    revision,
                                                    now(),
                                                    task)
                                            == 1
                                    || digest.equals(row.path("decision").asText())
                                            && row.path("revision").asLong() == revision);
                    return null;
                });
        finish(t);
    }

    void finish(ObjectNode t) {
        if (!linked(t) || !Set.of("cancelled", "finished").contains(string(t, "state"))) return;
        var answer =
                string(t, "state").equals("finished")
                        ? store.row("SELECT * FROM agent_answer WHERE task=?", id(t, "id"))
                        : null;
        if (answer != null && !answer.hasNonNull("decision")) return;
        boolean closed =
                db.transaction(
                        () -> {
                            String job = id(t, "execution"), task = id(t, "id");
                            long attempt = positive(t, "attempt"), at = System.currentTimeMillis();
                            String actor = id(t, "actor");
                            var u = deployment.principal(tenant, team, actor).actor();
                            var row = facts.job(u, job);
                            valid(
                                    row.text("owner_id").equals(actor)
                                            && row.number("current_attempt") == attempt);
                            if (row.fields().get("closed_ms") != null) return true;
                            if (!row.text("state").equals("paused")) return false;
                            if (answer != null)
                                valid(db.one("azSingle", tenant, team, job) != null);
                            boolean ok = string(t, "state").equals("finished");
                            String state = ok ? "done" : "cancelled",
                                    proof =
                                            Secrets.hash(
                                                    task
                                                            + "|"
                                                            + id(t, "chain")
                                                            + "|"
                                                            + string(t, "state")
                                                            + (answer != null
                                                                    ? "|" + id(answer, "decision")
                                                                    : ""));
                            valid(
                                    db.update(
                                                    "azWaitState",
                                                    ok ? "consumed" : "cancelled",
                                                    at,
                                                    tenant,
                                                    team,
                                                    job,
                                                    attempt,
                                                    task,
                                                    "ready")
                                            == 1);
                            String result =
                                    facts.put(
                                            u,
                                            "job.tool",
                                            Map.of("task", task, "state", string(t, "state")));
                            valid(
                                    db.update(
                                                    "azResolveSteps",
                                                    ok ? "confirmed" : "skipped",
                                                    result,
                                                    proof,
                                                    at,
                                                    tenant,
                                                    team,
                                                    job)
                                            > 0);
                            db.update("azResolveDelegate", state, at, tenant, team, job);
                            long seq =
                                    facts.event(u, job, attempt, "closed", Map.of("state", state));
                            valid(
                                    db.update(
                                                    "azFinish",
                                                    state,
                                                    at,
                                                    proof,
                                                    seq,
                                                    at,
                                                    at,
                                                    tenant,
                                                    team,
                                                    job,
                                                    attempt)
                                            == 1);
                            facts.close(
                                    u,
                                    job,
                                    attempt,
                                    state,
                                    answer != null
                                            ? "已按仓储出库回执办结，请在任务中心查看原单。"
                                            : ok ? "本次工具调用已结束。请在任务中心核对业务进度和回执。" : "",
                                    at);
                            return true;
                        });
        if (closed)
            store.run(
                    "UPDATE business_task SET settled=1 WHERE id=? AND state=?",
                    id(t, "id"),
                    string(t, "state"));
    }
}
