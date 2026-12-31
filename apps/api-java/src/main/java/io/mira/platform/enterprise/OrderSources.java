package io.mira.platform.enterprise;

import io.mira.platform.budget.Budget;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;


/** Work queue and approval evidence used during order processing. */
public record OrderSources(Work work, Intents intents) {
    public interface Intents {
        void capture(Actor a, String call, String intent, String order, long expires);

        String pending(Actor a, String call, String intent, long now);
    }

    public interface Work {
        Budget.Usage usage(String tenant, String job);

        java.util.List<Projections.EnterpriseTodoView> inbox(
                String tenantId, String spaceId, String actor, long dueMs);

        java.util.List<Projections.JobReadyCallsView> readyCalls(
                String tenantId, String spaceId, String actor, String jobIds);
    }
}
