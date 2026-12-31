package io.mira.platform.knowledge;

import io.mira.platform.budget.BillingSources;
import io.mira.platform.catalog.CatalogSources;
import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;

import java.util.List;

public final class KnowledgeUsage
        implements BillingSources.KnowledgeOrigin, CatalogSources.Knowledge {
    private final KnowledgeStore knowledgeStore;

    public KnowledgeUsage(BoundStatements db) {
        this.knowledgeStore = new KnowledgeStore(db);
    }

    @Override
    public boolean unresolved(
            String tenant, String origin, String producer, String space, String purpose) {
        var use = knowledgeStore.read(new KnowledgeStore.KbRead(tenant, origin, producer, space));
        return use != null
                && purpose.equals(use.action())
                && ("unknown".equals(use.state()) || "mismatch".equals(use.state()));
    }

    public void interruptPending(String tenantId) {
        knowledgeStore.write(new KnowledgeStore.KbInterrupted(tenantId));
    }

    public List<Projections.IndexKnowledgeView> bindings(String tenantId, long after) {
        return knowledgeStore.list(new KnowledgeStore.IndexKnowledge(tenantId, after));
    }
}
