package io.mira.platform.creation;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.release.AgentPlan;

public final class PlanHistory implements AgentPlan.History {
    private final CreationStore creationStore;

    public PlanHistory(BoundStatements db) {
        this.creationStore = new CreationStore(db);
    }

    public Projections.MatchingDraftView pinned(Actor a, String author, String draft) {
        return creationStore.read(
                new CreationStore.MatchingDraft(a.tenant(), a.space(), author, draft));
    }

    public boolean current(Actor a, String author, Projections.MatchingDraftView pin) {
        var row =
                creationStore.read(
                        new CreationStore.CreationGet(
                                a.tenant(),
                                a.space(),
                                author,
                                pin.creation_id(),
                                pin.identity_epoch(),
                                pin.membership_epoch()));
        return row != null
                && row.revision() == pin.creation_revision()
                && !"cancelled".equals(row.phase());
    }
}
