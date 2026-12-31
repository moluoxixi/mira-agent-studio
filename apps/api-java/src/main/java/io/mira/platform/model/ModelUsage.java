package io.mira.platform.model;

import io.mira.platform.budget.BillingSources;
import io.mira.platform.core.BoundStatements;

public final class ModelUsage implements BillingSources.ModelOrigin {
    private final ModelStore modelStore;

    public ModelUsage(BoundStatements db) {
        this.modelStore = new ModelStore(db);
    }

    @Override
    public Long unbilledLimit(String tenant, String origin, String producer, String purpose) {
        var delivery = modelStore.read(new ModelStore.ModelDelivery(tenant, origin));
        if (delivery == null
                || !producer.equals(delivery.actor())
                || !purpose.equals("model." + delivery.purpose())
                || !"unknown".equals(delivery.state())
                || delivery.tokens() != null) return null;
        return modelStore
                .read(
                        new ModelStore.ModelVersion(
                                tenant, delivery.model_id(), delivery.model_ver()))
                .context_limit();
    }

    public void interruptPending(Long finishedMs, String tenantId) {
        modelStore.write(new ModelStore.ModelInterrupted(finishedMs, tenantId));
    }
}
