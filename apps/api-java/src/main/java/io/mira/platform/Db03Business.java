package io.mira.platform;

import java.util.Map;
import java.util.Set;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

/** Installed domains share one writer and one authorization context. */
final class Db03Business {
    private Db03Business() {}

    static Db03A2a register(Database db, Db03Access access, Db03Budget budget, Db03Enterprise enterprise, Db03Runtime runtime,
            BiConsumer<Map<String, Set<String>>, Db03Server.Handler> registrar, Consumer<Runnable> schedule) {
        var domains = access.config().capabilities();
        if (domains.contains("a2a") && !domains.contains("collaboration")) throw Failure.invalid();
        var connections = domains.contains("model") ? new Db03Connections(db, access) : null;
        var models = connections == null ? null : new Db03Model(db, access, budget, connections);
        if (models != null) {
            // A new exclusive writer can never receive the previous process's response. Keep its hold.
            db.transaction(() -> {
                db.update("model.interrupted", System.currentTimeMillis());
                if (domains.contains("knowledge")) db.update("kb.interrupted");
                return null;
            });
            registrar.accept(Db03Connections.ROUTES, connections::handle);
            registrar.accept(Db03Model.ROUTES, models::handle);
        }
        if (domains.contains("knowledge") && connections == null) throw Failure.invalid();
        var knowledge = domains.contains("knowledge") ? new Db03Knowledge(db, access, budget, connections) : null;
        if (knowledge != null) registrar.accept(Db03Knowledge.ROUTES, knowledge::handle);
        var content = domains.contains("content") ? new Db03Content(db, access, budget) : null;
        if (content != null) registrar.accept(Db03Content.ROUTES, content::handle);
        if (domains.contains("jobs") && !domains.contains("release")) throw Failure.invalid();
        boolean authoring = domains.contains("intake") || domains.contains("sites") || domains.contains("siteedit");
        if ((authoring || domains.contains("governance") || domains.contains("collaboration")
                || domains.contains("staff")) && !domains.contains("jobs")) throw Failure.invalid();
        if (domains.contains("release")) {
            if (content == null || models == null || runtime == null) throw Failure.invalid();
            var agents = new Db03Agents(db, access, content, models, runtime, knowledge, enterprise);
            var releases = new Db03Releases(db, access, agents, runtime, models);
            var bindings = new Db03Bindings(db, access);
            var deployments = new Db03Deployments(db, access, agents, bindings, models, runtime);
            registrar.accept(Db03Agents.ROUTES, agents::handle);
            registrar.accept(Db03Releases.ROUTES, releases::handle);
            registrar.accept(Db03Bindings.ROUTES, bindings::handle);
            registrar.accept(Db03Deployments.ROUTES, deployments::handle);
            if (domains.contains("jobs")) {
                var jobs = new Db03Jobs(db, access, deployments, agents, runtime, models, knowledge, enterprise);
                runtime.attach(jobs);
                if (enterprise != null) enterprise.attach(jobs);
                registrar.accept(Db03Jobs.ROUTES, jobs::handle);
                if (domains.contains("collaboration")) {
                    var children = new Db03ChildRuns(db, access, runtime);
                    var collab = new Db03Collaboration(db, access, deployments, agents, jobs, models, children);
                    agents.attach(collab);
                    registrar.accept(Db03Collaboration.ROUTES, collab::handle);
                    schedule.accept(children::tick);
                }
                if (domains.contains("staff")) {
                    var staff = new Db03Staff(db, access, budget, deployments, jobs, enterprise);
                    registrar.accept(Db03Staff.ROUTES, staff::handle);
                    schedule.accept(staff::tick);
                }
                if (domains.contains("governance")) {
                    var governance = new Db03Governance(db, access, budget, models, jobs);
                    registrar.accept(Db03Governance.ROUTES, governance::handle);
                    schedule.accept(governance::tick);
                }
                if (authoring) {
                    var editor = new Db03Authoring(db, access, budget, runtime, models, jobs, enterprise);
                    registrar.accept(Db03Authoring.ROUTES, editor::handle);
                    if (domains.contains("intake"))
                        jobs.manifest((actor, jobId) -> Db03Authoring.requireManifest(db, actor, jobId));
                }
                if (domains.contains("a2a")) {
                    var protocol = new Db03A2a(db, access, budget, connections, deployments, jobs);
                    registrar.accept(Db03A2a.ROUTES, protocol::handle);
                    return protocol;
                }
            }
        }
        return null;
    }
}
