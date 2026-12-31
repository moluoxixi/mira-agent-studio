package io.mira.platform.knowledge;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.ids;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.revision;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.DomainInput.write;
import static io.mira.platform.protocol.Fields.expected;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.capabilities.Capabilities;
import io.mira.platform.capabilities.CapabilityEvents;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.model.Connections;
import io.mira.platform.model.ModelTarget;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Identity locks the upstream namespace, not its renewable credentials. */
public final class Knowledge implements Capabilities.KnowledgeSource {
    private final KnowledgeStore knowledgeStore;
    public static final Map<String, Set<String>> ROUTES =
            Map.of(
                    "knowledge",
                    Set.of(
                            "catalog",
                            "status",
                            "bind",
                            "repair",
                            "disable",
                            "citation",
                            "issue",
                            "withdraw"));
    private final Database db;
    private final Access access;
    private final Connections connections;

    @FunctionalInterface
    public interface ChatScope {
        void check(Actor actor, String basisId, long revision);
    }
    private ChatScope chat;

    public void chatScope(ChatScope scope) {
        chat = scope;
    }

    void requireChat(Actor a, String basis, long revision) {
        if (chat == null) throw Failure.forbidden();
        access.require(a, "knowledge.citation");
        chat.check(a, basis, revision);
    }
    private final Map<String, String> packages = new HashMap<>();
    private final Map<String, Map<String, Source>> sources = new HashMap<>();

    public record Source(
            String id,
            String title,
            String connection,
            long version,
            String dataset,
            String namespace,
            List<String> spaces,
            long expires,
            boolean browse,
            String digest) {}

    public record Check(
            Source source,
            ModelTarget target,
            String identity,
            String digest,
            String packageDigest,
            long membership,
            long grant,
            long revision,
            String binding)
            implements Capabilities.KnowledgeSummary {
        public String title() {
            return source.title();
        }

        boolean browse() {
            return source.browse() && !"fastgpt".equals(target.kind());
        }
    }

    public Knowledge(Database db, Access access, Connections connections) {
        this.db = db;
        this.knowledgeStore = new KnowledgeStore(this.db);
        this.access = access;
        this.connections = connections;
        for (var tenant : access.config().tenants()) {
            var configured = new HashMap<String, Source>();
            for (var item : tenant.path("knowledgeSources")) {
                Fields.shape(item, "sourceId", "title", "connectionId", "connectionRevision",
                        "dataset", "namespace", "spaces", "expiresMs", "browse");
                var source = new Source(Fields.id(item, "sourceId"), text(item, "title", 120),
                        Fields.id(item, "connectionId"), Fields.positive(item, "connectionRevision"),
                        Fields.id(item, "dataset"), Fields.id(item, "namespace"), ids(item, "spaces", 1000),
                        Fields.positive(item, "expiresMs"), Fields.bool(item, "browse"), Secrets.digest(item));
                if (configured.putIfAbsent(source.id(), source) != null) throw Failure.invalid();
            }
            sources.put(Fields.id(tenant, "tenant"), configured);
        }
        try (var products = new Products()) {
            for (String id : products.installed()) {
                var components = new ArrayList<String>();
                for (var type : products.components(id)) {
                    try (var stream = type.getResourceAsStream(type.getSimpleName() + ".class")) {
                        if (stream == null) throw Failure.unavailable();
                        components.add(Secrets.hash(stream.readAllBytes()));
                    }
                }
                packages.put(id, Secrets.hash(components.toArray(String[]::new)));
            }
        } catch (IOException e) {
            throw Failure.unavailable();
        }
        db.transaction(
                () -> {
                    packages.forEach(
                            (name, digest) ->
                                    knowledgeStore.write(
                                            new KnowledgeStore.KbPackage(
                                                    name, digest, System.currentTimeMillis())));
                    return null;
                });
    }

    public Object handle(Actor a, String op, JsonNode in) {
        return switch (op) {
            case "knowledge.bind", "knowledge.repair", "knowledge.disable" ->
                    access.resourceCommand(
                            a, op, op, in,
                            receipt -> {
                                if (!Secrets.digest(status(a)).equals(Secrets.digest(receipt)))
                                    throw reconfirm();
                            },
                            () -> change(a, op, in));
            case "knowledge.issue", "knowledge.withdraw" ->
                    access.resourceCommand(
                            a, op, op, in,
                            ignored -> ready(a, expected(in), "browse"),
                            () -> policy(a, op, in));
            default -> db.transaction(() -> {
                access.require(a, op);
                if ("knowledge.citation".equals(op)) {
                    String basis = in.has("basisId") ? Fields.id(in, "basisId") : null;
                    if (in.has("citationIds")) {
                        Fields.only(in, "citationIds", "basisId");
                        var refs = ids(in, "citationIds", 4);
                        if (refs.isEmpty()) throw Failure.invalid();
                        return Map.of("items", citations(a, refs, basis));
                    }
                    Fields.only(in, "citationId", "basisId");
                    return citation(a, Fields.id(in, "citationId"), basis);
                }
                Fields.shape(in);
                if ("knowledge.status".equals(op)) return status(a);
                if ("knowledge.catalog".equals(op)) return catalog(a);
                throw Failure.invisible();
            });
        };
    }

