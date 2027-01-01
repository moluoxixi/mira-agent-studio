package io.mira.platform.http;

import io.mira.platform.a2a.A2a;
import io.mira.platform.access.Access;
import io.mira.platform.authoring.Authoring;
import io.mira.platform.authoring.AuthoringIntake;
import io.mira.platform.authoring.IntakeHistory;
import io.mira.platform.budget.BillingSources;
import io.mira.platform.budget.Budget;
import io.mira.platform.budget.BudgetHistory;
import io.mira.platform.capabilities.Capabilities;
import io.mira.platform.catalog.Catalog;
import io.mira.platform.catalog.CatalogSources;
import io.mira.platform.catalogfeedback.CatalogFeedback;
import io.mira.platform.catalogops.CatalogOps;
import io.mira.platform.collaboration.ChildRuns;
import io.mira.platform.collaboration.Collaboration;
import io.mira.platform.collaboration.Collaborators;
import io.mira.platform.collaboration.DelegationHistory;
import io.mira.platform.content.Content;
import io.mira.platform.content.ContentCatalog;
import io.mira.platform.content.Publication;
import io.mira.platform.core.Database;
import io.mira.platform.creation.Creation;
import io.mira.platform.creation.CreationDependencies;
import io.mira.platform.creation.PlanHistory;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.enterprise.OrderHistory;
import io.mira.platform.enterprise.OrderSources;
import io.mira.platform.governance.Governance;
import io.mira.platform.governance.RecoverySources;
import io.mira.platform.governance.TraceSources;
import io.mira.platform.jobs.JobAccess;
import io.mira.platform.jobs.JobHistory;
import io.mira.platform.jobs.Jobs;
import io.mira.platform.knowledge.Knowledge;
import io.mira.platform.knowledge.KnowledgeCalls;
import io.mira.platform.knowledge.KnowledgeHistory;
import io.mira.platform.knowledge.KnowledgeUsage;
import io.mira.platform.matching.Matching;
import io.mira.platform.model.Connections;
import io.mira.platform.model.ModelImpact;
import io.mira.platform.model.ModelService;
import io.mira.platform.model.ModelUsage;
import io.mira.platform.onboarding.OrderIntents;
import io.mira.platform.protocol.ControlHttp;
import io.mira.platform.protocol.Fields;
import io.mira.platform.release.AgentContent;
import io.mira.platform.release.Agents;
import io.mira.platform.release.Bindings;
import io.mira.platform.release.Deployments;
import io.mira.platform.release.Funding;
import io.mira.platform.release.ReleaseCatalog;
import io.mira.platform.release.Releases;
import io.mira.platform.runtime.RuntimeControl;
import io.mira.platform.staff.CostSources;
import io.mira.platform.staff.Staff;
import io.mira.platform.staff.StaffHistory;
import io.mira.platform.upgrade.UpgradeTrials;
import io.mira.platform.upgrade.Upgrades;

import java.util.Map;
import java.util.Set;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

/** Installed domains share one writer and one authorization context. */
public final class BusinessModules {
    private BusinessModules() {}

