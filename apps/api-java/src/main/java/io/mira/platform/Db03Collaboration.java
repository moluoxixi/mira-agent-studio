package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.assets.PlainText;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.Map;
import java.util.Set;

/** A delegation forwards the original question only. A free-form answer never enters the next model. */
final class Db03Collaboration {
    static final Map<String, Set<String>> ROUTES = Map.of("agents/collab", Set.of("list", "read"));
    static final String SAVED = "协作进度已保存";
    private final Database db;
    private final Db03Access access;
    private final Db03Collaborators collaborators;
    private final AgentContent assets;
    private final Db03JobAccess jobs;
    private final Db03Model models;
    private final Db03ChildRuns runs;

    Db03Collaboration(
            Db03JobAccess jobs, AgentContent assets, Db03Model models, Db03ChildRuns runs) {
        this.db = jobs.db();
        this.access = jobs.access();
        this.collaborators = jobs.collaborators();
        this.assets = assets;
        this.jobs = jobs;
        this.models = models;
        this.runs = runs;
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        return db.transaction(
                () -> {
                    access.require(a, op);
                    if ("agents.collab.list".equals(op)) {
                        Fields.shape(in);
                        return Map.of("items", collaborators.visible(a));
                    }
                    Fields.shape(in, "jobId");
                    var job = Fields.id(in, "jobId");
                    jobs.requireJob(a, job, false);
                    var view = object();
                    var parent =
                            db.collaboration.read(
                                    new CollaborationStore.CollabParent(a.tenant(), job));
                    view.putObject("parent")
                            .put("amountE8", parent.amount_e8())
                            .put("released", parent.instances() == parent.released());
                    var result = view.putArray("items");
                    for (var item :
                            db.collaboration.list(
                                    new CollaborationStore.CollabItems(a.tenant(), job))) {
                        var card =
                                result.addObject()
                                        .put("agentId", item.target())
                                        .put("version", item.version())
                                        .put("step", item.step_id())
                                        .put("state", item.state())
                                        .put("released", item.ended_ms() != null)
                                        .put("amountE8", item.amount_e8());
                        if (item.result_id() != null) card.put("result", verdict(a, item));
                    }
                    return view;
                });
    }

    boolean pending(String tenant, String job) {
        return db.collaboration.read(new CollaborationStore.CollabWait(tenant, job)) != null;
    }

    void cancel(String tenant, String job) {
        var row = db.collaboration.read(new CollaborationStore.CollabWait(tenant, job));
        if (row == null) return;
        String id = row.delegation_id();
        changed(
                db.collaboration.write(
                        new CollaborationStore.CollabChange("aborted", tenant, id, "waiting")));
        changed(
                db.collaboration.write(
                        new CollaborationStore.CollabReceipt(
                                tenant,
                                id,
                                1,
                                "aborted",
                                null,
                                null,
                                null,
                                System.currentTimeMillis())));
    }

    private String verdict(Db03Actor a, Projections.ChildResult item) {
        return Fields.choice(
                access.content(a, "verdict", item.result_id()), "result", "通过", "不通过", "无法核实");
    }

    String review(Db03Actor a, DeploymentSelection selected, String execution, String job, String question, String wait, String receipt) {
        String parent = db.transaction(() -> runs.root(a.tenant(), execution).run_id());
        return review(a, selected, execution, job, parent, "review", PlainText.require(question, 6000), wait, receipt);
    }

    private String review(Db03Actor a, DeploymentSelection current, String execution, String job, String parent,
            String path, String question, String wait, String receipt) {
        var approved = new StringBuilder();
        int index = 0;
        for (var edge : current.config().path("collaborators")) {
            index++;
            String step = path + "-" + index;
            boolean inventory = edge.path("inventory").asBoolean(false);
            String pause = "input".equals(wait) || ("stock_lookup".equals(wait) && inventory)
                    ? ("input".equals(wait) ? "input" : "tool") : null;
            var check = begin(a, edge, execution, job, parent, step, pause);
            if (pause != null) return SAVED;
            String result = check.previous();
            if (result == null) result = run(a, check, execution, job, step, question, inventory ? receipt : null);
            if (Fields.bool(edge, "required") && !"通过".equals(result)) throw new Failure(409, "REVIEW_BLOCKED");
            approved.append("\n复核 ").append(index).append('：').append(result);
        }
        return wait == null ? approved.toString() : SAVED;
    }

    private record Check(DeploymentSelection child, String id, String run, String previous) {}

    private Check begin(Db03Actor a, JsonNode edge, String execution, String job, String parent, String step, String pause) {
        return db.transaction(
                () -> {
                    var root = runs.root(a.tenant(), execution);
                    if (!"running".equals(jobs.requireJob(a, job, false).state())) throw conflict();
                    var prior =
                            db.collaboration.read(
                                    new CollaborationStore.CollabPrevious(
                                            a.tenant(), job, step, 1));
                    var child = collaborators.target(a, edge, prior != null);
                    String original =
                            db.jobs
                                    .list(new JobsStore.JobInputs(a.tenant(), job))
                                    .getFirst()
                                    .digest();
                    var digest =
                            Secrets.hash(
                                    a.actor(),
                                    child.id(),
                                    child.release().digest(),
                                    step,
                                    original);
                    String paused = null;
                    if (prior != null) {
                        if (!digest.equals(prior.request_hash()))
                            throw new Failure(409, "SUBMISSION_CONFLICT");
                        if ("done".equals(prior.state()))
                            return new Check(
                                    child,
                                    prior.delegation_id(),
                                    prior.child_run(),
                                    verdict(a, prior));
                        if (!"waiting".equals(prior.state()))
                            throw new Failure(409, "REVIEW_BLOCKED");
                        paused = prior.delegation_id();
                        if (pause != null) return new Check(child, paused, prior.child_run(), null);
                    }
                    String id = runs.start(a, child, root, job, parent, step, digest, paused);
                    var result = new Check(child, id, runs.live(a.tenant(), id).child_run(), null);
                    if (pause != null)
                        runs.pause(a.tenant(), id, pause, child.basis().expires_ms());
                    return result;
                });
    }

    private String run(Db03Actor a, Check check, String execution, String job, String step, String question, String receipt) {
        var child = check.child();
        Runnable recheck =
                () -> {
                    runs.root(a.tenant(), execution);
                    runs.live(a.tenant(), check.id());
                    access.require(a, "models.use");
                    if (!"running".equals(jobs.requireJob(a, job, false).state())) throw conflict();
                };
        try {
            String reviews = review(a, child, execution, job, check.run(), step, question, null, null);
            if (receipt != null) reviews += "\n获准的库存只读回执\n" + PlainText.require(receipt, 4096);
            String instructions = db.transaction(() -> assets.instructions(a, child.executor().space(), child.config()));
            String answer = models.generate(a, "delegate-" + check.id(), "chat", child.model().forJob(job),
                    instructions + "\n仅返回通过、不通过或无法核实。\n" + question + reviews, recheck, null, a).strip();
            String conclusion = Set.of("通过", "不通过").contains(answer) ? answer : "无法核实";
            db.transaction(() -> {
                recheck.run();
                runs.finish(a.tenant(), check.id(), conclusion);
                return null;
            });
            return conclusion;
        } catch (RuntimeException failure) {
            db.transaction(() -> {
                runs.finish(a.tenant(), check.id(), null);
                return null;
            });
            throw failure;
        }
    }
}
