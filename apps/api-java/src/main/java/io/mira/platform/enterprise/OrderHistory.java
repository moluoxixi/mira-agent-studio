package io.mira.platform.enterprise;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;

import java.util.List;

public final class OrderHistory {
    private final EnterpriseStore enterpriseStore;

    public OrderHistory(BoundStatements db) {
        this.enterpriseStore = new EnterpriseStore(db);
    }

    public Projections.EnterpriseOriginalView order(String tenantId, String callId) {
        return enterpriseStore.read(new EnterpriseStore.EnterpriseCall(tenantId, callId));
    }

    public Projections.EnterpriseOriginalEnvelopeView delivered(String tenantId, String callId) {
        return enterpriseStore.read(new EnterpriseStore.EnterpriseConsumed(tenantId, callId));
    }

    public Projections.EnterpriseOriginalEnvelopeView receipt(
            String tenantId, String outboxId, String callId) {
        return enterpriseStore.read(
                new EnterpriseStore.EnterpriseLookup(tenantId, outboxId, callId));
    }

    public Projections.EnterpriseBilledCallView billed(String tenantId, String outboxId) {
        return enterpriseStore.read(new EnterpriseStore.EnterpriseBilledCall(tenantId, outboxId));
    }

    public List<? extends Projections.CostOrigin> costOrigins(String tenantId, String jobId) {
        return enterpriseStore.list(new EnterpriseStore.EnterpriseCostOrigins(tenantId, jobId));
    }

    public List<? extends Projections.RecoveryTarget> documents(
            String tenantId, String category, long cutoff) {
        return enterpriseStore.list(
                new EnterpriseStore.RecoveryDocuments(tenantId, category, cutoff));
    }
}