    private Object policy(Actor a, String op, JsonNode in) {
        write(in, "documentId", "documentVersion");
        var check = ready(a, expected(in), "browse");
        String doc = Secrets.hash(check.binding(), Fields.id(in, "documentId"));
        String version = Fields.id(in, "documentVersion");
        found(knowledgeStore.read(new KnowledgeStore.KbVersion(a.tenant(), doc, version)));
        boolean issue = "knowledge.issue".equals(op);
        if (issue)
            changed(
                    knowledgeStore.write(
                            new KnowledgeStore.KbIssue(
                                    a.tenant(),
                                    doc,
                                    version,
                                    a.space(),
                                    a.actor(),
                                    System.currentTimeMillis())));
        else
            changed(
                    knowledgeStore.write(
                            new KnowledgeStore.KbUnissue(
                                    System.currentTimeMillis(),
                                    a.tenant(),
                                    doc,
                                    version,
                                    a.space())));
        return Map.of("documentVersion", version, "active", issue);
    }

    private Object catalog(Actor a) {
        var result = new ArrayList<ObjectNode>();
        for (var source : sources.get(a.tenant()).values()) {
            if (!source.spaces().contains(a.space())) continue;
            var version = connections.definition(a.tenant(), source.connection(), source.version());
            if (version != null && packages.containsKey(version.kind()))
                result.add(
                        object().put("sourceId", source.id())
                                .put("title", source.title())
                                .put("provider", version.kind()));
        }
        return Map.of("providers", packages.keySet().stream().sorted().toList(), "sources", result);
    }

    private ObjectNode status(Actor a) {
        var row = knowledgeStore.read(new KnowledgeStore.KbBinding(a.tenant()));
        if (row == null) return object().put("state", "unbound").put("revision", 0);
        var source = sources.get(a.tenant()).get(row.source_id());
        if (source == null || !source.spaces().contains(space(a))) throw Failure.forbidden();
        var version =
                found(connections.definition(a.tenant(), row.connection_id(), row.conn_rev()));
        var result =
                object().put("bindingId", row.binding_id())
                        .put("revision", row.revision())
                        .put("state", row.state())
                        .put("sourceId", source.id())
                        .put("provider", version.kind())
                        .put("title", source.title());
        if ("ready".equals(row.state())) {
            try {
                var check = ready(a, row.revision(), "search");
                if (check.browse() && access.permissions(a).contains("knowledge.documents")) result.put("canBrowse", true);
                if (!access.permissions(a).contains("knowledge.search")) result.put("canSearch", false);
            } catch (Failure closed) {
                result.put("state", "blocked").put("canSearch", false);
            }
        }
        return result;
    }

    private Check check(
            Actor a, String id, long revision, KnowledgeStore.KbBindingView binding) {
        var source = sources.get(a.tenant()).get(id);
        if (source == null || !source.spaces().contains(space(a)) || source.expires() <= System.currentTimeMillis())
            throw Failure.forbidden();
        var grant = connections.grant(a, source.connection(), source.version(), a.space(), "knowledge", "");
        var target = grant.target();
        String installed = packages.get(target.kind());
        if (installed == null) throw Failure.unavailable();
        String identity = Secrets.hash(target.kind(), target.baseUrl(), source.namespace(), source.dataset());
        if (binding != null && !binding.source_identity().equals(identity))
            throw Failure.mismatch();
        return new Check(
                source,
                target,
                identity,
                Secrets.hash(identity, source.digest(), installed),
                installed,
                access.member(a, a.space()),
                grant.revision(),
                revision,
                binding == null ? null : binding.binding_id());
    }

    Check candidate(Actor a, JsonNode in) {
        var binding = knowledgeStore.read(new KnowledgeStore.KbBinding(a.tenant()));
        revision(in, binding == null ? 0 : binding.revision());
        return check(a, Fields.id(in, "sourceId"), expected(in), binding);
    }

    static Failure reconfirm() {
        return new Failure(409, "RECONFIRM_REQUIRED");
    }

    public Check ready(Actor a, long expected, String purpose) {
        var row = knowledgeStore.read(new KnowledgeStore.KbBinding(a.tenant()));
        if (row == null || row.revision() != expected || !"ready".equals(row.state()))
            throw reconfirm();
        var check = check(a, row.source_id(), expected, row);
        if (!check.digest().equals(row.source_digest())) throw reconfirm();
        if ("browse".equals(purpose) && !check.browse()) throw new Failure(409, "BROWSE_UNAVAILABLE");
        if (knowledgeStore.read(
                        new KnowledgeStore.KbAllow(
                                a.tenant(),
                                check.binding(),
                                expected,
                                a.space(),
                                purpose,
                                System.currentTimeMillis()))
                == null) throw Failure.forbidden();
        return check;
    }

