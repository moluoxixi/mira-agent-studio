package io.mira.platform;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.Map;
import java.util.Set;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

/** Installed domains share one writer and one authorization context. */
final class Db03Business {
    private Db03Business() {}

    static Db03A2a register(Database db, Db03Access access, Db03Budget budget, Db03Enterprise enterprise, Db03Runtime runtime,
            BiConsumer<Map<String, Set<String>>, Db03Http.Handler> registrar, Consumer<Runnable> schedule) {
        var domains = access.config().capabilities();
        if (domains.contains("a2a") && !domains.contains("collaboration")) throw Failure.invalid();
        var connections = domains.contains("model") ? new Db03Connections(db, access) : null;
        var models = connections == null ? null : new Db03Model(db, access, budget, connections);
        if (models != null) {
            // A new exclusive writer can never receive the previous process's response. Keep its
            // hold.
            db.transaction(
                    () -> {
                        long now = System.currentTimeMillis();
                        for (var entry : access.config().tenants()) {
                            String tenant = Fields.id(entry, "tenant");
                            db.model.write(new ModelStore.ModelInterrupted(now, tenant));
                            if (domains.contains("knowledge"))
                                db.knowledge.write(new KnowledgeStore.KbInterrupted(tenant));
                        }
                        return null;
                    });
            registrar.accept(Db03Connections.ROUTES, connections::handle);
            registrar.accept(Db03Model.ROUTES, models::handle);
        }
        if (domains.contains("knowledge") && connections == null) throw Failure.invalid();
        var knowledge = domains.contains("knowledge") ? new Db03Knowledge(db, access, connections) : null;
        if (knowledge != null) {
            var calls = new Db03KnowledgeCalls(db, access, budget, knowledge);
            registrar.accept(Db03Knowledge.ROUTES, knowledge::handle);
            registrar.accept(Db03KnowledgeCalls.ROUTES, calls::request);
        }
        var content = domains.contains("content") ? new Db03Content(db, access) : null;
        if (content != null) registrar.accept(Db03Content.ROUTES, content::handle);
        var capabilities =
                domains.contains("capabilities")
                        ? new Db03Capabilities(db, access, content, knowledge, enterprise)
                        : null;
        if (capabilities != null) registrar.accept(Db03Capabilities.ROUTES, capabilities::handle);
        if (domains.contains("catalogops") && capabilities == null) throw Failure.invalid();
        var catalogOps =
                domains.contains("catalogops")
                        ? new Db03CatalogOps(db, access, capabilities)
                        : null;
        if (catalogOps != null) {
            capabilities.attachDescriptions(catalogOps::approved);
            registrar.accept(Db03CatalogOps.ROUTES, catalogOps::handle);
        }
        Db03Catalog catalog = null;
        if (domains.contains("catalog")) {
            if (capabilities == null) throw Failure.invalid();
            catalog = new Db03Catalog(db, access, capabilities, catalogOps);
            if (catalogOps != null) catalogOps.attachRepair(catalog::repair);
            registrar.accept(Db03Catalog.ROUTES, catalog::handle);
            schedule.accept(catalog::tick);
        }
        if ((domains.contains("jobs") || domains.contains("creation"))
                && !domains.contains("release")) throw Failure.invalid();
        boolean authoring = domains.contains("intake") || domains.contains("sites") || domains.contains("siteedit");
        if ((authoring || domains.contains("governance") || domains.contains("collaboration")
                || domains.contains("staff")) && !domains.contains("jobs")) throw Failure.invalid();
        if (domains.contains("upgrade")
                && !(domains.contains("release")
                        && domains.contains("creation")
                        && capabilities != null)) throw Failure.invalid();
        if (domains.contains("release")) {
            if (content == null || models == null || runtime == null) throw Failure.invalid();
            var assets = new AgentContent(access, content, enterprise);
            var bindings = new Db03Bindings(db, access);
            var deployments =
                    new Db03Deployments(db, assets, bindings, models, runtime);
            var collaborators = new Db03Collaborators(db, deployments, domains.contains("collaboration"));
            var agents =
                    new Db03Agents(db, assets, models, runtime, knowledge, budget, collaborators);
            var releases = new Db03Releases(db, access, agents, runtime, models, assets, collaborators);
            if (capabilities != null) capabilities.attach(deployments);
            registrar.accept(Db03Agents.ROUTES, agents::handle);
            registrar.accept(Db03Releases.ROUTES, releases::handle);
            registrar.accept(Db03Bindings.ROUTES, bindings::handle);
            registrar.accept(Db03Deployments.ROUTES, deployments::handle);
            if (domains.contains("creation")) {
                var creation = new Db03Creation(db, access, budget, models, agents, content);
                agents.attachSamples(creation::verifySample);
                registrar.accept(Db03Creation.ROUTES, creation::handle);
                if (catalog != null) {
                    var matching =
                            new Db03Matching(
                                    db,
                                    access,
                                    budget,
                                    capabilities,
                                    catalog,
                                    creation,
                                    enterprise);
                    registrar.accept(Db03Matching.ROUTES, matching::handle);
                    var dependencies =
                            new Db03CreationDependencies(
                                    db, access, agents, matching, capabilities, enterprise);
                    registrar.accept(Db03CreationDependencies.ROUTES, dependencies::handle);
                    if (catalogOps != null) {
                        var feedback = new Db03CatalogFeedback(db, access, matching);
                        registrar.accept(Db03CatalogFeedback.ROUTES, feedback::handle);
                    }
                }
            }
            if (domains.contains("upgrade")) {
                var upgrades = new Db03Upgrades(db, access, agents, capabilities, enterprise);
                registrar.accept(Db03Upgrades.ROUTES, upgrades::handle);
            }
            if (domains.contains("jobs")) {
                var jobAccess =
                        new Db03JobAccess(
                                db, access, deployments, knowledge, collaborators,
                                domains.contains("intake")
                                        ? (actor, jobId) -> Db03AuthoringIntake.requireManifest(db, actor, jobId)
                                        : null);
                var children = collaborators.enabled() ? new Db03ChildRuns(db, access, runtime) : null;
                var collab =
                        children == null
                                ? null
                                : new Db03Collaboration(jobAccess, assets, models, children);
                var jobs = new Db03Jobs(jobAccess, assets, runtime, models, enterprise, collab);
                runtime.attach(jobs);
                if (enterprise != null) enterprise.attach(jobs);
                registrar.accept(Db03Jobs.ROUTES, jobs::handle);
                if (collab != null) {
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
                    var editor = new Db03Authoring(db, access, runtime, models, jobs, enterprise);
                    registrar.accept(Db03Authoring.ROUTES, editor::handle);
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
