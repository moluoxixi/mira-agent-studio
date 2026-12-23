package io.mira.platform;

import static io.mira.platform.Fields.*;
import static io.mira.platform.JobFacts.valid;
import static io.mira.platform.RuntimeTypes.*;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** An optional loopback reference node. It can read only the currently leased author's material. */
final class NodeService {
    private final Deployment deployment;
    private final Database db;
    private final JobFacts facts;
    private final Knowledge knowledge;
    private final RuntimeJobs jobs;
    private final Workspace workspace;
    private final Permissions permissions;

    NodeService(
            Deployment deployment,
            Database db,
            JobFacts facts,
            Knowledge knowledge,
            RuntimeJobs jobs,
            Workspace workspace) {
        this.deployment = deployment;
        this.db = db;
        this.facts = facts;
        this.knowledge = knowledge;
        this.jobs = jobs;
        this.workspace = workspace;
        this.permissions = new Permissions(db);
    }

    Object handle(String header, String op, ObjectNode input) {
        var g = NodeProtocol.grant(deployment, header);
        if (op.equals("claim")) {
            shape(input, "requestId");
            return db.transaction(() -> jobs.claim(g, id(input, "requestId")));
        }
        var t = NodeProtocol.ticket(input.path("ticket"));
        if (op.equals("context")) {
            shape(input, "ticket");
            return context(header, g, t);
        }
        return db.transaction(
                () ->
                        switch (op) {
                            case "status" -> {
                                shape(input, "ticket");
                                yield jobs.status(g, t);
                            }
                            case "mount" -> {
                                shape(input, "ticket", "mount", "resourceId", "mountProof");
                                yield jobs.mount(
                                        g,
                                        t,
                                        NodeProtocol.mount(input.path("mount")),
                                        id(input, "resourceId"),
                                        NodeProtocol.digest(input, "mountProof"));
                            }
                            case "freeze" -> {
                                shape(input, "ticket");
                                jobs.verify(g, t);
                                review(g, t);
                                yield jobs.freeze(g, t);
                            }
                            case "save" -> {
                                var data = NodeProtocol.save(input);
                                jobs.verify(g, t);
                                valid(review(g, t).historyHash.equals(data.historyHash()));
                                yield jobs.save(g, t, data);
                            }
                            case "release", "abort" -> {
                                var cleanup = NodeProtocol.cleanup(input);
                                var state = jobs.status(g, t).get("state");
                                boolean abort = op.equals("abort");
                                String answer = "";
                                if (!abort && !"done".equals(state) && !"error".equals(state)) {
                                    valid(
                                            "finalizing".equals(state)
                                                    && workspace.version(g, t) > 0);
                                    try {
                                        jobs.verify(g, t);
                                        answer = review(g, t).answer();
                                    } catch (RuntimeException e) {
                                        // The original node may record a release after withdrawal,
                                        // but never deliver an answer.
                                        abort = true;
                                    }
                                }
                                if (abort)
                                    db.update(
                                            "ndReject",
                                            System.currentTimeMillis(),
                                            g.tenant(),
                                            g.team(),
                                            t.jobId(),
                                            t.runId());
                                yield jobs.release(g, t, cleanup, abort, answer);
                            }
                            default -> throw Failure.invisible();
                        });
    }

    private record Owner(Row job, Actor actor) {}

    private Owner owner(NodeGrant g, Ticket t) {
        Row job = db.one("cvJob", g.tenant(), g.team(), t.jobId());
        if (job == null || job.number("current_attempt") != t.attempt()) throw Failure.invisible();
        Actor actor = deployment.principal(g.tenant(), g.team(), job.text("owner_id")).actor();
        permissions.authorize(actor);
        return new Owner(job, actor);
    }

    private record Plan(
            Actor u,
            String sessionId,
            long round,
            String question,
            boolean useKnowledge,
            String historyHash,
            boolean remote,
            boolean prior) {}

    private Plan plan(NodeGrant g, Ticket t) {
        jobs.verify(g, t);
        Owner owner = owner(g, t);
        Row job = owner.job;
        Actor u = owner.actor;
        valid(job.text("state").equals("running"));
        String question = string(facts.request(u, t.jobId()), "text");
        Row release =
                db.one(
                        "cvSuite",
                        g.tenant(),
                        g.team(),
                        job.text("agent_id"),
                        job.number("agent_ver"));
        if (release == null) throw Failure.unavailable();
        boolean useKnowledge = release.number("use_kb") == 1;
        String session = job.text("session_id");
        long round = job.number("round_no");
        String historyHash =
                Secrets.hash(
                        "history-v1",
                        workspace.plan(g, t).historyHash(),
                        session,
                        Long.toString(round),
                        question);
        Row step = db.one("ndStep", g.tenant(), g.team(), t.jobId(), t.runId());
        if (step != null) {
            valid(
                    step.text("state").equals("confirmed")
                            && step.text("request_hash").equals(historyHash));
            return new Plan(
                    u, session, round, question, useKnowledge, historyHash, false, true);
        }
        long now = System.currentTimeMillis();
        db.update("ndIntent", g.tenant(), g.team(), t.jobId(), t.runId(), historyHash, now, now);
        return new Plan(u, session, round, question, useKnowledge, historyHash, useKnowledge, false);
    }

