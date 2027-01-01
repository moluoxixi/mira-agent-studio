package io.mira.platform.collaboration;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;

import java.util.List;

public final class DelegationHistory {
    private final CollaborationStore collaborationStore;

    public DelegationHistory(BoundStatements db) {
        this.collaborationStore = new CollaborationStore(db);
    }

    public List<Projections.CollabItemsView> children(String tenantId, String jobId) {
        return collaborationStore.list(new CollaborationStore.CollabItems(tenantId, jobId));
    }

    public List<? extends Projections.CostOrigin> costOrigins(String tenantId, String jobId) {
        return collaborationStore.list(new CollaborationStore.CollabCostOrigins(tenantId, jobId));
    }

    public List<Projections.CollabTraceOwnersView> originOwners(
            String tenantId, String delegationId, String origin) {
        return collaborationStore.list(
                new CollaborationStore.CollabTraceOwners(tenantId, delegationId, origin));
    }
}
