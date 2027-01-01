package io.mira.platform.release;

import io.mira.platform.catalog.CatalogSources;
import io.mira.platform.core.BoundStatements;
import io.mira.platform.model.ModelImpact;
import io.mira.platform.projection.Projections;

import java.util.List;

public final class ReleaseCatalog implements ModelImpact.Releases, CatalogSources.Agents {
    private final ReleaseStore releaseStore;

    public ReleaseCatalog(BoundStatements db) {
        this.releaseStore = new ReleaseStore(db);
    }

    public Projections.ModelReleaseImpactView references(
            String tenantId, String modelId, long modelVer, long expiresMs) {
        return releaseStore.read(
                new ReleaseStore.ModelReleaseImpact(tenantId, modelId, modelVer, expiresMs));
    }

    public List<Projections.ModelCandidateImpactView> candidates(String tenantId) {
        return releaseStore.list(new ReleaseStore.ModelCandidateImpact(tenantId));
    }

    public List<Projections.IndexAgentsView> releases(String tenantId, long after) {
        return releaseStore.list(new ReleaseStore.IndexAgents(tenantId, after));
    }

    public List<Projections.IndexDeploymentsView> deployments(String tenantId, long after) {
        return releaseStore.list(new ReleaseStore.IndexDeployments(tenantId, after));
    }
}
