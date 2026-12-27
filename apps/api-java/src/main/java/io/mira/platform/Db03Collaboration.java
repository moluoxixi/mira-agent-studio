package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import io.mira.platform.Database.Row;
import io.mira.platform.Db03Deployments.Selection;
import io.mira.platform.assets.SkillPackage;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.object;

/** A delegation forwards the original question only. A free-form answer never enters the next model. */
final class Db03Collaboration {
    static final Map<String, Set<String>> ROUTES = Map.of("agents/collab", Set.of("list", "read"));
    static final String SAVED = "协作进度已保存";
    private final Database db;
    private final Db03Access access;
    private final Db03Deployments deployments;
    private final Db03Agents agents;
    private final Db03Jobs jobs;
    private final Db03Model models;
    private final Db03ChildRuns runs;

    Db03Collaboration(Database db, Db03Access access, Db03Deployments deployments,
            Db03Agents agents, Db03Jobs jobs, Db03Model models, Db03ChildRuns runs) {
        this.db = db;
        this.access = access;
        this.deployments = deployments;
        this.agents = agents;
        this.jobs = jobs;
        this.models = models;
        this.runs = runs;
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        return db.transaction(() -> {
            access.require(a, op);
            if (op.equals("agents.collab.list")) {
                Fields.shape(in);
                return Map.of("items", deployments.visible(a, null, "delegate").stream().map(Selection::summary).toList());
            }
            Fields.shape(in, "jobId");
            var job = Fields.id(in, "jobId");
            jobs.requireJob(a, job);
            var view = object();
            var parent = db.one("collab.parent", a.tenant(), job);
            view.putObject("parent").put("amountE8", parent.number("amount_e8"))
                    .put("released", parent.number("instances") == parent.number("released"));
            var result = view.putArray("items");
            for (var item : db.all("collab.items", a.tenant(), job)) {
                var card = result.addObject().put("agentId", item.text("target")).put("version", item.number("version"))
                        .put("step", item.text("step_id")).put("state", item.text("state"))
                        .put("released", item.fields().get("ended_ms") != null).put("amountE8", item.number("amount_e8"));
                if (item.text("result_id") != null) card.put("result", verdict(a, item));
            }
            return view;
        });
    }

    private static String fields(JsonNode edge) {
        return edge.path("inventory").asBoolean(false) ? "text,inventory" : "text";
    }

    private static boolean lookup(JsonNode config) {
        for (var tool : config.path("tools")) if ("stock_lookup".equals(tool.asText())) return true;
        return false;
    }

    boolean pending(String tenant, String job) {
        return db.one("collab.wait", tenant, job) != null;
    }

    void cancel(String tenant, String job) {
        var row = db.one("collab.wait", tenant, job);
        if (row == null) return;
        String id = row.text("delegation_id");
        changed(db.update("collab.change", "aborted", tenant, id, "waiting"));
        changed(db.update("collab.receipt", tenant, id, 1, "aborted", null, null, null, System.currentTimeMillis()));
    }

    private Selection target(Db03Actor a, JsonNode edge, boolean continuing) {
        var child = deployments.current(a, Fields.id(edge, "basisId"), "delegate", continuing);
        if (!child.agent().equals(Fields.id(edge, "agentId")) || child.version() != Fields.positive(edge, "version")
                || !Db03Bindings.fields(child.basis()).contains("text")) throw Failure.forbidden();
        if (edge.path("inventory").asBoolean(false) && (!lookup(child.config())
                || !Db03Bindings.fields(child.basis()).containsAll(Set.of("tools", "inventory")))) throw Failure.forbidden();
        return child;
    }

    String validate(Db03Actor a, String agent, JsonNode config, long version, boolean continuing) {
        var stamps = new ArrayList<String>();
        walk(a, agent, config, version, new HashSet<>(), stamps, continuing);
        return Secrets.hash(stamps.toArray(String[]::new));
    }

