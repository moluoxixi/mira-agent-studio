package io.mira.platform.content;

import io.mira.platform.catalog.CatalogSources;
import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;

import java.util.List;

public final class ContentCatalog implements CatalogSources.Assets {
    private final ContentStore contentStore;

    public ContentCatalog(BoundStatements db) {
        this.contentStore = new ContentStore(db);
    }

    public List<Projections.IndexSkillsView> skills(String tenantId, long after) {
        return contentStore.list(new ContentStore.IndexSkills(tenantId, after));
    }

    public List<Projections.IndexSkillsView> souls(String tenantId, long after) {
        return contentStore.list(new ContentStore.IndexSouls(tenantId, after));
    }

    public List<Projections.IndexOffersView> offers(String tenantId, long after) {
        return contentStore.list(new ContentStore.IndexOffers(tenantId, after));
    }
}
