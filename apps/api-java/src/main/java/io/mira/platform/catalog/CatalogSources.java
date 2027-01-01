package io.mira.platform.catalog;

import io.mira.platform.projection.Projections;


/** Cursor-based backfill of installed capability families. */
public record CatalogSources(Assets assets, Agents agents, Knowledge knowledge) {
    public interface Assets {
        java.util.List<Projections.IndexSkillsView> skills(String tenantId, long after);

        java.util.List<Projections.IndexSkillsView> souls(String tenantId, long after);

        java.util.List<Projections.IndexOffersView> offers(String tenantId, long after);
    }

    public interface Agents {
        java.util.List<Projections.IndexAgentsView> releases(String tenantId, long after);

        java.util.List<Projections.IndexDeploymentsView> deployments(String tenantId, long after);
    }

    public interface Knowledge {
        java.util.List<Projections.IndexKnowledgeView> bindings(String tenantId, long after);
    }
}
