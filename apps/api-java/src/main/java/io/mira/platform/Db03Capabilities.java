package io.mira.platform;

import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.space;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.List;
import java.util.Map;
import java.util.Set;

/** The directory is a projection. Every description also needs the current source and one complete grant. */
final class Db03Capabilities {
    private static final String CAPABILITIES_DESCRIBE = "capabilities.describe";
    static final Map<String, Set<String>> ROUTES = Map.of("capabilities", Set.of("describe"));
    private final Database db;
    private final Db03Access access;
    private final Db03Content content;
    private final Db03Knowledge knowledge;
    private final CapabilityGateway gateway;
    private Db03Deployments deployments;

    record Approved(String title, long revision) {}

    @FunctionalInterface
    interface Descriptions {
        Approved approved(Db03Actor a, String capabilityId, String digest);
    }

    private Descriptions descriptions;

    Db03Capabilities(
            Database db,
            Db03Access access,
            Db03Content content,
            Db03Knowledge knowledge,
            Db03Enterprise enterprise) {
        this.db = db;
        this.access = access;
        this.content = content;
        this.knowledge = knowledge;
        gateway =
                access.config().capabilities().contains("onboarding")
                        ? new CapabilityGateway(db, access, found(enterprise))
                        : null;
        if (content == null && knowledge == null && gateway == null) throw Failure.invalid();
    }

    void attach(Db03Deployments value) {
        deployments = value;
    }

    void attachDescriptions(Descriptions value) {
        descriptions = value;
    }

    ObjectNode reviewed(Db03Actor a, ObjectNode result) {
        if (descriptions == null) return result;
        String id = result.path("capabilityId").asText();
        String digest = result.path("definition").path("digest").asText();
        var approval = descriptions.approved(a, id, digest);
        if (approval != null)
            result.putObject("description")
                    .put("title", approval.title())
                    .put("revision", approval.revision());
        return result;
    }

    Object handle(Db03Actor a, String operation, JsonNode input) {
        if (!CAPABILITIES_DESCRIBE.equals(operation)) throw Failure.invisible();
        return describe(a, input);
    }

    boolean syncGateway(Db03Actor a) {
        return gateway != null && gateway.sync(a);
    }

    Map<String, ObjectNode> lookupGateway(Db03Actor a, List<ObjectNode> refs) {
        if (refs.isEmpty() || gateway == null) return Map.of();
        return gateway.lookup(a, refs);
    }

    Map<String, ObjectNode> lookup(Db03Actor a, List<ObjectNode> refs) {
        var results = lookupGateway(a, refs);
        if (descriptions != null && !results.isEmpty())
            db.transaction(
                    () -> {
                        for (var item : results.values()) reviewed(a, item);
                        return null;
                    });
        return results;
    }

    static ObjectNode reference(
            String kind, String id, long version, String mode, String ref, long referenced) {
        var result = object().put("kind", kind).put("version", version);
        if (!"local".equals(mode) && ("soul".equals(kind) || "skill".equals(kind)))
            return result.put("itemId", ref);
        if ("deployment".equals(mode)) result.put("basisId", ref);
        if ("tool".equals(kind)) result.put("serviceId", ref).put("serviceVersion", referenced);
        return result.put("id", id);
    }

    static String validate(JsonNode ref) {
        String kind =
                Fields.choice(
                        ref, "kind", "skill", "soul", "knowledge", "agent", "tool", "service");
        Fields.positive(ref, "version");
        if (("skill".equals(kind) || "soul".equals(kind)) && ref.has("itemId")) {
            Fields.shape(ref, "kind", "itemId", "version");
            Fields.id(ref, "itemId");
            return kind;
        }
        Fields.id(ref, "id");
        if ("tool".equals(kind)) {
            Fields.shape(ref, "kind", "id", "version", "serviceId", "serviceVersion");
            Fields.id(ref, "serviceId");
            Fields.positive(ref, "serviceVersion");
        } else if ("agent".equals(kind) && ref.has("basisId")) {
            Fields.shape(ref, "kind", "id", "version", "basisId");
            Fields.id(ref, "basisId");
        } else Fields.shape(ref, "kind", "id", "version");
        return kind;
    }

    ObjectNode describe(Db03Actor a, JsonNode ref) {
        return describe(a, ref, false);
    }

    ObjectNode describe(Db03Actor a, JsonNode ref, boolean lookupOnly) {
        String kind = validate(ref);
        String scope = space(a);
        long epoch =
                db.transaction(
                        () -> {
                            access.require(a, CAPABILITIES_DESCRIBE);
                            return access.member(a, scope);
                        });
        try {
            if ("tool".equals(kind) || "service".equals(kind)) {
                var result = found(gateway).describe(a, ref, lookupOnly);
                if (descriptions == null) return result;
                return db.transaction(
                        () -> {
                            access.require(a, CAPABILITIES_DESCRIBE);
                            access.require(a, "enterprise.read");
                            access.require(a, "onboarding.readResult");
                            if (epoch != access.member(a, scope)) throw Failure.invisible();
                            return reviewed(a, result);
                        });
            }
            return db.transaction(
                    () -> {
                        access.require(a, CAPABILITIES_DESCRIBE);
                        if (epoch != access.member(a, scope)) throw Failure.invisible();
                        return local(a, ref);
                    });
        } catch (Failure e) {
            if (e.isServerError()) throw e;
            throw Failure.invisible();
        }
    }