    public static A2a register(
            Database db,
            Access access,
            Budget budget,
            Enterprise enterprise,
            RuntimeControl runtime,
            BiConsumer<Map<String, Set<String>>, ControlHttp.Handler> registrar,
            Consumer<Runnable> schedule) {
        var domains = access.config().capabilities();
        var jobHistory = new JobHistory(db);
        var staffHistory = new StaffHistory(db);
        var releaseCatalog = new ReleaseCatalog(db);
        var knowledgeUsage = new KnowledgeUsage(db);
        var connections = domains.contains("model") ? new Connections(db, access) : null;
        var models =
                connections == null
                        ? null
                        : new ModelService(
                                db,
                                access,
                                budget,
                                connections,
                                new ModelImpact(releaseCatalog, jobHistory, staffHistory));
        if (models != null) {
            var modelUsage = new ModelUsage(db);
            // A new exclusive writer can never receive the previous process's response. Keep its
            // hold.
            db.transaction(
                    () -> {
                        long now = System.currentTimeMillis();
                        for (var entry : access.config().tenants()) {
                            String tenant = Fields.id(entry, "tenant");
                            modelUsage.interruptPending(now, tenant);
                            if (domains.contains("knowledge"))
                                knowledgeUsage.interruptPending(tenant);
                        }
                        return null;
                    });
            registrar.accept(Connections.ROUTES, connections::handle);
            registrar.accept(ModelService.ROUTES, models::handle);
        }
        var knowledge =
                domains.contains("knowledge") ? new Knowledge(db, access, connections) : null;
        if (knowledge != null) {
            var calls = new KnowledgeCalls(db, access, budget, knowledge, models);
            registrar.accept(Knowledge.ROUTES, knowledge::handle);
            registrar.accept(KnowledgeCalls.ROUTES, calls::request);
        }
        var content = domains.contains("content") ? new Content(db, access) : null;
        if (content != null) registrar.accept(Content.ROUTES, content::handle);
        var capabilities =
                domains.contains("capabilities")
                        ? new Capabilities(db, access, content, knowledge, enterprise)
                        : null;
        if (capabilities != null) registrar.accept(Capabilities.ROUTES, capabilities::handle);
        var catalogOps =
                domains.contains("catalogops") ? new CatalogOps(db, access, capabilities) : null;
        if (catalogOps != null) {
            capabilities.attachDescriptions(catalogOps::approved);
            registrar.accept(CatalogOps.ROUTES, catalogOps::handle);
        }
        Catalog catalog = null;
        if (domains.contains("catalog")) {
            catalog =
                    new Catalog(
                            db,
                            access,
                            capabilities,
                            catalogOps,
                            new CatalogSources(
                                    new ContentCatalog(db), releaseCatalog, knowledgeUsage));
            if (catalogOps != null) catalogOps.attachRepair(catalog::repair);
            registrar.accept(Catalog.ROUTES, catalog::handle);
            schedule.accept(catalog::tick);
        }
        boolean authoring =
                domains.contains("intake")
                        || domains.contains("sites")
                        || domains.contains("siteedit");
        if (domains.contains("release")) {
            var assets = new AgentContent(access, content, enterprise);
            var publication = new Publication(db);
            var bindings = new Bindings(db, access, publication, jobHistory::basisImpact);
            var deployments = new Deployments(db, assets, bindings, models, runtime);
            var collaborators =
                    new Collaborators(db, deployments, domains.contains("collaboration"));
            var agents =
                    new Agents(
                            db,
                            assets,
                            models,
                            runtime,
                            knowledge,
                            budget,
                            collaborators,
                            new PlanHistory(db));
            var releases =
                    new Releases(
                            db,
                            access,
                            agents,
                            runtime,
                            models,
                            assets,
                            collaborators,
                            publication,
                            new UpgradeTrials(db)::required);
            if (capabilities != null) capabilities.attach(deployments);
            registrar.accept(Agents.ROUTES, agents::handle);
            registrar.accept(Releases.ROUTES, releases::handle);
            registrar.accept(Bindings.ROUTES, bindings::handle);
            registrar.accept(Deployments.ROUTES, deployments::handle);
            if (domains.contains("creation")) {
                var creation = new Creation(db, access, budget, models, agents, content);
                agents.attachSamples(creation::verifySample);
                registrar.accept(Creation.ROUTES, creation::handle);
                if (catalog != null) {
                    var matching =
                            new Matching(
                                    db,
                                    access,
                                    budget,
                                    capabilities,
                                    catalog,
                                    creation,
                                    enterprise);
                    registrar.accept(Matching.ROUTES, matching::handle);
                    var dependencies =
                            new CreationDependencies(
                                    db,
                                    access,
                                    agents,
                                    matching::current,
                                    capabilities,
                                    enterprise,
                                    deployments);
                    registrar.accept(CreationDependencies.ROUTES, dependencies::handle);
                    if (catalogOps != null) {
                        var feedback = new CatalogFeedback(db, access, matching, catalogOps);
                        registrar.accept(CatalogFeedback.ROUTES, feedback::handle);
                    }
                }
            }
            if (domains.contains("upgrade")) {
                var upgrades = new Upgrades(db, access, agents, capabilities, enterprise);
                registrar.accept(Upgrades.ROUTES, upgrades::handle);
            }
            if (domains.contains("jobs")) {
                var jobAccess =
                        new JobAccess(
                                db,
                                access,
                                deployments,
                                knowledge,
                                collaborators,
                                domains.contains("intake")
                                        ? (actor, jobId) ->
                                                AuthoringIntake.requireManifest(db, actor, jobId)
                                        : null);
                var children = collaborators.enabled() ? new ChildRuns(db, access, runtime) : null;
                var collab =
                        children == null
                                ? null
                                : new Collaboration(
                                        db,
                                        access,
                                        collaborators,
                                        jobAccess,
                                        assets,
                                        models,
                                        children);
                var jobs = new Jobs(jobAccess, assets, runtime, models, enterprise, collab);
                runtime.attach(jobs);
                if (enterprise != null) enterprise.attach(jobs);
                registrar.accept(Jobs.ROUTES, jobs::handle);
                if (collab != null) {
                    registrar.accept(Collaboration.ROUTES, collab::handle);
                    schedule.accept(children::tick);
                }
                var budgetHistory = new BudgetHistory(db);
                var delegationHistory = new DelegationHistory(db);
                var orderHistory = new OrderHistory(db);
                if (domains.contains("staff")) {
                    var staff =
                            new Staff(
                                    db,
                                    access,
                                    budget,
                                    deployments,
                                    jobs,
                                    enterprise,
                                    new CostSources(
                                            budgetHistory, delegationHistory, orderHistory));
                    registrar.accept(Staff.ROUTES, staff::handle);
                    schedule.accept(staff::tick);
                }
                if (domains.contains("governance")) {
                    var knowledgeHistory = new KnowledgeHistory(db);
                    var governance =
                            new Governance(
                                    db,
                                    access,
                                    budget,
                                    models,
                                    jobs,
                                    new TraceSources(
                                            jobHistory,
                                            budgetHistory,
                                            orderHistory,
                                            delegationHistory,
                                            knowledgeHistory),
                                    new RecoverySources(
                                            new IntakeHistory(db),
                                            staffHistory,
                                            orderHistory,
                                            knowledgeHistory));
                    registrar.accept(Governance.ROUTES, governance::handle);
                    schedule.accept(governance::tick);
                }
                if (authoring) {
                    var editor =
                            new Authoring(
                                    db,
                                    access,
                                    runtime,
                                    models,
                                    jobs,
                                    enterprise,
                                    publication,
                                    deployments);
                    registrar.accept(Authoring.ROUTES, editor::handle);
                }
                if (domains.contains("a2a")) {
                    var protocol =
                            new A2a(db, access, budget, connections, deployments, jobs, collab);
                    registrar.accept(A2a.ROUTES, protocol::handle);
                    return protocol;
                }
            }
        }
        return null;
    }

    public static BillingSources billing(Database db) {
        return new BillingSources(
                new Funding(db),
                new JobHistory(db),
                new StaffHistory(db),
                new ModelUsage(db),
                new KnowledgeUsage(db));
    }

    public static OrderSources orders(Database db) {
        return new OrderSources(new JobHistory(db), new OrderIntents(db));
    }
}
