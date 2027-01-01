package io.mira.platform.knowledge;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;

import java.util.List;

public final class KnowledgeHistory {
    private final KnowledgeStore knowledgeStore;

    public KnowledgeHistory(BoundStatements db) {
        this.knowledgeStore = new KnowledgeStore(db);
    }

    public List<Projections.KbChatSourcesView> citations(String tenantId, String jobIds) {
        return knowledgeStore.list(new KnowledgeStore.KbChatSources(tenantId, jobIds));
    }

    public Projections.KbCiteView citation(
            String tenantId, String citationId, String actor, String spaceId) {
        return knowledgeStore.read(new KnowledgeStore.KbCite(tenantId, citationId, actor, spaceId));
    }

    public List<Projections.KbTraceJobsView> traceJobs(
            String tenantId, String useId, String after, long take) {
        return knowledgeStore.list(new KnowledgeStore.KbTraceJobs(tenantId, useId, after, take));
    }

    public List<? extends Projections.RecoveryTarget> documents(
            String tenantId, String category, long cutoff) {
        return knowledgeStore.list(
                new KnowledgeStore.RecoveryKnowledge(tenantId, category, cutoff));
    }
}