    private void walk(Db03Actor a, String agent, JsonNode config, long version, Set<String> path,
            List<String> stamps, boolean continuing) {
        if (!path.add(agent)) throw new Failure(409, "COLLABORATION_CYCLE");
        var edges = config.path("collaborators");
        if (edges.size() > 2 || path.size() > 2 && !edges.isEmpty()) throw new Failure(409, "COLLABORATION_LIMIT");
        var links = version == 0 ? List.<Row>of() : db.all("collab.links", a.tenant(), agent, version);
        if (version > 0 && links.size() != edges.size()) throw Failure.forbidden();
        int index = 0;
        for (var edge : edges) {
            if (path.contains(Fields.id(edge, "agentId"))) throw new Failure(409, "COLLABORATION_CYCLE");
            if (stamps.size() >= 4) throw new Failure(409, "COLLABORATION_LIMIT");
            if (edge.path("inventory").asBoolean(false) && !lookup(config)) throw Failure.forbidden();
            var child = target(a, edge, continuing);
            if (!child.config().path("collaborators").isEmpty() && !Db03Bindings.fields(child.basis()).contains("delegate"))
                throw Failure.forbidden();
            if (version > 0) {
                var link = links.get(index++);
                if (!child.agent().equals(link.text("other_agent")) || !child.id().equals(link.text("basis_id"))
                        || child.version() != link.number("other_version")
                        || link.number("grant_rev") != child.basis().number("grant_rev")
                        || Fields.bool(edge, "required") != (link.number("mandatory") == 1)
                        || !fields(edge).equals(link.text("fields"))) throw Failure.forbidden();
            }
            stamps.add(Secrets.hash(child.id(), child.release().text("digest"), child.basis().text("digest")));
            walk(a, child.agent(), child.config(), child.version(), path, stamps, continuing);
        }
        path.remove(agent);
    }

    void freeze(Db03Actor a, String agent, long version, JsonNode config) {
        int index = 0;
        for (var edge : config.path("collaborators")) {
            var child = target(a, edge, false);
            changed(db.update("collab.link", a.tenant(), agent, version, ++index, child.agent(), child.version(),
                    child.id(), child.basis().number("grant_rev"), Fields.bool(edge, "required") ? 1 : 0, fields(edge)));
        }
    }

    private String verdict(Db03Actor a, Row item) {
        return DomainInput.choice(access.content(a, "verdict", item.text("result_id")), "result", "通过", "不通过", "无法核实");
    }

    String review(Db03Actor a, Selection selected, String execution, String job, String question, String wait, String receipt) {
        String parent = db.transaction(() -> runs.root(a.tenant(), execution).text("run_id"));
        return review(a, selected, execution, job, parent, "review", SkillPackage.plain(question, 6000), wait, receipt);
    }

    private String review(Db03Actor a, Selection current, String execution, String job, String parent,
            String path, String question, String wait, String receipt) {
        var approved = new StringBuilder();
        int index = 0;
        for (var edge : current.config().path("collaborators")) {
            String step = path + "-" + (++index);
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

    private record Check(Selection child, String id, String run, String previous) {}

    private Check begin(Db03Actor a, JsonNode edge, String execution, String job, String parent, String step, String pause) {
        return db.transaction(() -> {
            var root = runs.root(a.tenant(), execution);
            if (!"running".equals(jobs.requireJob(a, job).text("state"))) throw conflict();
            var prior = db.one("collab.previous", a.tenant(), job, step, 1);
            var child = target(a, edge, prior != null);
            String original = db.all("job.inputs", a.tenant(), job).getFirst().text("digest");
            var digest = Secrets.hash(a.actor(), child.id(), child.release().text("digest"), step, original);
            String paused = null;
            if (prior != null) {
                if (!digest.equals(prior.text("request_hash"))) throw new Failure(409, "SUBMISSION_CONFLICT");
                if ("done".equals(prior.text("state")))
                    return new Check(child, prior.text("delegation_id"), prior.text("child_run"), verdict(a, prior));
                if (!"waiting".equals(prior.text("state"))) throw new Failure(409, "REVIEW_BLOCKED");
                paused = prior.text("delegation_id");
                if (pause != null) return new Check(child, paused, prior.text("child_run"), null);
            }
            String id = runs.start(a, child, root, job, parent, step, digest, paused);
            var result = new Check(child, id, runs.live(a.tenant(), id).text("child_run"), null);
            if (pause != null) runs.pause(a.tenant(), id, pause, child.basis().number("expires_ms"));
            return result;
        });
    }

    private String run(Db03Actor a, Check check, String execution, String job, String step, String question, String receipt) {
        var child = check.child();
        Runnable recheck = () -> {
            runs.root(a.tenant(), execution);
            runs.live(a.tenant(), check.id());
            access.require(a, "models.use");
            if (!"running".equals(jobs.requireJob(a, job).text("state"))) throw conflict();
        };
        try {
            String reviews = review(a, child, execution, job, check.run(), step, question, null, null);
            if (receipt != null) reviews += "\n获准的库存只读回执\n" + SkillPackage.plain(receipt, 4096);
            String instructions = db.transaction(() -> agents.instructions(a, child.executor().space(), child.config()));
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
