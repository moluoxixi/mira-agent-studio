package io.mira.platform;

import static io.mira.platform.DomainInput.changed;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.List;
import java.util.Objects;
import java.util.function.Function;
import java.util.function.LongFunction;
import java.util.function.ToLongFunction;

/** Catalog upgrade cursors are separate from the authoritative event watermarks. */
final class CatalogSnapshot {
    private static final int POLICY_MATCH = 1;
    private final Database db;
    private final Db03Config config;
    private final String tenant;
    private boolean more;

    CatalogSnapshot(Database db, Db03Config config, String tenant) {
        this.db = db;
        this.config = config;
        this.tenant = tenant;
    }

    private <T> void page(
            String family,
            LongFunction<List<T>> fetch,
            ToLongFunction<T> position,
            Function<T, CapabilityEvents.Fact> project) {
        var prior = db.catalog.read(new CatalogStore.IndexLoad(tenant, family));
        if (prior != null && prior.finished() == 1) return;
        long start = prior == null ? 0 : prior.position();
        var rows = fetch.apply(start);
        CapabilityEvents.recordSnapshot(
                db, tenant, rows.stream().map(project).filter(Objects::nonNull).toList());
        long last = rows.isEmpty() ? start : position.applyAsLong(rows.getLast());
        boolean full = rows.size() == CapabilityEvents.PAGE_SIZE;
        if (full) more = true;
        changed(
                db.catalog.write(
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
        if (db.catalog.read(new CatalogStore.IndexLoad(tenant, "events")) == null) {
            db.catalog.write(new CatalogStore.IndexDiscover(tenant));
            changed(db.catalog.write(new CatalogStore.IndexAdvance(tenant, "events", 0, 1)));
        }
        if (config.capabilities().contains("content")) {
            for (String kind : List.of("skill", "soul")) {
                page(
                        kind,
                        after ->
                                "skill".equals(kind)
                                        ? db.content.list(
                                                new ContentStore.IndexSkills(tenant, after))
                                        : db.content.list(
                                                new ContentStore.IndexSouls(tenant, after)),
                        ContentStore.IndexSkillsView::position,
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
                    n -> db.content.list(new ContentStore.IndexOffers(tenant, n)),
                    ContentStore.IndexOffersView::position,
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
                    n -> db.release.list(new ReleaseStore.IndexAgents(tenant, n)),
                    ReleaseStore.IndexAgentsView::position,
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
                    n -> db.release.list(new ReleaseStore.IndexDeployments(tenant, n)),
                    ReleaseStore.IndexDeploymentsView::position,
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
                    n -> db.knowledge.list(new KnowledgeStore.IndexKnowledge(tenant, n)),
                    KnowledgeStore.IndexKnowledgeView::position,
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