    ObjectNode local(Db03Actor a, JsonNode ref) {
        access.require(a, CAPABILITIES_DESCRIBE);
        String kind = Fields.string(ref, "kind");
        long version = Fields.positive(ref, "version");
        return reviewed(
                a,
                switch (kind) {
                    case "skill", "soul" -> asset(a, kind, ref, version);
                    case "knowledge" -> knowledge(a, ref, version);
                    case "agent" -> agent(a, ref, version);
                    default -> throw Failure.invisible();
                });
    }

    private boolean author(Db03Actor a) {
        return deployments != null && access.permissions(a).contains("agents.save");
    }

    private ContentStore.SoulLatestView version(
            Db03Actor a, String kind, String source, String id, long version) {
        return found(
                "skill".equals(kind)
                        ? db.content.read(
                                new ContentStore.SkillVersion(a.tenant(), source, id, version))
                        : db.content.read(
                                new ContentStore.SoulVersion(a.tenant(), source, id, version)));
    }

    private ObjectNode asset(Db03Actor a, String kind, JsonNode ref, long version) {
        found(content);
        String key = ref.path("id").asText();
        var transfer =
                ref.has("itemId")
                        ? db.content.read(
                                new ContentStore.CatalogAccepted(
                                        a.tenant(), a.space(), Fields.id(ref, "itemId")))
                        : db.content.read(
                                new ContentStore.CatalogTransfer(a.tenant(), a.space(), key));
        if (transfer != null && !"installed".equals(transfer.state())) throw Failure.invisible();
        var rights = access.permissions(a);
        boolean bind = author(a) && rights.contains("catalog.resolve");
        if (!ref.has("itemId") && (transfer == null || "copy".equals(transfer.delivery_mode()))) {
            access.require(a, kind + "s.list");
            var asset = version(a, kind, a.space(), key, version);
            var fact =
                    CapabilityEvents.local(
                            access, a, kind, key, version, asset.title(), asset.digest());
            return fact.summary(db, ref, transfer == null ? "local" : "copy", bind, false, false);
        }
        access.require(a, "catalog.list");
        String item = ref.has("itemId") ? Fields.id(ref, "itemId") : found(transfer).item_id();
        var offer = content.allowed(a, a.space(), item);
        if (offer.revision() != version
                || !kind.equals(offer.kind())
                || transfer != null && !transfer.delivery_mode().equals(offer.delivery_mode()))
            throw Failure.invisible();
        var asset = version(a, kind, offer.space_id(), offer.asset_id(), version);
        if (!offer.asset_digest().equals(asset.digest()) || !offer.title().equals(asset.title()))
            throw Failure.invisible();
        boolean copy = "copy".equals(offer.delivery_mode());
        boolean canAccept =
                transfer == null
                        && rights.contains("catalog.accept")
                        && (!copy
                                || rights.contains(kind + "s.save")
                                        && rights.contains(kind + "s.publish"));
        if (!ref.has("itemId")) access.require(a, "catalog.resolve");
        return CapabilityEvents.offer(access, a, offer)
                .summary(
                        db,
                        ref,
                        offer.delivery_mode(),
                        !copy && bind && transfer != null,
                        canAccept,
                        copy && canAccept);
    }

    private ObjectNode knowledge(Db03Actor a, JsonNode ref, long version) {
        access.require(a, "knowledge.status");
        access.require(a, "knowledge.search");
        var check = found(knowledge).ready(a, version, "search");
        if (!Fields.id(ref, "id").equals(check.binding())) throw Failure.invisible();
        var fact =
                CapabilityEvents.knowledge(access, a, check.binding(), version, a.space(),
                        check.source().title(), check.digest());
        return fact.summary(db, ref, "knowledge", author(a), false, false);
    }

    private ObjectNode agent(Db03Actor a, JsonNode ref, long version) {
        var active = found(deployments);
        String id = Fields.id(ref, "id");
        if (!ref.has("basisId")) {
            access.require(a, "agents.list");
            var release =
                    found(db.release.read(new ReleaseStore.AgentRelease(a.tenant(), id, version)));
            if (!"active".equals(release.state()) || !space(a).equals(release.space_id()))
                throw Failure.invisible();
            var fact =
                    CapabilityEvents.local(
                            access, a, "agent", id, version, release.title(), release.digest());
            return fact.summary(db, ref, "local", false, false, false);
        }
        String basis = Fields.id(ref, "basisId");
        var row = found(db.release.read(new ReleaseStore.GrantGet(a.tenant(), basis)));
        if (!id.equals(row.agent_id()) || row.version() != version) throw Failure.invisible();
        boolean delegate = "delegate".equals(row.purpose());
        if (delegate && access.config().capabilities().contains("collaboration"))
            access.require(a, "agents.collab.list");
        else if ("chat".equals(row.purpose())) access.require(a, "agents.available");
        else throw Failure.invisible();
        var selected = active.current(a, basis, row.purpose(), false);
        var fact = CapabilityEvents.deployment(access, a, row, selected.release());
        return fact.summary(db, ref, "deployment", delegate && author(a), false, false);
    }
}
