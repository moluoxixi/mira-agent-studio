package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.knowledge.Products;
import io.mira.platform.model.ModelTarget;

import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.expected;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.ids;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;

/** Identity locks the upstream namespace, not its renewable credentials. */
final class Db03Knowledge {
    static final Map<String, Set<String>> ROUTES = Map.of("knowledge", Set.of(
            "catalog", "status", "probe", "bind", "repair", "disable", "search", "documents", "chunks", "citation",
            "issue", "withdraw"));
    private final Database db;
    private final Db03Access access;
    private final Db03Connections connections;
    private final Db03KnowledgeCalls calls;
    interface ChatScope {
        void check(Db03Actor actor, String basisId, long revision);
    }
    private ChatScope chat;

    void chatScope(ChatScope scope) { chat = scope; }

    void requireChat(Db03Actor a, String basis, long revision) {
        if (chat == null) throw Failure.forbidden();
        access.require(a, "knowledge.citation");
        chat.check(a, basis, revision);
    }
    private final Map<String, String> packages = new HashMap<>();
    private final Map<String, Map<String, Source>> sources = new HashMap<>();

    record Source(String id, String title, String connection, long version, String dataset, String namespace,
            List<String> spaces, long expires, boolean browse, String digest) {}

    record Check(Source source, ModelTarget target, String identity, String digest, String packageDigest,
            long membership, long grant, long revision, String binding) {
        boolean browse() {
            return source.browse() && !target.kind().equals("fastgpt");
        }
    }

