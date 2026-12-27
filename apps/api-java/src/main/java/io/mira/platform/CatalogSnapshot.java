package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Fields;

import java.util.List;
import java.util.function.Consumer;
import java.util.function.LongFunction;
import java.util.function.ToLongFunction;

/** Catalog upgrade cursors are separate from the authoritative event watermarks. */
final class CatalogSnapshot {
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
            Consumer<T> save) {
        var prior = db.catalog.read(new CatalogStore.IndexLoad(tenant, family));
        if (prior != null && prior.finished() == 1) return;
        long start = prior == null ? 0 : prior.position();
        var rows = fetch.apply(start);
        rows.forEach(save);
        long last = rows.isEmpty() ? start : position.applyAsLong(rows.getLast());
        if (rows.size() == 100) more = true;
        changed(
                db.catalog.write(
                        new CatalogStore.IndexAdvance(
                                tenant, family, last, rows.size() == 100 ? 0 : 1)));
    }

    private void add(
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
        new CapabilityEvents.Fact(
                        source, kind, id, version, target, mode, reference, version, title, digest)
                .write(db, true, false, System.currentTimeMillis());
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
                                add(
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
                    row -> {
                        if (row.expires_ms() <= System.currentTimeMillis()) return;
                        var r =
                                found(
                                        db.content.read(
                                                new ContentStore.CatalogGet(
                                                        tenant, row.item_id())));
                        add(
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
                            add(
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
                    row -> {
                        var r =
                                found(
                                        db.release.read(
                                                new ReleaseStore.GrantGet(tenant, row.basis_id())));
                        var release =
                                found(
                                        db.release.read(
                                                new ReleaseStore.AgentRelease(
                                                        tenant, r.agent_id(), r.version())));
                        if (r.automatic() == null
                                || r.sponsor_revoked() != null
                                || !"active".equals(release.state())) return;
                        add(
                                r.source(),
                                "agent",
                                r.agent_id(),
                                r.version(),
                                "space".equals(r.target_kind()) ? r.target_id() : "@personal",
                                "deployment",
                                r.basis_id(),
                                release.title(),
                                release.digest());
                    });
        }
        if (config.capabilities().contains("knowledge")) {
            page(
                    "knowledge",
                    n -> db.knowledge.list(new KnowledgeStore.IndexKnowledge(tenant, n)),
                    KnowledgeStore.IndexKnowledgeView::position,
                    r -> {
                        if (r.expires_ms() <= System.currentTimeMillis()) return;
                        for (var source : configuration.path("knowledgeSources"))
                            if (Fields.id(source, "sourceId").equals(r.source_id()))
                                add(
                                        "@tenant",
                                        "knowledge",
                                        r.binding_id(),
                                        r.revision(),
                                        r.space_id(),
                                        "knowledge",
                                        r.binding_id(),
                                        DomainInput.text(source, "title", 120),
                                        r.source_digest());
                    });
        }
        return more;
    }
}
