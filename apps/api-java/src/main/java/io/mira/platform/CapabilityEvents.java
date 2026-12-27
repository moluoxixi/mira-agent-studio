package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;

/** Write only from the source transaction or after verifying a gateway event and its watermark. */
final class CapabilityEvents {
    private CapabilityEvents() {}

    record Source(String tenant, String installation, String epoch, String space) {
        static Source local(Db03Access access, Db03Actor actor, String source) {
            return new Source(actor.tenant(), access.config().installationId(), "1", source);
        }
    }

    record Fact(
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
                    db.capabilities.read(
                            new CapabilitiesStore.CapabilityGet(source.tenant(), id()));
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

        void write(Database db, boolean active, boolean refresh, long time) {
            var key = new CapabilitiesStore.CapabilityGet(source.tenant(), id());
            var previous = db.capabilities.read(key);
            String state = active ? "active" : "revoked";
            if (previous != null) {
                if (!previous.source_epoch().equals(source.epoch())
                        || !previous.digest().equals(digest)
                        || !previous.title().equals(title)) throw Failure.mismatch();
                if (previous.state().equals(state) && !refresh) return;
                if (!"active".equals(previous.state())) throw Failure.mismatch();
            }
            long revision = previous == null ? 1 : previous.revision() + 1;
            changed(
                    db.capabilities.write(
                            new CapabilitiesStore.CapabilityPut(
                                    source.tenant(),
                                    key.capabilityId(),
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
            String eventId =
                    Secrets.hash("capability-event", key.capabilityId(), Long.toString(revision));
            changed(
                    db.capabilities.write(
                            new CapabilitiesStore.CapabilityAppend(
                                    source.tenant(),
                                    source.installation(),
                                    source.epoch(),
                                    source.space(),
                                    eventId,
                                    key.capabilityId(),
                                    revision,
                                    kind,
                                    state,
                                    time,
                                    Secrets.hash(eventId, state, digest))));
        }
    }

    static boolean enabled(Db03Access access) {
        return access.config().capabilities().contains("capabilities");
    }

    static Fact local(
            Db03Access access,
            Db03Actor a,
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

    static Fact offer(Db03Access access, Db03Actor a, ContentStore.CatalogGetView row) {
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

    static Fact knowledge(
            Db03Access access,
            Db03Actor a,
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

    static Fact deployment(
            Db03Access access,
            Db03Actor a,
            ReleaseStore.GrantGetView row,
            ReleaseStore.AgentReleaseView release) {
        String target = Db03Actor.targetsMember(row) ? "@personal" : row.target_id();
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

    static void deploymentChanged(
            Database db, Db03Access access, Db03Actor a, ReleaseStore.GrantGetView row) {
        if (!enabled(access) || row.automatic() == null) return;
        var release =
                found(
                        db.release.read(
                                new ReleaseStore.AgentRelease(
                                        a.tenant(), row.agent_id(), row.version())));
        boolean active =
                "active".equals(row.state())
                        && "active".equals(release.state())
                        && row.sponsor_revoked() == null;
        deployment(access, a, row, release).write(db, active, active, System.currentTimeMillis());
    }

    static void withdraw(
            Database db,
            Db03Access access,
            Db03Actor a,
            String source,
            String kind,
            String id,
            long version) {
        if (!enabled(access) || version == 0) return;
        var origin = Source.local(access, a, source);
        String after = "";
        long now = System.currentTimeMillis();
        while (true) {
            var rows =
                    db.capabilities.list(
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
                        .write(db, false, false, now);
                after = row.capability_id();
            }
            if (rows.size() < 100) return;
        }
    }
}