    Db03Knowledge(Database db, Db03Access access, Db03Budget budget, Db03Connections connections) {
        this.db = db;
        this.access = access;
        this.connections = connections;
        calls = new Db03KnowledgeCalls(db, access, budget, this);
        for (var tenant : access.config().tenants()) {
            var configured = new HashMap<String, Source>();
            for (var item : tenant.path("knowledgeSources")) {
                Fields.shape(item, "sourceId", "title", "connectionId", "connectionRevision",
                        "dataset", "namespace", "spaces", "expiresMs", "browse");
                var source = new Source(Fields.id(item, "sourceId"), text(item, "title", 120),
                        Fields.id(item, "connectionId"), Fields.positive(item, "connectionRevision"),
                        Fields.id(item, "dataset"), Fields.id(item, "namespace"), ids(item, "spaces", 1000),
                        Fields.positive(item, "expiresMs"), Fields.bool(item, "browse"), Db03Access.digest(item));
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
        db.transaction(() -> {
            packages.forEach((name, digest) -> db.update("kb.package", name, digest, System.currentTimeMillis()));
            return null;
        });
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        return switch (op) {
            case "knowledge.probe", "knowledge.search", "knowledge.documents", "knowledge.chunks" ->
                    calls.request(a, op, in);
            case "knowledge.bind", "knowledge.repair", "knowledge.disable" ->
                    access.command(a, op, in, () -> change(a, op, in));
            case "knowledge.issue", "knowledge.withdraw" ->
                    access.command(a, op, in, () -> policy(a, op, in));
            default -> db.transaction(() -> {
                access.require(a, op);
                if (op.equals("knowledge.citation")) {
                    DomainInput.only(in, "citationId", "basisId");
                    return citation(a, Fields.id(in, "citationId"), in.has("basisId") ? Fields.id(in,"basisId") : null);
                }
                Fields.shape(in);
                if (op.equals("knowledge.status")) return status(a);
                if (op.equals("knowledge.catalog")) return catalog(a);
                throw Failure.invisible();
            });
        };
    }

    private Object policy(Db03Actor a, String op, JsonNode in) {
        write(in, "documentId", "documentVersion");
        var check = ready(a, expected(in), "browse");
        String doc = Secrets.hash(check.binding(), Fields.id(in, "documentId"));
        String version = Fields.id(in, "documentVersion");
        found(db.one("kb.version", a.tenant(), doc, version));
        boolean issue = op.equals("knowledge.issue");
        if (issue) changed(db.update("kb.issue", a.tenant(), doc, version, a.space(), a.actor(), System.currentTimeMillis()));
        else changed(db.update("kb.unissue", System.currentTimeMillis(), a.tenant(), doc, version, a.space()));
        return Map.of("documentVersion", version, "active", issue);
    }

    private Object catalog(Db03Actor a) {
        var result = new ArrayList<ObjectNode>();
        for (var source : sources.get(a.tenant()).values()) {
            if (!source.spaces().contains(a.space())) continue;
            var version = db.one("conn.version", a.tenant(), source.connection(), source.version());
            if (version != null && packages.containsKey(version.text("kind"))) result.add(object().put("sourceId", source.id())
                    .put("title", source.title()).put("provider", version.text("kind")));
        }
        return Map.of("providers", packages.keySet().stream().sorted().toList(), "sources", result);
    }

    private Object status(Db03Actor a) {
        var row = db.one("kb.binding", a.tenant());
        if (row == null) return Map.of("state", "unbound", "revision", 0);
        var source = sources.get(a.tenant()).get(row.text("source_id"));
        if (source == null || !source.spaces().contains(space(a))) throw Failure.forbidden();
        var version = found(db.one("conn.version", a.tenant(), row.text("connection_id"), row.number("conn_rev")));
        var result = object().put("bindingId", row.text("binding_id")).put("revision", row.number("revision"))
                .put("state", row.text("state")).put("sourceId", source.id()).put("provider", version.text("kind"))
                .put("title", source.title());
        if (row.text("state").equals("ready")) {
            try {
                var check = ready(a, row.number("revision"), "search");
                if (check.browse() && access.permissions(a).contains("knowledge.documents")) result.put("canBrowse", true);
                if (!access.permissions(a).contains("knowledge.search")) result.put("canSearch", false);
            } catch (Failure closed) {
                result.put("state", "blocked").put("canSearch", false);
            }
        }
        return result;
    }

    private Check check(Db03Actor a, String id, long revision, Database.Row binding) {
        var source = sources.get(a.tenant()).get(id);
        if (source == null || !source.spaces().contains(space(a)) || source.expires() <= System.currentTimeMillis())
            throw Failure.forbidden();
        var grant = connections.grant(a, source.connection(), source.version(), a.space(), "knowledge", "");
        var target = grant.target();
        String installed = packages.get(target.kind());
        if (installed == null) throw Failure.unavailable();
        String identity = Secrets.hash(target.kind(), target.baseUrl(), source.namespace(), source.dataset());
        if (binding != null && !binding.text("source_identity").equals(identity)) throw Failure.mismatch();
        return new Check(source, target, identity, Secrets.hash(identity, source.digest(), installed), installed,
                access.member(a, a.space()), grant.revision(), revision, binding == null ? null : binding.text("binding_id"));
    }

    Check candidate(Db03Actor a, JsonNode in) {
        var binding = db.one("kb.binding", a.tenant());
        revision(in, binding == null ? 0 : binding.number("revision"));
        return check(a, Fields.id(in, "sourceId"), expected(in), binding);
    }

    static Failure reconfirm() {
        return new Failure(409, "RECONFIRM_REQUIRED");
    }

    Check ready(Db03Actor a, long expected, String purpose) {
        var row = db.one("kb.binding", a.tenant());
        if (row == null || row.number("revision") != expected || !row.text("state").equals("ready")) throw reconfirm();
        var check = check(a, row.text("source_id"), expected, row);
        if (!check.digest().equals(row.text("source_digest"))) throw reconfirm();
        if (purpose.equals("browse") && !check.browse()) throw new Failure(409, "BROWSE_UNAVAILABLE");
        if (db.one("kb.allow", a.tenant(), check.binding(), expected, a.space(), purpose,
                System.currentTimeMillis()) == null) throw Failure.forbidden();
        return check;
    }

    private Object change(Db03Actor a, String op, JsonNode in) {
        long previous = expected(in), now = System.currentTimeMillis();
        var binding = db.one("kb.binding", a.tenant());
        String id = binding == null ? Database.id() : binding.text("binding_id");
        if (op.equals("knowledge.disable")) {
            write(in);
            if (binding == null) throw conflict();
            if (db.one("kb.allow", a.tenant(), id, previous, space(a), "search", now) == null) throw Failure.forbidden();
            changed(db.update("kb.disable", a.tenant(), previous));
        } else {
            write(in, "sourceId", "confirmation");
            if (op.equals("knowledge.bind") != (binding == null)) throw conflict();
            var plan = candidate(a, in);
            var source = plan.source();
            String test = Fields.id(in, "confirmation");
            var proof = db.one("kb.proof", a.tenant(), test, a.actor(), a.space(), previous, now);
            if (proof == null || !plan.digest().equals(proof.text("source_digest"))
                    || plan.membership() != proof.number("membership_epoch")
                    || plan.grant() != proof.number("grant_rev")) throw reconfirm();
            changed(db.update("kb.consume", now, a.tenant(), test));
            if (binding == null) changed(db.update("kb.create", a.tenant(), id, source.id(), plan.identity(),
                    plan.digest(), source.connection(), source.version(), test));
            else changed(db.update("kb.repair", source.id(), plan.digest(), source.connection(),
                    source.version(), test, a.tenant(), plan.identity(), previous));
            for (String space : source.spaces()) {
                changed(db.update("kb.scope", a.tenant(), id, previous + 1, space, source.expires()));
                changed(db.update("kb.authorize", a.tenant(), id, previous + 1, space, "search"));
                if (plan.browse()) changed(db.update("kb.authorize", a.tenant(), id, previous + 1, space, "browse"));
            }
            db.update("kb.folder", a.tenant(), id, id);
        }
        changed(db.update("kb.event", a.tenant(), id, previous + 1, a.actor(), op, now));
        return status(a);
    }

    ObjectNode citation(Db03Actor a, String id) {
        return citation(a,id,null);
    }

    ObjectNode citation(Db03Actor a, String id, String basis) {
        access.require(a, "knowledge.citation");
        var row = found(db.one("kb.cite", a.tenant(), id, a.actor(), space(a)));
        var plan = ready(a, row.number("revision"), "search");
        current(row, plan);
        var original = db.one("kb.chatBasis",a.tenant(),id);
        if (original != null) {
            String bound = original.text("subject_id");
            if (basis != null && !basis.equals(bound)) throw Failure.forbidden();
            basis = bound;
        }
        if (basis != null) requireChat(a,basis,row.number("revision"));
        return access.content(a, "citation", row.text("content_id"));
    }

    static void current(Database.Row row, Check plan) {
        if (!plan.source().id().equals(row.text("source_id")) || !plan.digest().equals(row.text("source_digest"))
                || plan.membership() != row.number("membership_epoch") || plan.grant() != row.number("grant_rev"))
            throw reconfirm();
    }
}
