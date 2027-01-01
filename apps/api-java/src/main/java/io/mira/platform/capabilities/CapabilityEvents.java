package io.mira.platform.capabilities;

import static io.mira.platform.protocol.DomainInput.changed;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Function;

/** Write only from the source transaction or after verifying a gateway event and its watermark. */
public final class CapabilityEvents {
    public static final int PAGE_SIZE = 100;

    private CapabilityEvents() {}

    public record Source(String tenant, String installation, String epoch, String space) {
        static Source local(Access access, Actor actor, String source) {
            return new Source(actor.tenant(), access.config().installationId(), "1", source);
        }
    }

    public record Fact(
            Source source,
            String kind,
            String resource,
            long version,
            String target,
            String mode,
            String reference,
            long referenceVersion,
            String title,
            String digest) {
        String scope() {
            return Secrets.hash(mode, target, reference, Long.toString(referenceVersion));
        }

        String id() {
            return Secrets.hash(
                    "capability",
                    source.installation(),
                    source.tenant(),
                    source.space(),
                    kind,
                    resource,
                    Long.toString(version),
                    scope());
        }

        ObjectNode summary(
                Database db,
                JsonNode ref,
                String path,
                boolean bind,
                boolean request,
                boolean copy) {
            var row =
                    new CapabilitiesStore(db)
                            .read(new CapabilitiesStore.CapabilityGet(source.tenant(), id()));
            if (row != null
                    && (!"active".equals(row.state())
                            || !row.digest().equals(digest)
                            || !row.source_epoch().equals(source.epoch())))
                throw Failure.invisible();
            var result = DomainInput.object().put("capabilityId", id());
            result.set("ref", ref);
            result.putObject("definition").put("title", title).put("digest", digest);
            result.putObject("description")
                    .put("title", title)
                    .put("revision", row == null ? 1 : row.revision());
            result.putObject("access")
                    .put("path", path)
                    .put("bind", bind)
                    .put("request", request)
                    .put("copy", copy);
            return result;
        }

        public void write(Database db, boolean active, boolean refresh, long time) {
            var store = new CapabilitiesStore(db);
            write(
                    store,
                    active,
                    refresh,
                    time,
                    key -> store.read(new CapabilitiesStore.CapabilityGet(source.tenant(), key)));
        }

        private void write(
                CapabilitiesStore store,
                boolean active,
                boolean refresh,
                long time,
                Function<String, Projections.CapabilityGetView> lookup) {
            String capabilityId = id();
            var previous = lookup.apply(capabilityId);
            String state = active ? "active" : "revoked";
            if (previous != null) {
                if (!previous.tenant_id().equals(source.tenant())
                        || !previous.capability_id().equals(capabilityId)) throw Failure.invisible();
                if (!previous.source_epoch().equals(source.epoch())
                        || !previous.digest().equals(digest)
                        || !previous.title().equals(title)) throw Failure.mismatch();
                if (previous.state().equals(state) && !refresh) return;
                if (!"active".equals(previous.state())) throw Failure.mismatch();
            }
            long revision = previous == null ? 1 : previous.revision() + 1;
            changed(
                    store.write(
                            new CapabilitiesStore.CapabilityPut(
                                    source.tenant(),
                                    capabilityId,
                                    source.installation(),
                                    source.epoch(),
                                    source.space(),
                                    kind,
                                    resource,
                                    version,
                                    scope(),
                                    target,
                                    reference,
                                    referenceVersion,
                                    mode,
                                    title,
                                    digest,
                                    state,
                                    revision,
                                    time)));
            String eventId = Secrets.hash("capability-event", capabilityId, Long.toString(revision));
            changed(
                    store.write(
                            new CapabilitiesStore.CapabilityAppend(
                                    source.tenant(),
                                    source.installation(),
                                    source.epoch(),
                                    source.space(),
                                    eventId,
                                    capabilityId,
                                    revision,
                                    kind,
                                    state,
                                    time,
                                    Secrets.hash(eventId, state, digest))));
        }
    }

    public static <T> Map<String, Projections.CapabilityGetView> batch(
            Database db, String tenant, List<T> page, Function<T, String> key) {
        if (page.size() > PAGE_SIZE) throw Failure.unavailable();
        var ids = page.stream().map(key).filter(Objects::nonNull).toList();
        if (ids.isEmpty()) return Map.of();
        var result = new HashMap<String, Projections.CapabilityGetView>();
        var query =
                new CapabilitiesStore.CapabilityBatch(
                        tenant, new String(Json.bytes(ids), StandardCharsets.UTF_8));
        for (var row : new CapabilitiesStore(db).list(query)) result.put(row.capability_id(), row);
        return result;
    }

    public static void recordSnapshot(Database db, String tenant, List<Fact> page) {
        var prior = batch(db, tenant, page, Fact::id);
        var store = new CapabilitiesStore(db);
        long now = System.currentTimeMillis();
        for (var fact : page) {
            if (!fact.source().tenant().equals(tenant)) throw Failure.invisible();
            fact.write(store, true, false, now, prior::get);
        }
    }

    public static boolean enabled(Access access) {
        return access.config().capabilities().contains("capabilities");
    }

    public static Fact local(
            Access access,
            Actor a,
            String kind,
            String id,
            long version,
            String title,
            String digest) {
        return new Fact(
                Source.local(access, a, a.space()),
                kind,
                id,
                version,
                a.space(),
                "local",
                id,
                version,
                title,
                digest);
    }

    public static Fact offer(Access access, Actor a, Projections.CatalogGetView row) {
        return new Fact(
                Source.local(access, a, row.space_id()),
                row.kind(),
                row.asset_id(),
                row.revision(),
                row.target_id(),
                row.delivery_mode(),
                row.item_id(),
                row.revision(),
                row.title(),
                row.asset_digest());
    }

    public static Fact knowledge(
            Access access,
            Actor a,
            String id,
            long version,
            String target,
            String title,
            String digest) {
        return new Fact(
                Source.local(access, a, "@tenant"),
                "knowledge",
                id,
                version,
                target,
                "knowledge",
                id,
                version,
                title,
                digest);
    }

    public static Fact deployment(
            Access access,
            Actor a,
            Projections.GrantGetView row,
            Projections.AgentReleaseView release) {
        String target = Actor.targetsMember(row) ? "@personal" : row.target_id();
        return new Fact(
                Source.local(access, a, row.source()),
                "agent",
                row.agent_id(),
                row.version(),
                target,
                "deployment",
                row.basis_id(),
                row.version(),
                release.title(),
                release.digest());
    }

    public static void withdraw(
            Database db,
            Access access,
            Actor a,
            String source,
            String kind,
            String id,
            long version) {
        if (!enabled(access) || version == 0) return;
        var origin = Source.local(access, a, source);
        String after = "";
        long now = System.currentTimeMillis();
        var store = new CapabilitiesStore(db);
        while (true) {
            var rows =
                    store.list(
                            new CapabilitiesStore.CapabilityScopes(
                                    a.tenant(),
                                    origin.installation(),
                                    source,
                                    kind,
                                    id,
                                    version,
                                    after));
            for (var row : rows) {
                new Fact(
                                origin,
                                kind,
                                id,
                                version,
                                row.target_space(),
                                row.delivery_mode(),
                                row.reference_id(),
                                row.reference_version(),
                                row.title(),
                                row.digest())
                        .write(store, false, false, now, ignored -> row);
                after = row.capability_id();
            }
            if (rows.size() < PAGE_SIZE) return;
        }
    }
}
