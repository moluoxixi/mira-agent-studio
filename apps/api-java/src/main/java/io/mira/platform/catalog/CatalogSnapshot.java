package io.mira.platform.catalog;

import static io.mira.platform.protocol.DomainInput.changed;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.capabilities.CapabilityEvents;
import io.mira.platform.core.ControlConfig;
import io.mira.platform.core.Database;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.List;
import java.util.Objects;
import java.util.function.Function;
import java.util.function.LongFunction;
import java.util.function.ToLongFunction;

/** Catalog upgrade cursors are separate from the authoritative event watermarks. */
final class CatalogSnapshot {
    private final CatalogSources sources;
    private final CatalogStore catalogStore;
    private static final int POLICY_MATCH = 1;
    private final Database db;
    private final ControlConfig config;
    private final String tenant;
    private boolean more;

    CatalogSnapshot(Database db, ControlConfig config, String tenant, CatalogSources sources) {
        this.sources = sources;
        this.db = db;
        this.catalogStore = new CatalogStore(this.db);
        this.config = config;
        this.tenant = tenant;
    }

    private <T> void page(
            String family,
            LongFunction<List<T>> fetch,
            ToLongFunction<T> position,
            Function<T, CapabilityEvents.Fact> project) {
        var prior = catalogStore.read(new CatalogStore.IndexLoad(tenant, family));
        if (prior != null && prior.finished() == 1) return;
        long start = prior == null ? 0 : prior.position();
        var rows = fetch.apply(start);
        CapabilityEvents.recordSnapshot(
                db, tenant, rows.stream().map(project).filter(Objects::nonNull).toList());
        long last = rows.isEmpty() ? start : position.applyAsLong(rows.getLast());
        boolean full = rows.size() == CapabilityEvents.PAGE_SIZE;
        if (full) more = true;
        changed(
                catalogStore.write(
                        new CatalogStore.IndexAdvance(tenant, family, last, full ? 0 : 1)));
    }

    private CapabilityEvents.Fact fact(
            String space,
            String kind,
            String id,
            long version,
            String target,
            String mode,
            String reference,
            String title,
            String digest) {
        var source = new CapabilityEvents.Source(tenant, config.installationId(), "1", space);
        return new CapabilityEvents.Fact(
                source, kind, id, version, target, mode, reference, version, title, digest);
    }

    boolean load(JsonNode configuration) {
        if (catalogStore.read(new CatalogStore.IndexLoad(tenant, "events")) == null) {
            catalogStore.write(new CatalogStore.IndexDiscover(tenant));
            changed(catalogStore.write(new CatalogStore.IndexAdvance(tenant, "events", 0, 1)));
        }
        if (config.capabilities().contains("content")) {
            for (String kind : List.of("skill", "soul")) {
                page(
                        kind,
                        after ->
                                "skill".equals(kind)
                                        ? sources.assets().skills(tenant, after)
                                        : sources.assets().souls(tenant, after),
                        Projections.IndexSkillsView::position,
                        r ->
                                fact(
                                        r.space_id(),
                                        kind,
                                        r.asset_id(),
                                        r.revision(),
                                        r.space_id(),
                                        "local",
                                        r.asset_id(),
                                        r.title(),
                                        r.digest()));
            }
            page(
                    "offers",
                    n -> sources.assets().offers(tenant, n),
                    Projections.IndexOffersView::position,
                    r -> {
                        if (r.expires_ms() <= System.currentTimeMillis()) return null;
                        if (r.matched() != POLICY_MATCH) throw Failure.invisible();
                        return fact(
                                r.space_id(),
                                r.kind(),
                                r.asset_id(),
                                r.revision(),
                                r.target_id(),
                                r.delivery_mode(),
                                r.item_id(),
                                r.title(),
                                r.asset_digest());
                    });
        }
        if (config.capabilities().contains("release")) {
            page(
                    "agents",
                    n -> sources.agents().releases(tenant, n),
                    Projections.IndexAgentsView::position,
                    r ->
                            fact(
                                    r.space_id(),
                                    "agent",
                                    r.agent_id(),
                                    r.version(),
                                    r.space_id(),
                                    "local",
                                    r.agent_id(),
                                    r.title(),
                                    r.digest()));
            page(
                    "deployments",
                    n -> sources.agents().deployments(tenant, n),
                    Projections.IndexDeploymentsView::position,
                    r -> {
                        if (r.matched() != POLICY_MATCH) throw Failure.invisible();
                        if (r.automatic() == null
                                || r.sponsor_revoked() != null
                                || !"active".equals(r.release_state())) return null;
                        return fact(
                                r.source(),
                                "agent",
                                r.agent_id(),
                                r.version(),
                                "space".equals(r.target_kind()) ? r.target_id() : "@personal",
                                "deployment",
                                r.basis_id(),
                                r.title(),
                                r.digest());
                    });
        }
        if (config.capabilities().contains("knowledge")) {
            page(
                    "knowledge",
                    n -> sources.knowledge().bindings(tenant, n),
                    Projections.IndexKnowledgeView::position,
                    r -> {
                        if (r.expires_ms() <= System.currentTimeMillis()) return null;
                        for (var source : configuration.path("knowledgeSources"))
                            if (Fields.id(source, "sourceId").equals(r.source_id()))
                                return fact(
                                        "@tenant",
                                        "knowledge",
                                        r.binding_id(),
                                        r.revision(),
                                        r.space_id(),
                                        "knowledge",
                                        r.binding_id(),
                                        DomainInput.text(source, "title", 120),
                                        r.source_digest());
                        return null;
                    });
        }
        return more;
    }
}
