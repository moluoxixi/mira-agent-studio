package io.mira.platform.model;

import io.mira.platform.projection.Projections;


/** Read only the enabled domains when previewing a model change. */
public record ModelImpact(Releases releases, Jobs jobs, Staff staff) {
    public interface Releases {
        Projections.ModelReleaseImpactView references(
                String tenantId, String modelId, long modelVer, long expiresMs);

        java.util.List<Projections.ModelCandidateImpactView> candidates(String tenantId);
    }

    public interface Jobs {
        Projections.ModelJobImpactView modelImpact(String tenantId, String modelId, long modelVer);
    }

    public interface Staff {
        Projections.ModelPlanImpactView modelImpact(
                String tenantId, String modelId, long modelVer, long expiresMs);
    }
}
