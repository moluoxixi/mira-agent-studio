package io.mira.platform.budget;

import io.mira.platform.access.Access;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;

/** Facts needed to reserve or reconcile a charge, inside the current writer transaction. */
public record BillingSources(
        Grants grants,
        JobOrigin jobs,
        StaffOrigin staff,
        ModelOrigin models,
        KnowledgeOrigin knowledge) {
    public interface Grants {
        Projections.GrantGetView basis(String tenant, String id);

        Actor payer(Access access, Actor consumer, Projections.GrantGetView basis, long now);

        void pin(Actor producer, String origin, Projections.GrantGetView basis);

        Projections.GrantFundingView funding(String tenant, String origin);
    }

    public record Attribution(String agent, String space, boolean staffed) {}

    public interface JobOrigin {
        Attribution attribution(String tenant, String job);
    }

    public interface StaffOrigin {
        String selectedStaff(String tenant, String job, String space);
    }

    public interface ModelOrigin {
        Long unbilledLimit(String tenant, String origin, String producer, String purpose);
    }

    public interface KnowledgeOrigin {
        boolean unresolved(
                String tenant, String origin, String producer, String space, String purpose);
    }
}