    private Object context(String header, NodeGrant g, Ticket t) {
        Plan plan = db.transaction(() -> plan(g, t));
        Runnable verify =
                () -> {
                    if (!g.equals(NodeProtocol.grant(deployment, header)))
                        throw Failure.forbidden();
                    jobs.verify(g, t);
                    valid(facts.job(plan.u, t.jobId()).text("state").equals("running"));
                };
        try {
            // Never wait on a provider while the SQLite transaction is open.
            if (plan.remote) knowledge.forRun(plan.u, t.runId(), plan.question, verify);
            return db.transaction(
                    () -> {
                        verify.run();
                        if (!plan.prior) {
                            String content =
                                    facts.put(
                                            plan.u,
                                            "job.retrieval",
                                            Map.of(
                                                    "historyHash",
                                                    plan.historyHash,
                                                    "useKnowledge",
                                                    plan.useKnowledge));
                            String proof =
                                    db.one("cvRead", g.tenant(), g.team(), content, "job.retrieval")
                                            .text("digest");
                            valid(
                                    db.update(
                                                    "ndAccept",
                                                    content,
                                                    proof,
                                                    System.currentTimeMillis(),
                                                    g.tenant(),
                                                    g.team(),
                                                    t.jobId(),
                                                    t.runId())
                                            == 1);
                        }
                        return Map.of(
                                "sessionId",
                                plan.sessionId,
                                "round",
                                plan.round,
                                "question",
                                plan.question,
                                "useKnowledge",
                                plan.useKnowledge,
                                "historyHash",
                                plan.historyHash,
                                "items",
                                review(g, t).items);
                    });
        } catch (RuntimeException e) {
            if (!plan.prior)
                db.transaction(
                        () ->
                                db.update(
                                        "ndReject",
                                        System.currentTimeMillis(),
                                        g.tenant(),
                                        g.team(),
                                        t.jobId(),
                                        t.runId()));
            throw e;
        }
    }

    private record Evidence(String historyHash, boolean useKnowledge, List<ObjectNode> items) {
        String answer() {
            if (!useKnowledge) return "隔离演练完成，本轮提问已保存。未调用模型。";
            if (items.isEmpty()) return "在获准资料中未找到匹配内容。";
            return "首条获准资料原文\n" + string(items.getFirst(), "text");
        }
    }

    private Evidence review(NodeGrant g, Ticket t) {
        return evidence(owner(g, t).actor, t.jobId(), t.runId());
    }

    private Evidence evidence(Actor u, String jobId, String runId) {
        String tenant = u.tenant(), team = u.team();
        Row step = db.one("ndStep", tenant, team, jobId, runId);
        valid(
                step != null
                        && "confirmed".equals(step.text("state"))
                        && step.text("result_id") != null);
        Row sealed = db.one("cvRead", tenant, team, step.text("result_id"), "job.retrieval");
        if (sealed == null || !sealed.text("digest").equals(step.text("proof_ref")))
            throw Failure.invisible();
        ObjectNode body = facts.read(u, step.text("result_id"), "job.retrieval");
        String historyHash = string(body, "historyHash");
        boolean useKnowledge = bool(body, "useKnowledge");
        if (!historyHash.equals(step.text("request_hash"))) throw Failure.invisible();
        var items = new ArrayList<ObjectNode>();
        if (useKnowledge) {
            if (!u.read()) throw Failure.forbidden();
            List<Row> rows = db.all("ndRetrieval", tenant, team, runId, u.actor());
            if (rows.size() != 1) throw Failure.invisible();
            Row r = rows.getFirst();
            if (r.number("rev") != r.number("access_rev")
                    || !r.text("state").equals("ready")
                    || !knowledge.readyBinding(u)) throw Failure.invisible();
            List<Row> refs = db.all("ndSources", tenant, team, r.text("retrieval_id"));
            if (!(r.text("result").equals("empty") && refs.isEmpty())
                    && !(r.text("result").equals("hit") && !refs.isEmpty() && refs.size() <= 4))
                throw Failure.invisible();
            for (Row ref : refs) {
                String key = ref.text("excerpt_id");
                items.add(knowledge.readForRun(u, key));
            }
        }
        return new Evidence(historyHash, useKnowledge, items);
    }

    Object answer(String header, ObjectNode input, boolean checkOnly) {
        Actor u = deployment.authenticate(header).actor();
        shape(input, "jobId");
        String jobId = id(input, "jobId");
        return db.transaction(
                () -> {
                    permissions.authorize(u);
                    Row row = db.one("ndAnswer", u.tenant(), u.team(), jobId, u.actor());
                    if (row == null) throw Failure.invisible();
                    Evidence evidence = evidence(u, jobId, row.text("run_id"));
                    String text = string(facts.read(u, row.text("body_id"), "job.answer"), "text");
                    if (row.number("utf16_end") != text.length()
                            || !row.text("prefix_hash").equals(Secrets.hash(text))
                            || !text.equals(evidence.answer())) throw Failure.invisible();
                    if (checkOnly) return Map.of("visible", true);
                    permissions.audit(
                            u,
                            "job.answer",
                            "allowed",
                            jobId,
                            row.text("run_id"),
                            "config",
                            null,
                            null);
                    return Map.of("text", text, "items", evidence.items);
                });
    }
}
