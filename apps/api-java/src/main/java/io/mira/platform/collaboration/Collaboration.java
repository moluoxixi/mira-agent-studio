package io.mira.platform.collaboration;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.access.Access;
import io.mira.platform.assets.PlainText;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.model.ModelService;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.release.AgentContent;
import io.mira.platform.release.DeploymentSelection;

import java.util.Map;
import java.util.Set;

/** A delegation forwards the original question only. A free-form answer never enters the next model. */
public final class Collaboration {
    private final CollaborationStore collaborationStore;
    public static final Map<String, Set<String>> ROUTES =
            Map.of("agents/collab", Set.of("list", "read"));
    public static final String SAVED = "协作进度已保存";
    private final Database db;
    private final Access access;
    private final Collaborators collaborators;
    private final AgentContent assets;

    public interface ParentJobs {
        String requireState(Actor actor, String job);

        String originalDigest(String tenant, String job);
    }

    private final ParentJobs jobs;
    private final ModelService models;
    private final ChildRuns runs;

    public Collaboration(
            Database db,
            Access access,
            Collaborators collaborators,
            ParentJobs jobs,
            AgentContent assets,
            ModelService models,
            ChildRuns runs) {
        this.db = db;
        this.collaborationStore = new CollaborationStore(this.db);
        this.access = access;
        this.collaborators = collaborators;
        this.assets = assets;
        this.jobs = jobs;
        this.models = models;
        this.runs = runs;
    }

    public Object handle(Actor a, String op, JsonNode in) {
        return db.transaction(
                () -> {
                    access.require(a, op);
                    if ("agents.collab.list".equals(op)) {
                        Fields.shape(in);
                        return Map.of("items", collaborators.visible(a));
                    }
                    Fields.shape(in, "jobId");
                    var job = Fields.id(in, "jobId");
                    jobs.requireState(a, job);
                    var view = object();
                    var parent =
                            collaborationStore.read(
                                    new CollaborationStore.CollabParent(a.tenant(), job));
                    view.putObject("parent")
                            .put("amountE8", parent.amount_e8())
                            .put("released", parent.instances() == parent.released());
                    var result = view.putArray("items");
                    for (var item :
                            collaborationStore.list(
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

    public boolean pending(String tenant, String job) {
        return collaborationStore.read(new CollaborationStore.CollabWait(tenant, job)) != null;
    }

    public void cancel(String tenant, String job) {
        var row = collaborationStore.read(new CollaborationStore.CollabWait(tenant, job));
        if (row == null) return;
        String id = row.delegation_id();
        changed(
                collaborationStore.write(
                        new CollaborationStore.CollabChange("aborted", tenant, id, "waiting")));
        changed(
                collaborationStore.write(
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

    private String verdict(Actor a, Projections.ChildResult item) {
        return Fields.choice(
                access.content(a, "verdict", item.result_id()), "result", "通过", "不通过", "无法核实");
    }

    public String review(
            Actor a,
            DeploymentSelection selected,
            String execution,
            String job,
            String question,
            String wait,
            String receipt) {
        String parent = db.transaction(() -> runs.root(a.tenant(), execution).run_id());
        return review(a, selected, execution, job, parent, "review", PlainText.require(question, 6000), wait, receipt);
    }

    private String review(Actor a, DeploymentSelection current, String execution, String job, String parent,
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

    private Check begin(Actor a, JsonNode edge, String execution, String job, String parent, String step, String pause) {
        return db.transaction(
                () -> {
                    var root = runs.root(a.tenant(), execution);
                    if (!"running".equals(jobs.requireState(a, job))) throw conflict();
                    var prior =
                            collaborationStore.read(
                                    new CollaborationStore.CollabPrevious(
                                            a.tenant(), job, step, 1));
                    var child = collaborators.target(a, edge, prior != null);
                    String original = jobs.originalDigest(a.tenant(), job);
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

    private String run(Actor a, Check check, String execution, String job, String step, String question, String receipt) {
        var child = check.child();
        Runnable recheck =
                () -> {
                    runs.root(a.tenant(), execution);
                    runs.live(a.tenant(), check.id());
                    access.require(a, "models.use");
                    if (!"running".equals(jobs.requireState(a, job))) throw conflict();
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

    public void startRemote(
            Actor actor,
            String id,
            String request,
            String target,
            long version,
            String card,
            String digest,
            String message,
            long created,
            long deadline) {
        changed(
                collaborationStore.write(
                        new CollaborationStore.CollabStart(
                                actor.tenant(),
                                id,
                                null,
                                request,
                                1,
                                null,
                                null,
                                "remote",
                                actor.actor(),
                                target,
                                version,
                                card,
                                digest,
                                message,
                                null,
                                null,
                                "sending",
                                created,
                                deadline)));
    }

    public void recordRemote(
            Actor actor,
            String id,
            String previous,
            String state,
            long revision,
            String result,
            String task,
            String context) {
        changed(
                collaborationStore.write(
                        new CollaborationStore.CollabChange(state, actor.tenant(), id, previous)));
        changed(
                collaborationStore.write(
                        new CollaborationStore.CollabReceipt(
                                actor.tenant(),
                                id,
                                revision,
                                state,
                                result,
                                task,
                                context,
                                System.currentTimeMillis())));
    }
}