    private Object change(Actor a, String op, JsonNode in) {
        long previous = expected(in);
        long now = System.currentTimeMillis();
        var binding = knowledgeStore.read(new KnowledgeStore.KbBinding(a.tenant()));
        String id = binding == null ? Database.id() : binding.binding_id();
        if ("knowledge.disable".equals(op)) {
            write(in);
            if (binding == null) throw conflict();
            if (knowledgeStore.read(
                            new KnowledgeStore.KbAllow(
                                    a.tenant(), id, previous, space(a), "search", now))
                    == null) throw Failure.forbidden();
            changed(knowledgeStore.write(new KnowledgeStore.KbDisable(a.tenant(), previous)));
        } else {
            write(in, "sourceId", "confirmation");
            if ("knowledge.bind".equals(op) != (binding == null)) throw conflict();
            var plan = candidate(a, in);
            var source = plan.source();
            String test = Fields.id(in, "confirmation");
            var proof =
                    knowledgeStore.read(
                            new KnowledgeStore.KbProof(
                                    a.tenant(), test, a.actor(), a.space(), previous, now));
            if (proof == null
                    || !plan.digest().equals(proof.source_digest())
                    || plan.membership() != proof.membership_epoch()
                    || plan.grant() != proof.grant_rev()) throw reconfirm();
            changed(knowledgeStore.write(new KnowledgeStore.KbConsume(now, a.tenant(), test)));
            if (binding == null)
                changed(
                        knowledgeStore.write(
                                new KnowledgeStore.KbCreate(
                                        a.tenant(),
                                        id,
                                        source.id(),
                                        plan.identity(),
                                        plan.digest(),
                                        source.connection(),
                                        source.version(),
                                        test)));
            else
                changed(
                        knowledgeStore.write(
                                new KnowledgeStore.KbRepair(
                                        source.id(),
                                        plan.digest(),
                                        source.connection(),
                                        source.version(),
                                        test,
                                        a.tenant(),
                                        plan.identity(),
                                        previous)));
            for (String space : source.spaces()) {
                if (CapabilityEvents.enabled(access))
                    CapabilityEvents.knowledge(access, a, id, previous + 1, space,
                            plan.source().title(), plan.digest())
                            .write(db, true, false, now);
                changed(
                        knowledgeStore.write(
                                new KnowledgeStore.KbScope(
                                        a.tenant(), id, previous + 1, space, source.expires())));
                changed(
                        knowledgeStore.write(
                                new KnowledgeStore.KbAuthorize(
                                        a.tenant(), id, previous + 1, space, "search")));
                if (plan.browse())
                    changed(
                            knowledgeStore.write(
                                    new KnowledgeStore.KbAuthorize(
                                            a.tenant(), id, previous + 1, space, "browse")));
            }
            knowledgeStore.write(new KnowledgeStore.KbFolder(a.tenant(), id, id));
        }
        CapabilityEvents.withdraw(db, access, a, "@tenant", "knowledge", id, previous);
        changed(
                knowledgeStore.write(
                        new KnowledgeStore.KbEvent(
                                a.tenant(), id, previous + 1, a.actor(), op, now)));
        return status(a);
    }

    public ObjectNode citation(Actor a, String id) {
        return citation(a, id, null);
    }

    public ObjectNode citation(Actor a, String id, String basis) {
        return citations(a, List.of(id), basis).getFirst();
    }

    private List<ObjectNode> citations(Actor a, List<String> refs, String basis) {
        access.require(a, "knowledge.citation");
        var rows =
                knowledgeStore.list(
                        new KnowledgeStore.KbCites(
                                a.tenant(),
                                a.actor(),
                                space(a),
                                new String(Json.bytes(refs), StandardCharsets.UTF_8)));
        if (rows.size() != refs.size()) throw Failure.invisible();
        var byId = new HashMap<String, KnowledgeStore.KbCitesView>();
        for (var row : rows) byId.put(row.citation_id(), row);
        var items = new ArrayList<ObjectNode>(refs.size());
        for (String id : refs) {
            var row = found(byId.get(id));
            current(row, ready(a, row.revision(), "search"));
            String bound = row.subject_id() == null ? basis : row.subject_id();
            if (basis != null && !basis.equals(bound)) throw Failure.forbidden();
            if (bound != null) requireChat(a, bound, row.revision());
            var item = access.content(a, "citation", row.content_id());
            if (!id.equals(item.path("citationId").asText()) || !row.digest().equals(Secrets.digest(item)))
                throw Failure.invisible();
            items.add(item);
        }
        return items;
    }

    static void current(Projections.StoredAsset row, Check plan) {
        if (!plan.source().id().equals(row.source_id())
                || !plan.digest().equals(row.source_digest())
                || plan.membership() != row.membership_epoch()
                || plan.grant() != row.grant_rev()) throw reconfirm();
    }

    public List<Projections.KbChatSourcesView> chatSources(String tenantId, String jobIds) {
        return knowledgeStore.list(new KnowledgeStore.KbChatSources(tenantId, jobIds));
    }

    public void linkJob(Actor a, String citation, String basis, String job, long now) {
        citation(a, citation, basis);
        changed(
                knowledgeStore.write(
                        new KnowledgeStore.KbLineage(a.tenant(), citation, "job", job, now)));
    }
}
